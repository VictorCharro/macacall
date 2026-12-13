/**
 * Atalhos de teclado (mutar mic / ensurdecer). Qualquer tecla vale, sozinha
 * ou com Ctrl/Alt/Shift/Win (ex.: "+" sozinho pra mutar, igual ao Discord).
 *
 * O atalho é guardado pela tecla física (KeyboardEvent.code, ex. "Equal",
 * "NumpadAdd") mais os modificadores -- "Shift+Equal". Isso vale nos dois
 * lados:
 *  - app desktop: o main.js escuta o teclado do sistema todo (uiohook) sem
 *    "roubar" a tecla, então funciona no meio do jogo e a tecla continua
 *    digitando normal nos outros programas;
 *  - navegador / janela do app em foco: keydown na página, ignorando quando
 *    você está digitando num campo de texto (a não ser com Ctrl/Alt/Win).
 */
export type ShortcutAction = "mute" | "deafen";
export type Shortcut = { combo: string; label: string };
export type Shortcuts = Record<ShortcutAction, Shortcut | null>;

export const SHORTCUT_LABELS: Record<ShortcutAction, string> = {
  mute: "Mutar / desmutar microfone",
  deafen: "Ensurdecer / voltar a ouvir",
};

// Sem atalho padrão (igual ao Discord): cada um escolhe a tecla que quiser.
export const DEFAULT_SHORTCUTS: Shortcuts = { mute: null, deafen: null };

const KEY = "macacall-shortcuts-v2";

function validShortcut(v: unknown): Shortcut | null {
  if (!v || typeof v !== "object") return null;
  const s = v as Partial<Shortcut>;
  return typeof s.combo === "string" && typeof s.label === "string" ? { combo: s.combo, label: s.label } : null;
}

export function loadShortcuts(): Shortcuts {
  if (typeof window === "undefined") return DEFAULT_SHORTCUTS;
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Record<ShortcutAction, unknown>> | null;
    if (!raw) return DEFAULT_SHORTCUTS;
    return { mute: validShortcut(raw.mute), deafen: validShortcut(raw.deafen) };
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
  "ControlLeft", "ControlRight", "ShiftLeft", "ShiftRight", "AltLeft", "AltRight", "MetaLeft", "MetaRight", "OSLeft", "OSRight",
]);

type KeyEventLike = Pick<KeyboardEvent, "code" | "key" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">;

const MODIFIERS = [
  { prop: "ctrlKey", name: "Ctrl", label: "Ctrl" },
  { prop: "altKey", name: "Alt", label: "Alt" },
  { prop: "shiftKey", name: "Shift", label: "Shift" },
  { prop: "metaKey", name: "Meta", label: "Win" },
] as const;

export function hasCommandModifier(combo: string) {
  return /(^|\+)(Ctrl|Alt|Meta)\+/.test(combo);
}

/** Converte um keydown em atalho ({ combo: "Shift+Equal", label: "Shift + +" }). */
export function shortcutFromEvent(e: KeyEventLike): Shortcut | null {
  if (!e.code || MODIFIER_CODES.has(e.code) || e.code === "Escape") return null;
  const mods = MODIFIERS.filter((m) => e[m.prop]);
  return {
    combo: [...mods.map((m) => m.name), e.code].join("+"),
    label: [...mods.map((m) => m.label), keyLabel(e)].join(" + "),
  };
}

function keyLabel(e: KeyEventLike) {
  if (e.code.startsWith("Numpad")) {
    const rest = e.code.slice(6);
    const names: Record<string, string> = { Add: "+", Subtract: "-", Multiply: "*", Divide: "/", Decimal: ",", Enter: "Enter" };
    return `Num ${names[rest] ?? rest}`;
  }
  if (e.key === " ") return "Espaço";
  if (e.key.length === 1) return e.key.toUpperCase();
  const names: Record<string, string> = {
    ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", Backspace: "Backspace", Delete: "Delete",
  };
  return names[e.key] ?? e.key;
}

type DesktopShortcuts = {
  set: (map: Record<ShortcutAction, string | null>) => Promise<ShortcutAction[]>;
  onTriggered: (cb: (action: ShortcutAction) => void) => () => void;
};

export function desktopShortcuts(): DesktopShortcuts | null {
  if (typeof window === "undefined") return null;
  const api = (window as unknown as { macacallDesktop?: { shortcuts?: DesktopShortcuts } }).macacallDesktop;
  return api?.shortcuts ?? null;
}

/** Só os combos, no formato que o main.js do desktop recebe. */
export function comboMap(s: Shortcuts): Record<ShortcutAction, string | null> {
  return { mute: s.mute?.combo ?? null, deafen: s.deafen?.combo ?? null };
}

// Enquanto a pessoa grava um atalho novo, os atalhos ativos ficam desligados.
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
