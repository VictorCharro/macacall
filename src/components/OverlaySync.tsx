"use client";

import { useEffect, useRef, useState } from "react";
import { useIsSpeaking, useParticipants } from "@livekit/components-react";
import type { Participant } from "livekit-client";
import { useLobby } from "@/components/LobbyProvider";
import { avatarUrl } from "@/lib/avatar";
import { useFastSpeaking } from "@/lib/useFastSpeaking";
import {
  desktopOverlay,
  loadOverlaySettings,
  onOverlaySettingsChange,
  type OverlayPerson,
} from "@/lib/overlay";

/**
 * Manda pro overlay do desktop quem está na call e quem está falando.
 * Só envia quando algo muda (no máximo a cada 80 ms), pra não gastar nada
 * à toa. No navegador não faz nada.
 */
export function OverlaySync() {
  const overlay = desktopOverlay();
  const participants = useParticipants();
  const { members, avatarSeeds } = useLobby();
  const [settings, setSettings] = useState(() => loadOverlaySettings());
  const speakingRef = useRef(new Map<string, boolean>());
  const [speakingVersion, setSpeakingVersion] = useState(0);
  const lastSent = useRef("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => onOverlaySettingsChange(setSettings), []);

  useEffect(() => {
    if (!overlay) return;
    const byId = new Map(members.map((m) => [m.identity, m]));
    const people: OverlayPerson[] = participants.map((p) => {
      const m = byId.get(p.identity);
      return {
        id: p.identity,
        name: p.name || p.identity,
        avatar: avatarUrl(avatarSeeds[p.identity] ?? p.identity),
        speaking: speakingRef.current.get(p.identity) ?? false,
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
  }, [overlay, participants, members, avatarSeeds, settings, speakingVersion]);

  // Saiu da call: some com o overlay.
  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
      desktopOverlay()?.update(null);
    };
  }, []);

  if (!overlay) return null;
  return (
    <>
      {participants.map((p) => (
        <SpeakingProbe
          key={p.identity}
          participant={p}
          onChange={(speaking) => {
            if (speakingRef.current.get(p.identity) === speaking) return;
            speakingRef.current.set(p.identity, speaking);
            setSpeakingVersion((v) => v + 1);
          }}
        />
      ))}
    </>
  );
}

function SpeakingProbe({
  participant,
  onChange,
}: {
  participant: Participant;
  onChange: (speaking: boolean) => void;
}) {
  const server = useIsSpeaking(participant);
  const speaking = useFastSpeaking(participant, server);
  const cb = useRef(onChange);
  useEffect(() => {
    cb.current = onChange;
  });
  useEffect(() => {
    cb.current(speaking);
  }, [speaking]);
  return null;
}
