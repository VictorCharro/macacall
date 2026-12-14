/**
 * Filtro de ruído do mic, escolhido por pessoa em Configurações > Voz e
 * vídeo (salvo no localStorage). Roda no navegador/app, no próprio PC de
 * quem fala (src/lib/micNoiseProcessor.ts), então funciona com o LiveKit
 * próprio. Trocar aplica na hora, sem sair da call.
 *
 * - "deepfilternet": DeepFilterNet3. Melhor qualidade, mais pesado (e baixa
 *   ~22 MB na primeira vez, depois fica em cache). Padrão.
 * - "rnnoise": RNNoise. Leve, corta menos. Se ninguém usar, sai depois.
 * - "off": sem filtro (fica só a supressão básica do navegador).
 *
 * Antes era o Krisp do LiveKit Cloud (liga/desliga em "macacall-noise-filter").
 * Quem tinha desligado continua sem filtro; o resto vai pro DeepFilterNet.
 */
export type NoiseFilterKind = "deepfilternet" | "rnnoise" | "off";

export const NOISE_FILTER_OPTIONS: { id: NoiseFilterKind; label: string; hint: string }[] = [
  {
    id: "deepfilternet",
    label: "DeepFilterNet (recomendado)",
    hint: "Melhor qualidade: tira teclado, ventilador e barulho de fundo sem deixar a voz robótica. Usa mais processador.",
  },
  {
    id: "rnnoise",
    label: "RNNoise (leve)",
    hint: "Mais leve, bom pra PC fraco ou celular. Corta menos barulho, principalmente teclado.",
  },
  {
    id: "off",
    label: "Sem filtro",
    hint: "Só a supressão básica do navegador. Use se a sua voz ficar cortando ou abafada com os filtros.",
  },
];

const KEY = "macacall-noise-filter-kind";
const OLD_KEY = "macacall-noise-filter";
const listeners = new Set<(kind: NoiseFilterKind) => void>();

function isKind(v: unknown): v is NoiseFilterKind {
  return v === "deepfilternet" || v === "rnnoise" || v === "off";
}

export function getNoiseFilterKind(): NoiseFilterKind {
  if (typeof window === "undefined") return "deepfilternet";
  try {
    const saved = localStorage.getItem(KEY);
    if (isKind(saved)) return saved;
    return localStorage.getItem(OLD_KEY) === "0" ? "off" : "deepfilternet";
  } catch {
    return "deepfilternet";
  }
}

export function setNoiseFilterKind(kind: NoiseFilterKind) {
  try {
    localStorage.setItem(KEY, kind);
  } catch {}
  listeners.forEach((l) => l(kind));
}

export function onNoiseFilterChange(listener: (kind: NoiseFilterKind) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** O que está rodando agora no mic (pra mostrar em Configurações). */
export type NoiseFilterStatus =
  | { state: "idle" }
  | { state: "loading"; kind: Exclude<NoiseFilterKind, "off"> }
  | { state: "on"; kind: Exclude<NoiseFilterKind, "off"> }
  | { state: "off" };

let status: NoiseFilterStatus = { state: "idle" };
const statusListeners = new Set<(s: NoiseFilterStatus) => void>();

export function getNoiseFilterStatus() {
  return status;
}

export function setNoiseFilterStatus(next: NoiseFilterStatus) {
  status = next;
  statusListeners.forEach((l) => l(next));
}

export function onNoiseFilterStatus(listener: (s: NoiseFilterStatus) => void) {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}
