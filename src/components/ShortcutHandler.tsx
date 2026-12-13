"use client";

import { useEffect, useRef } from "react";
import { useCall } from "@/components/CallProvider";
import {
  comboMap,
  desktopShortcuts,
  hasCommandModifier,
  isRecordingShortcut,
  loadShortcuts,
  onRecordingChange,
  onShortcutsChange,
  shortcutFromEvent,
  type ShortcutAction,
  type Shortcuts,
} from "@/lib/shortcuts";

function isTyping(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

/**
 * Liga os atalhos de mutar/ensurdecer. Com a janela em foco é sempre aqui
 * (keydown); no app desktop o main.js cuida de quando o MacaCall está em
 * segundo plano (teclado do sistema todo, sem roubar a tecla).
 */
export function ShortcutHandler() {
  const { toggleMic, toggleDeafen } = useCall();
  const actionsRef = useRef({ toggleMic, toggleDeafen });
  useEffect(() => {
    actionsRef.current = { toggleMic, toggleDeafen };
  }, [toggleMic, toggleDeafen]);

  useEffect(() => {
    function run(action: ShortcutAction) {
      if (action === "mute") actionsRef.current.toggleMic();
      else actionsRef.current.toggleDeafen();
    }

    let current: Shortcuts = loadShortcuts();
    const desktop = desktopShortcuts();
    const register = () => {
      if (!desktop) return;
      void desktop
        .set(isRecordingShortcut() ? { mute: null, deafen: null } : comboMap(current))
        .catch(() => {});
    };
    register();
    const offChange = onShortcutsChange((s) => {
      current = s;
      register();
    });
    const offRecording = onRecordingChange(register);
    const offTriggered = desktop?.onTriggered(run);

    function onKey(e: KeyboardEvent) {
      if (isRecordingShortcut() || e.repeat) return;
      const shortcut = shortcutFromEvent(e);
      if (!shortcut) return;
      // Tecla sozinha (ex.: "+") não conta enquanto digita no chat.
      if (isTyping(e.target) && !hasCommandModifier(shortcut.combo)) return;
      const action = (Object.keys(current) as ShortcutAction[]).find(
        (a) => current[a]?.combo === shortcut.combo,
      );
      if (!action) return;
      e.preventDefault();
      run(action);
    }
    window.addEventListener("keydown", onKey);
    return () => {
      offChange();
      offRecording();
      offTriggered?.();
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  return null;
}
