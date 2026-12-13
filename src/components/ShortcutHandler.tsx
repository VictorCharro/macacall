"use client";

import { useEffect, useRef } from "react";
import { useCall } from "@/components/CallProvider";
import {
  desktopShortcuts,
  isRecordingShortcut,
  loadShortcuts,
  onRecordingChange,
  onShortcutsChange,
  shortcutFromEvent,
  type ShortcutAction,
  type Shortcuts,
} from "@/lib/shortcuts";

/** Liga os atalhos de mutar/ensurdecer (globais no desktop, por aba no navegador). */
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

    const desktop = desktopShortcuts();
    if (desktop) {
      let current: Shortcuts = loadShortcuts();
      const register = () =>
        void desktop.set(isRecordingShortcut() ? { mute: null, deafen: null } : current).catch(() => {});
      register();
      const offChange = onShortcutsChange((s) => {
        current = s;
        register();
      });
      const offRecording = onRecordingChange(register);
      const offTriggered = desktop.onTriggered(run);
      return () => {
        offChange();
        offRecording();
        offTriggered();
      };
    }

    let current: Shortcuts = loadShortcuts();
    const offChange = onShortcutsChange((s) => {
      current = s;
    });
    function onKey(e: KeyboardEvent) {
      if (isRecordingShortcut() || e.repeat) return;
      const combo = shortcutFromEvent(e);
      if (!combo) return;
      const action = (Object.keys(current) as ShortcutAction[]).find((a) => current[a] === combo);
      if (!action) return;
      e.preventDefault();
      run(action);
    }
    window.addEventListener("keydown", onKey);
    return () => {
      offChange();
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  return null;
}
