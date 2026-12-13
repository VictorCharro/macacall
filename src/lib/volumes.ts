import { useEffect, useState } from "react";
import { Track, type RemoteParticipant, type Room } from "livekit-client";

// Volume escolhido por pessoa (identity) e por fonte (voz x tela), salvo no
// navegador. Sempre reaplicado por aqui: antes, o efeito do "ensurdecer"
// rodava a cada entrada/saída de alguém e voltava tudo pra 100%.
// Quem muda: o tile da call (botão + botão direito) e o botão direito na
// lista de membros -- os dois ficam sincronizados pelos listeners abaixo.
export type VolumeSource = Track.Source.Microphone | Track.Source.ScreenShareAudio;

// Até 200%, igual ao Discord. Só funciona porque a sala usa webAudioMix
// (callQuality.ts): sem ele o LiveKit põe o volume direto no <audio>.volume,
// que lança IndexSizeError acima de 1 -- era isso que derrubava o app quando
// alguém entrava/saía com um volume em >100% salvo. Por isso o try/catch em
// safeSetVolume continua aqui.
export const MAX_VOLUME = 2;

const KEY = "macacall-volumes";
let cache: Record<string, number> | null = null;
let deafened = false;
let callRoom: Room | null = null;
const listeners = new Set<() => void>();

function load(): Record<string, number> {
  if (cache) return cache;
  try {
    cache = JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {};
  } catch {
    cache = {};
  }
  return cache!;
}

function keyOf(identity: string, source: VolumeSource) {
  return `${identity}:${source === Track.Source.ScreenShareAudio ? "tela" : "voz"}`;
}

function clamp(v: number) {
  return Math.min(MAX_VOLUME, Math.max(0, v));
}

export function getSavedVolume(identity: string, source: VolumeSource): number {
  const v = load()[keyOf(identity, source)];
  return typeof v === "number" && Number.isFinite(v) ? clamp(v) : 1;
}

function safeSetVolume(participant: RemoteParticipant, volume: number, source: VolumeSource) {
  try {
    participant.setVolume(clamp(volume), source);
  } catch (e) {
    console.warn("[macacall] setVolume falhou", e);
  }
}

/** Salva o volume da pessoa e aplica na hora se ela estiver na call atual. */
export function saveVolume(identity: string, source: VolumeSource, volume: number) {
  volume = clamp(volume);
  const store = load();
  const k = keyOf(identity, source);
  if (volume === 1) delete store[k];
  else store[k] = volume;
  try {
    localStorage.setItem(KEY, JSON.stringify(store));
  } catch {
    // armazenamento cheio/bloqueado: vale só nesta sessão
  }
  const participant = callRoom?.remoteParticipants.get(identity);
  if (participant) safeSetVolume(participant, deafened ? 0 : volume, source);
  listeners.forEach((l) => l());
}

/** Aplica o volume salvo (ou 0 se ensurdecido) nas duas fontes da pessoa. */
export function applySavedVolumes(participant: RemoteParticipant) {
  for (const source of [Track.Source.Microphone, Track.Source.ScreenShareAudio] as const) {
    safeSetVolume(participant, deafened ? 0 : getSavedVolume(participant.identity, source), source);
  }
}

export function setDeafenedVolumes(value: boolean) {
  deafened = value;
}

/** A sala da call atual (CallLiveKitSession registra/desregistra). */
export function setVolumeRoom(room: Room | null) {
  callRoom = room;
}

/** Volume salvo da pessoa, atualizado quando muda em qualquer lugar. */
export function useSavedVolume(identity: string, source: VolumeSource) {
  const [, setVersion] = useState(0);
  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    listeners.add(bump);
    return () => {
      listeners.delete(bump);
    };
  }, []);
  return getSavedVolume(identity, source);
}
