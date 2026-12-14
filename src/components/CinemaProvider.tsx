"use client";

import { createContext, useContext } from "react";
import { type CinemaSync, useCinemaSync } from "@/hooks/useCinemaSync";

const Ctx = createContext<CinemaSync | null>(null);

/** Dentro da `<LiveKitRoom>`: um único estado de cinema pra call toda. */
export function CinemaProvider({ children }: { children: React.ReactNode }) {
  const value = useCinemaSync();
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useCinema(): CinemaSync {
  const v = useContext(Ctx);
  if (!v) throw new Error("useCinema fora do CinemaProvider");
  return v;
}
