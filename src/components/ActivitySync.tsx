"use client";

import { useEffect } from "react";
import { useLobbyActions } from "@/components/LobbyProvider";
import { cleanGame, desktopActivity, useShowGame } from "@/lib/activity";

/** Publica no lobby o jogo que você está jogando (só no app desktop). */
export function ActivitySync() {
  const { setPresence } = useLobbyActions();
  const show = useShowGame();

  useEffect(() => {
    const api = desktopActivity();
    if (!api) return;
    const off = api.onGame((name) => setPresence({ game: show ? (cleanGame(name) ?? "") : "" }));
    api.setEnabled(show);
    if (!show) setPresence({ game: "" });
    return () => {
      off();
      api.setEnabled(false);
    };
  }, [show, setPresence]);

  return null;
}
