import { useEffect, useState } from "react";

/**
 * "Assistir" por transmissão, igual ao Discord: a tela de cada pessoa só é
 * baixada (vídeo + som da tela) depois de clicar em Assistir naquela tela.
 * Quem não está assistindo não gasta internet nem PC com ela. Vale pra
 * sessão inteira: se a pessoa parar e voltar a transmitir, continua
 * assistindo. A assinatura em si é feita em CallLiveKitSession
 * (ScreenWatchManager).
 */
const watching = new Set<string>();
const listeners = new Set<() => void>();

export function isWatching(identity: string) {
  return watching.has(identity);
}

export function setWatching(identity: string, value: boolean) {
  if (value === watching.has(identity)) return;
  if (value) watching.add(identity);
  else watching.delete(identity);
  listeners.forEach((l) => l());
}

export function onWatchingChange(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useIsWatching(identity: string) {
  const [, setVersion] = useState(0);
  useEffect(() => onWatchingChange(() => setVersion((v) => v + 1)), []);
  return isWatching(identity);
}
