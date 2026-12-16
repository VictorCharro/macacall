"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { useLobbyPeople } from "@/components/LobbyProvider";
import { useCall } from "@/components/CallProvider";
import { avatarUrl } from "@/lib/avatar";
import { VOICE_CHANNELS } from "@/lib/rooms";

/**
 * Aviso de quem entrou numa call (só no app desktop): quando alguém que já
 * estava online entra num canal de voz e a janela do MacaCall não está na
 * frente, o desktop mostra uma janelinha no canto da tela com "Fulano entrou
 * em Call" e o botão "Entrar na call". Liga/desliga em Configurações >
 * Windows.
 */
type DesktopJoinToast = {
  show: (data: {
    name: string;
    avatar: string;
    channelName: string;
    roomId: string;
    canJoin: boolean;
  }) => void;
  onJoin: (cb: (roomId: string) => void) => () => void;
};

export function desktopJoinToast(): DesktopJoinToast | null {
  if (typeof window === "undefined") return null;
  const api = (window as unknown as { macacallDesktop?: { joinToast?: DesktopJoinToast } })
    .macacallDesktop;
  return api?.joinToast ?? null;
}

const KEY = "macacall-join-toast";
const listeners = new Set<() => void>();

export function loadJoinToastEnabled() {
  try {
    return localStorage.getItem(KEY) !== "0";
  } catch {
    return true;
  }
}

export function saveJoinToastEnabled(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? "1" : "0");
  } catch {
    // sem localStorage
  }
  listeners.forEach((l) => l());
}

export function useJoinToastEnabled() {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    loadJoinToastEnabled,
    () => true,
  );
}

export function JoinNotifier() {
  const { members, connected } = useLobbyPeople();
  const { activeCall, joinCall } = useCall();
  const enabled = useJoinToastEnabled();
  const prevRef = useRef<Map<string, string | null> | null>(null);
  const activeRef = useRef(activeCall?.roomId ?? null);
  useEffect(() => {
    activeRef.current = activeCall?.roomId ?? null;
  }, [activeCall]);

  // Clique em "Entrar na call" no aviso.
  useEffect(() => {
    const api = desktopJoinToast();
    if (!api) return;
    return api.onJoin((roomId) => {
      const ch = VOICE_CHANNELS.find((c) => c.slug === roomId);
      if (ch && activeRef.current !== ch.slug) joinCall(ch.slug, ch.name, `/?canal=${ch.slug}`);
    });
  }, [joinCall]);

  useEffect(() => {
    if (!connected) {
      // Reconectando: recomeça do zero pra não avisar de quem já estava lá.
      prevRef.current = null;
      return;
    }
    const prev = prevRef.current;
    const next = new Map(members.map((m) => [m.identity, m.voice]));
    prevRef.current = next;
    const api = desktopJoinToast();
    if (!prev || !api || !enabled) return;
    // Janela na frente: você já vê na lista, não precisa de aviso.
    if (document.hasFocus()) return;
    for (const m of members) {
      if (m.isLocal || !m.voice || !prev.has(m.identity)) continue;
      if (prev.get(m.identity) === m.voice) continue;
      const ch = VOICE_CHANNELS.find((c) => c.slug === m.voice);
      if (!ch) continue;
      api.show({
        name: m.name,
        avatar: avatarUrl(m.avatar),
        channelName: ch.name,
        roomId: ch.slug,
        canJoin: activeRef.current !== ch.slug,
      });
    }
  }, [members, connected, enabled]);

  return null;
}
