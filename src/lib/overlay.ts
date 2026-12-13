/**
 * Overlay do app desktop (igual ao do Discord): quem está na call aparece no
 * cantinho da tela, por cima do jogo, com o anel verde de quem está falando.
 * Só existe no desktop (janela transparente que deixa o clique passar, ver
 * "Overlay" em desktop/main.js). Funciona por cima de jogo em janela ou tela
 * cheia sem borda; tela cheia exclusiva fica por cima do overlay.
 */
export type OverlayCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";
export type OverlaySettings = { enabled: boolean; corner: OverlayCorner };
export type OverlayPerson = {
  id: string;
  name: string;
  avatar: string;
  speaking: boolean;
  muted: boolean;
  deafened: boolean;
};
export type OverlayState = OverlaySettings & { people: OverlayPerson[] };

export const OVERLAY_CORNERS: { id: OverlayCorner; label: string }[] = [
  { id: "top-left", label: "Em cima, esquerda" },
  { id: "top-right", label: "Em cima, direita" },
  { id: "bottom-left", label: "Embaixo, esquerda" },
  { id: "bottom-right", label: "Embaixo, direita" },
];

const KEY = "macacall-overlay";
const DEFAULT: OverlaySettings = { enabled: true, corner: "top-left" };
const listeners = new Set<(s: OverlaySettings) => void>();

export function loadOverlaySettings(): OverlaySettings {
  if (typeof window === "undefined") return DEFAULT;
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<OverlaySettings> | null;
    return {
      enabled: typeof raw?.enabled === "boolean" ? raw.enabled : DEFAULT.enabled,
      corner: OVERLAY_CORNERS.some((c) => c.id === raw?.corner) ? (raw!.corner as OverlayCorner) : DEFAULT.corner,
    };
  } catch {
    return DEFAULT;
  }
}

export function saveOverlaySettings(next: OverlaySettings) {
  localStorage.setItem(KEY, JSON.stringify(next));
  listeners.forEach((l) => l(next));
}

export function onOverlaySettingsChange(listener: (s: OverlaySettings) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

type DesktopOverlay = { update: (state: OverlayState | null) => void };

export function desktopOverlay(): DesktopOverlay | null {
  if (typeof window === "undefined") return null;
  const api = (window as unknown as { macacallDesktop?: { overlay?: DesktopOverlay } }).macacallDesktop;
  return api?.overlay ?? null;
}
