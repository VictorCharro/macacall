/**
 * "Continuar assistindo" do Cinema: o que passou no Cinema (filme ou série +
 * episódio + onde parou) fica salvo no localStorage de cada um (sem banco).
 * Quem está na call recebe o estado do Cinema pelo LiveKit, então todo mundo
 * que assistiu junto guarda o mesmo histórico, sem protocolo novo.
 *
 * Também guarda (só na memória, até fechar o app) os links que não tocaram,
 * pra marcar na lista de streams quando alguém volta pra trocar.
 */
import { useSyncExternalStore } from "react";
import type { StremioType } from "@/lib/stremio";

export type RecentWatch = {
  type: StremioType;
  imdbId: string;
  name: string;
  poster?: string;
  season?: number;
  episode?: number;
  /** id do episódio no Stremio (`tt123:1:2`). */
  episodeId?: string;
  /** Onde parou (segundos). */
  time: number;
  /** Acabou (o vídeo chegou no fim). */
  ended?: boolean;
  /** Última vez que passou (ms). */
  at: number;
};

const KEY = "macacall-cinema-recent-v1";
const MAX = 12;
const EMPTY: RecentWatch[] = [];
const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cached: RecentWatch[] = EMPTY;

function read(): RecentWatch[] {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    return cached;
  }
  if (raw === cachedRaw) return cached;
  cachedRaw = raw;
  try {
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    cached = Array.isArray(list)
      ? list.filter(
          (r): r is RecentWatch =>
            !!r && typeof r === "object" && typeof r.imdbId === "string" && typeof r.name === "string",
        )
      : EMPTY;
  } catch {
    cached = EMPTY;
  }
  return cached;
}

function write(list: RecentWatch[]) {
  const raw = JSON.stringify(list.slice(0, MAX));
  try {
    localStorage.setItem(KEY, raw);
  } catch {
    // sem localStorage: vale só até recarregar
  }
  cachedRaw = raw;
  cached = list.slice(0, MAX);
  listeners.forEach((l) => l());
}

export function useRecentWatches(): RecentWatch[] {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    read,
    () => EMPTY,
  );
}

export function findRecent(imdbId: string): RecentWatch | undefined {
  return read().find((r) => r.imdbId === imdbId);
}

const sameEp = (a: { season?: number; episode?: number }, b: { season?: number; episode?: number }) =>
  a.season === b.season && a.episode === b.episode;

/**
 * Guarda o que está passando. Chamado a cada mudança de estado do Cinema
 * (heartbeat de 4 s): só grava quando muda algo que importa, pra não
 * escrever no localStorage toda hora.
 */
export function rememberWatch(w: Omit<RecentWatch, "at" | "ended">, playing: boolean) {
  if (!w.imdbId || !w.name) return;
  const list = read();
  const old = list.find((r) => r.imdbId === w.imdbId);
  const now = Date.now();
  if (old && sameEp(old, w)) {
    // Acabou e ficou parado no fim: não volta a ser "parou em 45:00".
    if (old.ended && !playing) return;
    const changed =
      Math.abs(old.time - w.time) >= 15 ||
      now - old.at > 60_000 ||
      old.poster !== w.poster ||
      (w.episodeId && old.episodeId !== w.episodeId) ||
      list[0] !== old;
    // Acabou mas está tocando de novo: volta a valer o "parou em".
    if (!changed && !old.ended) return;
    write([{ ...old, ...w, episodeId: w.episodeId ?? old.episodeId, ended: undefined, at: now }, ...list.filter((r) => r !== old)]);
    return;
  }
  write([{ ...w, at: now }, ...list.filter((r) => r.imdbId !== w.imdbId)]);
}

/** O vídeo chegou no fim: da próxima vez sugere o próximo episódio, sem "continuar de". */
export function markEnded(imdbId: string, season?: number, episode?: number) {
  const list = read();
  const old = list.find((r) => r.imdbId === imdbId);
  if (!old || !sameEp(old, { season, episode }) || old.ended) return;
  write(list.map((r) => (r === old ? { ...r, ended: true, time: 0 } : r)));
}

export function forgetWatch(imdbId: string) {
  write(read().filter((r) => r.imdbId !== imdbId));
}

/* ----------------------- links que não tocaram (sessão) ---------------------- */

const failedUrls = new Set<string>();
export function markStreamFailed(url: string) {
  if (url) failedUrls.add(url);
}
export function streamFailed(url: string | undefined) {
  return !!url && failedUrls.has(url);
}

/** "1:02:05" / "38:20". */
export function fmtTime(sec: number) {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** Dá pra continuar de onde parou (passou de 1 min e não acabou). */
export const canResume = (r: Pick<RecentWatch, "time" | "ended"> | undefined) => !!r && !r.ended && r.time >= 60;
