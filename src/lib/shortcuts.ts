/**
 * Atalhos de teclado (mutar mic / ensurdecer). Guardados no formato de
 * "accelerator" do Electron ("Ctrl+Shift+M"), que serve pros dois lados:
 *  - app desktop: registrado como atalho global (globalShortcut), funciona
 *    com o MacaCall em segundo plano, no meio do jogo;
 *  - navegador: ouvido com keydown só enquanto a aba está em foco.
 */
export type ShortcutAction = "mute" | "deafen";
export type Shortcuts = Record<ShortcutAction, string | null>;

export const SHORTCUT_LABELS: Record<ShortcutAction, string> = {
  mute: "Mutar / desmutar microfone",
  deafen: "Ensurdecer / voltar a ouvir",
};

export const DEFAULT_SHORTCUTS: Shortcuts = {
  mute: "Ctrl+Shift+M",
  deafen: "Ctrl+Shift+D",
};

const KEY = "macacall-shortcuts";

export function loadShortcuts(): Shortcuts {
  if (typeof window === "undefined") return DEFAULT_SHORTCUTS;
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Shortcuts> | null;
    if (!raw) return DEFAULT_SHORTCUTS;
    return {
      mute: raw.mute === undefined ? DEFAULT_SHORTCUTS.mute : raw.mute,
      deafen: raw.deafen === undefined ? DEFAULT_SHORTCUTS.deafen : raw.deafen,
    };
  } catch {
    return DEFAULT_SHORTCUTS;
  }
}

const listeners = new Set<(s: Shortcuts) => void>();

export function saveShortcuts(next: Shortcuts) {
  localStorage.setItem(KEY, JSON.stringify(next));
  listeners.forEach((l) => l(next));
}

export function onShortcutsChange(listener: (s: Shortcuts) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const MODIFIER_CODES = new Set([
  "ControlLeft", "ControlRight", "ShiftLeft", "ShiftRight", "AltLeft", "AltRight", "MetaLeft", "MetaRight",
]);

const CODE_NAMES: Record<string, string> = {
  Space: "Space",
  Enter: "Enter",
  Tab: "Tab",
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Insert: "Insert",
  Delete: "Delete",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  Pause: "Pause",
  ScrollLock: "Scrolllock",
};

/** Nome da tecla (sem modificadores) no formato do Electron, ou null. */
function keyName(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  if (/^Numpad[0-9]$/.test(code)) return `num${code.slice(6)}`;
  return CODE_NAMES[code] ?? null;
}

/**
 * Converte um keydown em atalho ("Ctrl+Shift+M"). Exige Ctrl/Alt/Win junto,
 * exceto F1–F24 e teclas do teclado numérico, pra não sequestrar letra comum
 * do sistema todo (no desktop o atalho é global).
 */
export function shortcutFromEvent(e: KeyboardEvent | React.KeyboardEvent): string | null {
  if (MODIFIER_CODES.has(e.code)) return null;
  const key = keyName(e.code);
  if (!key) return null;
  const mods: string[] = [];
  if (e.ctrlKey) mods.push("Ctrl");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  if (e.metaKey) mods.push("Super");
  const standalone = /^F\d+$/.test(key) || key.startsWith("num");
  if (!standalone && !mods.some((m) => m !== "Shift")) return null;
  return [...mods, key].join("+");
}

/** Texto pra mostrar ("Ctrl + Shift + M"). */
export function formatShortcut(s: string) {
  return s
    .split("+")
    .map((p) => (p === "Super" ? "Win" : p.startsWith("num") ? `Num ${p.slice(3)}` : p))
    .join(" + ");
}

type DesktopShortcuts = {
  set: (map: Shortcuts) => Promise<ShortcutAction[]>;
  onTriggered: (cb: (action: ShortcutAction) => void) => () => void;
};

export function desktopShortcuts(): DesktopShortcuts | null {
  if (typeof window === "undefined") return null;
  const api = (window as unknown as { macacallDesktop?: { shortcuts?: DesktopShortcuts } }).macacallDesktop;
  return api?.shortcuts ?? null;
}

// Enquanto a pessoa grava um atalho novo, os atalhos ativos ficam desligados
// (senão o global do desktop "come" a tecla antes da página ver).
let recording = false;
const recordingListeners = new Set<(v: boolean) => void>();

export function isRecordingShortcut() {
  return recording;
}

export function setRecordingShortcut(value: boolean) {
  recording = value;
  recordingListeners.forEach((l) => l(value));
}

export function onRecordingChange(listener: (v: boolean) => void) {
  recordingListeners.add(listener);
  return () => {
    recordingListeners.delete(listener);
  };
}
