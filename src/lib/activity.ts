"use client";

import { useSyncExternalStore } from "react";

/**
 * "Jogando agora": o app desktop detecta o jogo em primeiro plano (ver
 * desktop/main.js) e o site publica o nome como atributo `game` no lobby.
 * No navegador comum não existe.
 */
type DesktopActivity = {
  setEnabled: (on: boolean) => void;
  onGame: (cb: (name: string | null) => void) => () => void;
};

export function desktopActivity(): DesktopActivity | null {
  if (typeof window === "undefined") return null;
  const api = (window as unknown as { macacallDesktop?: { activity?: DesktopActivity } })
    .macacallDesktop;
  return api?.activity ?? null;
}

const KEY = "macacall-show-game";
const listeners = new Set<() => void>();

export function loadShowGame() {
  try {
    return localStorage.getItem(KEY) !== "0";
  } catch {
    return true;
  }
}

export function saveShowGame(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? "1" : "0");
  } catch {
    // sem localStorage: vale só agora
  }
  for (const l of listeners) l();
}

export function useShowGame() {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    loadShowGame,
    () => true,
  );
}

/** Nome do jogo limpo pra exibir (vem de atributo de outra pessoa). */
export function cleanGame(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/\s+/g, " ").trim().slice(0, 40);
  return s || null;
}
