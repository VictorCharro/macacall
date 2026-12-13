import { Track, type RemoteParticipant } from "livekit-client";

// Volume escolhido por pessoa (identity) e por fonte (voz x tela), salvo no
// navegador. Sempre reaplicado por aqui: antes, o efeito do "ensurdecer"
// rodava a cada entrada/saída de alguém e voltava tudo pra 100%.
type VolumeSource = Track.Source.Microphone | Track.Source.ScreenShareAudio;

const KEY = "macacall-volumes";
let cache: Record<string, number> | null = null;
let deafened = false;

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

export function getSavedVolume(identity: string, source: VolumeSource): number {
  const v = load()[keyOf(identity, source)];
  return typeof v === "number" && v >= 0 && v <= 2 ? v : 1;
}

export function saveVolume(participant: RemoteParticipant, source: VolumeSource, volume: number) {
  const store = load();
  const k = keyOf(participant.identity, source);
  if (volume === 1) delete store[k];
  else store[k] = volume;
  try {
    localStorage.setItem(KEY, JSON.stringify(store));
  } catch {
    // armazenamento cheio/bloqueado: vale só nesta sessão
  }
  participant.setVolume(deafened ? 0 : volume, source);
}

/** Aplica o volume salvo (ou 0 se ensurdecido) nas duas fontes da pessoa. */
export function applySavedVolumes(participant: RemoteParticipant) {
  for (const source of [Track.Source.Microphone, Track.Source.ScreenShareAudio] as const) {
    participant.setVolume(deafened ? 0 : getSavedVolume(participant.identity, source), source);
  }
}

export function setDeafenedVolumes(value: boolean) {
  deafened = value;
}
