"use client";

import { useEffect } from "react";
import { useIsSpeaking, useParticipants } from "@livekit/components-react";
import type { Participant } from "livekit-client";
import { useFastSpeaking } from "@/lib/useFastSpeaking";
import { clearSpeaking, setSpeaking } from "@/lib/speaking";
import { JOIN_LEAVE_EVENTS } from "@/lib/participantEvents";

/** Mede quem está falando na call e publica em lib/speaking.ts. */
export function SpeakingTracker() {
  const participants = useParticipants({ updateOnlyOn: JOIN_LEAVE_EVENTS });
  useEffect(() => () => clearSpeaking(), []);
  return (
    <>
      {participants.map((p) => (
        <Probe key={p.identity} participant={p} />
      ))}
    </>
  );
}

function Probe({ participant }: { participant: Participant }) {
  const server = useIsSpeaking(participant);
  const speaking = useFastSpeaking(participant, server);
  const id = participant.identity;
  useEffect(() => {
    setSpeaking(id, speaking);
  }, [id, speaking]);
  useEffect(() => () => setSpeaking(id, false), [id]);
  return null;
}
