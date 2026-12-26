import { ConnectionState, Track, type LocalAudioTrack, type Room } from "livekit-client";
import { loadDevicePreferences } from "@/lib/devicePreferences";

/**
 * Faz a call seguir o fone novo sozinha, sem Ctrl+R (bug relatado em
 * 26/12/2026: trocar o headset do dongle pro cabo, ou ligar o fone já dentro
 * da call, deixava sem som até recarregar).
 *
 * Causa: no Windows o "aparelho novo apareceu" chega antes do Windows trocar
 * o dispositivo padrão. O LiveKit reage na hora e fixa a saída no aparelho
 * que ainda era o padrão naquele instante (o dongle / a caixa de som) -- e
 * depois que o padrão muda de verdade ele não troca mais, porque o aparelho
 * antigo continua existindo. O microfone é pior: o LiveKit nunca troca o mic
 * quando só o padrão muda, ele fica preso no aparelho em que abriu.
 *
 * Aqui, a cada mudança de aparelhos (e de novo um pouco depois, pra pegar o
 * Windows atrasado), decide qual aparelho a pessoa quer agora:
 * - escolheu um aparelho em Config e ele existe → esse;
 * - "Padrão do sistema" (ou o escolhido sumiu) → o padrão atual do Windows.
 * Se a saída ou o mic da call não estiverem nele, troca. Nada novo pra
 * pessoa escolher. Não mexe em codec, bitrate, constraints nem no filtro de
 * ruído (o mic reabre com as mesmas constraints e o filtro só religa a
 * entrada, igual trocar de mic em Config).
 */

type Kind = "audioinput" | "audiooutput";
export type WantedDevice = { deviceId: string; groupId: string };

const VIRTUAL_IDS = new Set(["default", "communications", ""]);
// Primeira olhada logo depois do aviso, depois mais algumas pro Windows que
// atualiza o padrão (e liga o mic do fone sem fio) com atraso.
const CHECK_DELAYS_MS = [400, 1500, 4000, 8000, 15000];

/** Qual aparelho real a call deveria usar agora (puro, testável). */
export function pickWantedDevice(
  devices: Pick<MediaDeviceInfo, "deviceId" | "groupId" | "kind">[],
  kind: Kind,
  preferred: string | undefined,
): WantedDevice | null {
  const ofKind = devices.filter((d) => d.kind === kind);
  if (preferred && !VIRTUAL_IDS.has(preferred)) {
    const chosen = ofKind.find((d) => d.deviceId === preferred);
    if (chosen) return { deviceId: chosen.deviceId, groupId: chosen.groupId };
  }
  // Chrome/Electron lista o padrão do sistema como "default", com o groupId
  // do aparelho real. Sem essa entrada (Firefox/Safari) não dá pra saber
  // qual é o padrão: não mexe.
  const def = ofKind.find((d) => d.deviceId === "default");
  if (!def) return null;
  const real = ofKind.find((d) => !VIRTUAL_IDS.has(d.deviceId) && d.groupId === def.groupId);
  if (!real) return null;
  return { deviceId: real.deviceId, groupId: real.groupId };
}

function micTrack(room: Room): LocalAudioTrack | undefined {
  return room.localParticipant.getTrackPublication(Track.Source.Microphone)?.audioTrack as
    | LocalAudioTrack
    | undefined;
}

type FilterWithOutput = { followOutput?: (sinkId: string) => Promise<void> };

/** A faixa crua do mic (a `mediaStreamTrack` pública é a do filtro, que nunca "termina"). */
function rawMic(track: LocalAudioTrack): MediaStreamTrack | undefined {
  return (track as unknown as { _mediaStreamTrack?: MediaStreamTrack })._mediaStreamTrack;
}

// O que a call está usando agora, pra Config > Voz e vídeo mostrar.
export type CallDeviceLabels = { mic?: string; output?: string };
let currentLabels: CallDeviceLabels = {};
const labelListeners = new Set<(l: CallDeviceLabels) => void>();
export function getCallDeviceLabels() {
  return currentLabels;
}
export function onCallDeviceLabelsChange(cb: (l: CallDeviceLabels) => void) {
  labelListeners.add(cb);
  return () => {
    labelListeners.delete(cb);
  };
}
let refreshLabels: (() => void) | null = null;
/** Config pede os rótulos atualizados quando abre (sem ficar consultando à toa). */
export function requestCallDeviceLabels() {
  refreshLabels?.();
}
function setLabels(next: CallDeviceLabels) {
  if (next.mic === currentLabels.mic && next.output === currentLabels.output) return;
  currentLabels = next;
  labelListeners.forEach((cb) => cb(next));
}

function labelFor(
  devices: MediaDeviceInfo[],
  kind: Kind,
  deviceId: string | undefined,
  groupId: string | undefined,
): string | undefined {
  const ofKind = devices.filter((d) => d.kind === kind);
  if (deviceId && !VIRTUAL_IDS.has(deviceId)) {
    const d = ofKind.find((x) => x.deviceId === deviceId);
    if (d) return d.label;
  }
  if (deviceId === "default" || !deviceId) {
    if (groupId) {
      const real = ofKind.find((x) => !VIRTUAL_IDS.has(x.deviceId) && x.groupId === groupId);
      if (real) return real.label;
    }
    const def = ofKind.find((x) => x.deviceId === "default");
    if (def) return def.label.replace(/^(Padrão|Default) - /, "");
  }
  return undefined;
}

/** Liga o acompanhamento; devolve a função que desliga. */
export function followAudioDevices(room: Room, onSwitched?: () => void): () => void {
  const md = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
  if (!md?.enumerateDevices || !md.addEventListener) return () => {};

  let disposed = false;
  let timers: number[] = [];
  let running: Promise<void> = Promise.resolve();
  // Tentativas de reabrir o mic em cada leva de checagens (zera a cada aviso
  // de aparelho): se o navegador insistir noutro aparelho, para de tentar.
  let micAttempts = 0;

  function roomCtx() {
    return (room as unknown as { audioContext?: AudioContext & { sinkId?: unknown } }).audioContext;
  }

  async function check(labelsOnly = false) {
    if (disposed || room.state !== ConnectionState.Connected) return;
    let devices: MediaDeviceInfo[];
    try {
      devices = await md!.enumerateDevices();
    } catch {
      return;
    }
    if (disposed) return;
    const prefs = loadDevicePreferences();
    let switched = false;
    const track = micTrack(room);

    if (!labelsOnly) {
      // Saída (voz dos outros + áudio das telas). Com webAudioMix tudo toca
      // pelo AudioContext da sala; o switchActiveDevice troca o sinkId dele e
      // dos <audio> de cada pessoa.
      const out = pickWantedDevice(devices, "audiooutput", prefs.audiooutput);
      if (out) {
        const ctx = roomCtx();
        const ctxSink = ctx && typeof ctx.sinkId === "string" ? ctx.sinkId : undefined;
        const current = ctxSink ?? room.getActiveDevice("audiooutput");
        if (current !== out.deviceId) {
          try {
            await room.switchActiveDevice("audiooutput", out.deviceId);
            switched = true;
          } catch (err) {
            console.warn("[devices] saída", err);
          }
        }
        // O filtro de ruído do mic tem o próprio AudioContext: leva a saída
        // dele junto, senão ele pode parar com o aparelho antigo.
        const filter = track?.getProcessor() as FilterWithOutput | undefined;
        await filter?.followOutput?.(out.deviceId);
      }

      // Microfone.
      const mic = pickWantedDevice(devices, "audioinput", prefs.audioinput);
      if (track && mic && !track.isUserProvided && micAttempts < 3) {
        const settings = track.getSourceTrackSettings();
        const raw = rawMic(track);
        const ended = raw?.readyState === "ended";
        // Aberto com o id real: compara o id. Aberto no "default" (como a
        // call entra): não dá pra confiar em qual aparelho está por trás
        // (o grupo pode não refletir a troca), então reabre no id real na
        // primeira mudança de aparelho -- dali em diante compara o id.
        const sameDevice =
          !!settings.deviceId && !VIRTUAL_IDS.has(settings.deviceId) && settings.deviceId === mic.deviceId;
        if (!sameDevice || ended) {
          micAttempts += 1;
          // Pede o aparelho pelo id real e com `exact`. Com "default" ou só
          // "ideal" o Chromium prefere reaproveitar a captura que ainda está
          // aberta (a do aparelho antigo) em vez de abrir o novo -- era por
          // isso que no teste real a saída trocava e o mic não. Mesmas
          // constraints de antes (cancelamento de eco etc.), só o aparelho
          // muda. Mutado continua mutado (a faixa nova nasce desligada).
          try {
            await track.restartTrack({
              ...track.constraints,
              deviceId: { exact: mic.deviceId },
            });
            switched = true;
          } catch (err) {
            // Sumiu entre a lista e a abertura: não deixa sem mic.
            console.warn("[devices] microfone", err);
            try {
              await track.restartTrack({ ...track.constraints, deviceId: { ideal: "default" } });
              switched = true;
            } catch (err2) {
              console.warn("[devices] microfone (padrão)", err2);
            }
          }
        }
      }
    }

    // Rótulos do que está em uso agora (Config mostra).
    const ctx = roomCtx();
    const sink = ctx && typeof ctx.sinkId === "string" ? ctx.sinkId : room.getActiveDevice("audiooutput");
    const micSettings = track?.getSourceTrackSettings();
    setLabels({
      mic: track ? labelFor(devices, "audioinput", micSettings?.deviceId, micSettings?.groupId) : undefined,
      output: labelFor(devices, "audiooutput", sink || "default", undefined),
    });

    if (switched && !disposed) onSwitched?.();
  }

  function enqueue(labelsOnly = false) {
    const run = () => check(labelsOnly);
    running = running.then(run, run);
  }

  function schedule() {
    micAttempts = 0;
    timers.forEach((t) => window.clearTimeout(t));
    timers = CHECK_DELAYS_MS.map((ms) => window.setTimeout(() => enqueue(), ms));
  }

  md.addEventListener("devicechange", schedule);
  const labels = () => enqueue(true);
  refreshLabels = labels;

  return () => {
    disposed = true;
    timers.forEach((t) => window.clearTimeout(t));
    if (refreshLabels === labels) refreshLabels = null;
    md.removeEventListener("devicechange", schedule);
    setLabels({});
  };
}
