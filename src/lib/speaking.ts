"use client";

import { useSyncExternalStore } from "react";

/**
 * Quem está falando agora na call (identity). Preenchido pelo
 * `SpeakingTracker` (dentro da sala) e lido pela barra lateral, pelo painel
 * do usuário e pelo overlay, sem cada um medir o áudio de novo.
 */
const speaking = new Set<string>();
const listeners = new Set<() => void>();

function notify() {
  for (const l of listeners) l();
}

export function setSpeaking(identity: string, value: boolean) {
  if (speaking.has(identity) === value) return;
  if (value) speaking.add(identity);
  else speaking.delete(identity);
  notify();
}

export function clearSpeaking() {
  if (speaking.size === 0) return;
  speaking.clear();
  notify();
}

export function isSpeakingId(identity: string) {
  return speaking.has(identity);
}

export function onSpeakingChange(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useIsSpeakingId(identity: string) {
  return useSyncExternalStore(
    onSpeakingChange,
    () => speaking.has(identity),
    () => false,
  );
}
