"use client";

import { useEffect, useRef } from "react";
import { useCall } from "@/components/CallProvider";
import { playSound } from "@/lib/sounds";

/** Toca o som de mutar/ensurdecer quando o estado muda (botão ou atalho). */
export function MuteSounds() {
  const { micEnabled, deafened } = useCall();
  const prev = useRef({ micEnabled, deafened });

  useEffect(() => {
    const before = prev.current;
    prev.current = { micEnabled, deafened };
    if (before.deafened !== deafened) {
      playSound(deafened ? "deafen" : "undeafen");
    } else if (before.micEnabled !== micEnabled) {
      playSound(micEnabled ? "unmute" : "mute");
    }
  }, [micEnabled, deafened]);

  return null;
}
