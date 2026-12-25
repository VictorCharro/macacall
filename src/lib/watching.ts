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

/**
 * Chave de "assistir" de uma tela: o identity da pessoa pra tela principal
 * (e o som dela), "identity#2" pra segunda tela da mesma pessoa.
 */
export function screenWatchKey(identity: string, trackName?: string) {
  return trackName === "screen-2" ? `${identity}#2` : identity;
}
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

// A sua própria transmissão: por padrão a prévia fica escondida (mostrar a
// própria captura em 1080p/60 o tempo todo puxava GPU à toa enquanto você
// joga). "Ver minha transmissão" mostra, só no seu app; quem assiste recebe
// igual de qualquer jeito.
let ownHidden = true;

export function isOwnWatched() {
  return !ownHidden;
}

export function setOwnWatched(value: boolean) {
  if (ownHidden === !value) return;
  ownHidden = !value;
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
