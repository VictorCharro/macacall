"use client";

import { createContext, useContext, useEffect } from "react";
import { CINEMA_SLOTS, type CinemaState, type CinemaSync, roomTime, useCinemaSync } from "@/hooks/useCinemaSync";
import { rememberWatch } from "@/lib/cinemaRecent";
import { youtubeIdFromStream } from "@/lib/youtube";

const Ctx = createContext<CinemaSync[] | null>(null);
/** Qual Cinema os componentes de dentro usam (0 = Cinema 1). */
const SlotCtx = createContext(0);

/**
 * Dentro da `<LiveKitRoom>`: os Cinemas da call (CINEMA_SLOTS = 2), cada um
 * com estado, dono e sincronia próprios (tópicos separados).
 */
export function CinemaProvider({ children }: { children: React.ReactNode }) {
  // Número fixo de hooks (CINEMA_SLOTS é constante).
  const one = useCinemaSync(0);
  const two = useCinemaSync(1);
  const value = [one, two].slice(0, CINEMA_SLOTS);
  useRememberWatch(one.state);
  useRememberWatch(two.state);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Faz `useCinema()` de dentro apontar pro Cinema `index`. */
export function CinemaSlotProvider({ index, children }: { index: number; children: React.ReactNode }) {
  return <SlotCtx.Provider value={index}>{children}</SlotCtx.Provider>;
}

/** O Cinema do slot atual (CinemaSlotProvider; padrão o primeiro). */
export function useCinema(): CinemaSync {
  const v = useContext(Ctx);
  const slot = useContext(SlotCtx);
  if (!v) throw new Error("useCinema fora do CinemaProvider");
  return v[slot] ?? v[0];
}

/** Todos os Cinemas da call. */
export function useCinemas(): CinemaSync[] {
  const v = useContext(Ctx);
  if (!v) throw new Error("useCinemas fora do CinemaProvider");
  return v;
}

/**
 * "Continuar assistindo": guarda no localStorage o filme/episódio que está
 * passando e onde parou. Roda pra todo mundo da call (o estado chega pelo
 * LiveKit), então quem assistiu junto também consegue voltar depois.
 */
function useRememberWatch(s: CinemaState | null) {
  useEffect(() => {
    if (!s?.active || !s.imdbId || youtubeIdFromStream(s.streamUrl)) return;
    rememberWatch(
      {
        type: s.mediaType,
        imdbId: s.imdbId,
        name: s.title,
        poster: s.poster,
        season: s.season,
        episode: s.episode,
        episodeId: s.episodeId,
        time: roomTime(s),
      },
      s.isPlaying,
    );
  }, [s]);
}
export const CinemaCtxForTest = Ctx; // TESTE TEMPORÁRIO (só na branch)
