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
// Primeira olhada logo depois do aviso, depois mais duas pro Windows que
// atualiza o padrão com atraso.
const CHECK_DELAYS_MS = [400, 1500, 4000];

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

/** Liga o acompanhamento; devolve a função que desliga. */
export function followAudioDevices(room: Room, onSwitched?: () => void): () => void {
  const md = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
  if (!md?.enumerateDevices || !md.addEventListener) return () => {};

  let disposed = false;
  let timers: number[] = [];
  let running: Promise<void> = Promise.resolve();
  // Evita reabrir o mic em loop se o navegador reportar um grupo diferente
  // do esperado mesmo depois de reabrir.
  let lastMicAttempt: { groupId: string; at: number } | null = null;

  async function check() {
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

    // Saída (voz dos outros + áudio das telas). Com webAudioMix tudo toca
    // pelo AudioContext da sala; o switchActiveDevice troca o sinkId dele e
    // dos <audio> de cada pessoa.
    const out = pickWantedDevice(devices, "audiooutput", prefs.audiooutput);
    if (out) {
      const ctx = (room as unknown as { audioContext?: AudioContext & { sinkId?: unknown } })
        .audioContext;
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
    }

    // Microfone.
    const track = micTrack(room);
    const mic = pickWantedDevice(devices, "audioinput", prefs.audioinput);
    if (track && mic && !track.isUserProvided) {
      const settings = track.getSourceTrackSettings();
      const ended = track.mediaStreamTrack?.readyState === "ended";
      const sameDevice = settings.groupId ? settings.groupId === mic.groupId : true;
      const recentlyTried =
        lastMicAttempt &&
        lastMicAttempt.groupId === mic.groupId &&
        Date.now() - lastMicAttempt.at < 10_000;
      if ((!sameDevice || ended) && !recentlyTried) {
        lastMicAttempt = { groupId: mic.groupId, at: Date.now() };
        const wantsPreferred = mic.deviceId === prefs.audioinput;
        try {
          // Mesmas constraints de antes (cancelamento de eco etc.), só o
          // aparelho muda. "ideal" e não "exact": se o aparelho sumir no
          // meio, o navegador pega outro em vez de deixar sem mic. Mutado
          // continua mutado (a faixa nova nasce desligada).
          await track.restartTrack({
            ...track.constraints,
            deviceId: { ideal: wantsPreferred ? mic.deviceId : "default" },
          });
          switched = true;
        } catch (err) {
          console.warn("[devices] microfone", err);
        }
      }
    }

    if (switched && !disposed) onSwitched?.();
  }

  function schedule() {
    timers.forEach((t) => window.clearTimeout(t));
    timers = CHECK_DELAYS_MS.map((ms) =>
      window.setTimeout(() => {
        running = running.then(check, check);
      }, ms),
    );
  }

  md.addEventListener("devicechange", schedule);

  return () => {
    disposed = true;
    timers.forEach((t) => window.clearTimeout(t));
    md.removeEventListener("devicechange", schedule);
  };
}
