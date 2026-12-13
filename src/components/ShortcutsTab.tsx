"use client";

import { useEffect, useState } from "react";
import {
  DEFAULT_SHORTCUTS,
  SHORTCUT_LABELS,
  comboMap,
  desktopShortcuts,
  loadShortcuts,
  saveShortcuts,
  setRecordingShortcut,
  shortcutFromEvent,
  type ShortcutAction,
  type Shortcuts,
} from "@/lib/shortcuts";

const ACTIONS: ShortcutAction[] = ["mute", "deafen"];

export function ShortcutsTab() {
  const [shortcuts, setShortcuts] = useState<Shortcuts>(() => loadShortcuts());
  const [recording, setRecording] = useState<ShortcutAction | null>(null);
  const [failed, setFailed] = useState<ShortcutAction[]>([]);
  const isDesktop = Boolean(desktopShortcuts());

  function commit(next: Shortcuts) {
    setShortcuts(next);
    saveShortcuts(next);
    // No desktop, o Windows recusa atalho que outro programa já pegou.
    const desktop = desktopShortcuts();
    if (desktop) {
      desktop
        .set(comboMap(next))
        .then(setFailed)
        .catch(() => setFailed([]));
    }
  }

  useEffect(() => {
    if (!recording) return;
    setRecordingShortcut(true);
    function onKey(e: KeyboardEvent) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setRecording(null);
        return;
      }
      const shortcut = shortcutFromEvent(e);
      if (!shortcut) return; // só modificador: espera a tecla
      const action = recording!;
      const next = { ...shortcuts, [action]: shortcut };
      // Mesma tecla em duas ações: tira da outra.
      for (const other of ACTIONS) {
        if (other !== action && next[other]?.combo === shortcut.combo) next[other] = null;
      }
      setRecording(null);
      commit(next);
    }
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      setRecordingShortcut(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording]);

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted">
        {isDesktop
          ? "Funcionam mesmo com o MacaCall em segundo plano (no meio do jogo) e a tecla continua funcionando normal nos outros programas. Pode ser qualquer tecla, sozinha ou com Ctrl/Alt/Shift."
          : "No navegador os atalhos só funcionam com a aba do MacaCall em foco. No app desktop eles funcionam em qualquer lugar. Pode ser qualquer tecla, sozinha ou com Ctrl/Alt/Shift."}
      </p>

      {ACTIONS.map((action) => (
        <div
          key={action}
          className="flex items-center justify-between gap-3 rounded-xl border border-border bg-background px-4 py-3"
        >
          <div className="min-w-0">
            <p className="text-sm font-semibold text-foreground">{SHORTCUT_LABELS[action]}</p>
            {failed.includes(action) && (
              <p className="text-[11px] text-danger">
                Outro programa já usa esse atalho. Escolha outra combinação.
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setRecording(recording === action ? null : action)}
              className={`min-w-36 rounded-lg border px-3 py-1.5 font-mono text-xs font-semibold transition ${
                recording === action
                  ? "animate-pulse border-primary bg-primary/15 text-primary"
                  : "border-border bg-card-2 text-foreground hover:border-secondary/60"
              }`}
            >
              {recording === action
                ? "Aperte as teclas..."
                : shortcuts[action]
                  ? shortcuts[action]!.label
                  : "Sem atalho"}
            </button>
            {shortcuts[action] && recording !== action && (
              <button
                type="button"
                onClick={() => commit({ ...shortcuts, [action]: null })}
                className="text-xs font-semibold text-muted hover:text-danger"
              >
                Limpar
              </button>
            )}
          </div>
        </div>
      ))}

      <div className="flex items-center justify-between text-[11px] text-muted">
        <span>Tecla sozinha não dispara enquanto você digita no chat do MacaCall. Esc cancela a gravação.</span>
        <button
          type="button"
          onClick={() => commit(DEFAULT_SHORTCUTS)}
          className="shrink-0 font-semibold hover:text-accent"
        >
          Limpar todos
        </button>
      </div>
    </div>
  );
}
