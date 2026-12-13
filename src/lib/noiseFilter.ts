/**
 * Supressão de ruído do mic (Krisp, via LiveKit): corta teclado, ventilador
 * e barulho de fundo. Sempre esteve ligada; agora dá pra desligar em
 * Configurações > Voz e vídeo. Padrão continua ligado.
 */
const KEY = "macacall-noise-filter";
const listeners = new Set<(on: boolean) => void>();

export function noiseFilterEnabled() {
  if (typeof window === "undefined") return true;
  return localStorage.getItem(KEY) !== "0";
}

export function setNoiseFilterPref(on: boolean) {
  localStorage.setItem(KEY, on ? "1" : "0");
  listeners.forEach((l) => l(on));
}

export function onNoiseFilterChange(listener: (on: boolean) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
