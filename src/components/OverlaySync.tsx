"use client";

import { useEffect, useRef, useState } from "react";
import { useParticipants } from "@livekit/components-react";
import { useAvatarSeeds, useLobbyPeople } from "@/components/LobbyProvider";
import { avatarUrl } from "@/lib/avatar";
import { useSeason } from "@/components/Seasonal";
import { isSpeakingId, onSpeakingChange } from "@/lib/speaking";
import {
  desktopOverlay,
  loadOverlaySettings,
  onOverlaySettingsChange,
  type OverlayPerson,
} from "@/lib/overlay";
import { PEOPLE_EVENTS } from "@/lib/participantEvents";

/**
 * Manda pro overlay do desktop quem está na call e quem está falando.
 * Só envia quando algo muda (no máximo a cada 80 ms), pra não gastar nada
 * à toa. No navegador não faz nada.
 */
export function OverlaySync() {
  const overlay = desktopOverlay();
  const participants = useParticipants({ updateOnlyOn: PEOPLE_EVENTS });
  const { members } = useLobbyPeople();
  const avatarSeeds = useAvatarSeeds();
  const season = useSeason(); // avatar com/sem enfeite de fim de ano
  const [settings, setSettings] = useState(() => loadOverlaySettings());
  const [speakingVersion, setSpeakingVersion] = useState(0);
  const lastSent = useRef("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => onOverlaySettingsChange(setSettings), []);
  useEffect(() => {
    if (!overlay) return;
    return onSpeakingChange(() => setSpeakingVersion((v) => v + 1));
  }, [overlay]);

  useEffect(() => {
    if (!overlay) return;
    const byId = new Map(members.map((m) => [m.identity, m]));
    const people: OverlayPerson[] = participants.map((p) => {
      const m = byId.get(p.identity);
      return {
        id: p.identity,
        name: p.name || p.identity,
        avatar: avatarUrl(avatarSeeds[p.identity] ?? p.identity),
        speaking: isSpeakingId(p.identity),
        muted: m?.micMuted ?? false,
        deafened: m?.deafened ?? false,
      };
    });
    const state = { ...settings, people };
    const json = JSON.stringify(state);
    if (json === lastSent.current) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      lastSent.current = json;
      overlay.update(state);
    }, 80);
  }, [overlay, participants, members, avatarSeeds, settings, speakingVersion, season]);

  // Saiu da call: some com o overlay.
  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
      desktopOverlay()?.update(null);
    };
  }, []);

  return null;
}
