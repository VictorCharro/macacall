"use client";

import { useEffect, useRef, useState } from "react";
import {
  LiveKitRoom,
  RoomAudioRenderer,
  StartAudio,
  useLocalParticipant,
  useRemoteParticipants,
  useRoomContext,
} from "@livekit/components-react";
import { useKrispNoiseFilter } from "@livekit/components-react/krisp";
import {
  ConnectionState,
  type DisconnectReason,
  ParticipantEvent,
  RoomEvent,
  Track,
  type RemoteTrack,
  type RemoteTrackPublication,
  type Room,
  type RoomOptions,
} from "livekit-client";
import "@livekit/components-styles";
import { playSound } from "@/lib/sounds";
import { useLobby } from "@/components/LobbyProvider";
import { OverlaySync } from "@/components/OverlaySync";
import { CinemaProvider } from "@/components/CinemaProvider";
import { SpeakingTracker } from "@/components/SpeakingTracker";
import { usePingMs } from "@/components/PingIndicator";
import { isWatching, onWatchingChange, screenWatchKey } from "@/lib/watching";
import { noiseFilterEnabled, onNoiseFilterChange } from "@/lib/noiseFilter";
import { applySavedVolumes, setDeafenedVolumes, setVolumeRoom } from "@/lib/volumes";
import { loadDevicePreferences, type DevicePreferences } from "@/lib/devicePreferences";

type ActiveCall = { roomId: string; roomName: string; href: string };

/**
 * Everything that actually needs `@livekit/components-react` (a sizable
 * React wrapper) + its CSS + `livekit-client`'s runtime pieces beyond the
 * plain constants CallProvider.tsx needs unconditionally. Split out and
 * loaded via `next/dynamic({ssr:false})` from CallProvider so that bundle
 * cost is deferred until someone actually joins a call, instead of every
 * visitor paying for it on first load of anything under /bandos.
 */
export default function CallLiveKitSession({
  token,
  serverUrl,
  roomOptions,
  micEnabled,
  camOnJoin,
  devicePreferences,
  deafened,
  activeCall,
  roomRef,
  leaveCall,
  joinCall,
  setMicEnabled,
  setDeafened,
  setForceMuted,
  setForceDeafened,
  children,
}: {
  token: string;
  serverUrl: string;
  roomOptions: RoomOptions;
  micEnabled: boolean;
  camOnJoin: boolean;
  devicePreferences: DevicePreferences;
  deafened: boolean;
  activeCall: ActiveCall | null;
  roomRef: React.MutableRefObject<Room | null>;
  leaveCall: (reason?: DisconnectReason) => void;
  joinCall: (roomId: string, roomName: string, href: string) => void;
  setMicEnabled: (value: boolean) => void;
  setDeafened: (value: boolean) => void;
  setForceMuted: (value: boolean) => void;
  setForceDeafened: (value: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <LiveKitRoom
      token={token}
      serverUrl={serverUrl}
      connect
      options={roomOptions}
      audio={
        !micEnabled
          ? false
          : devicePreferences.audioinput
            ? { deviceId: devicePreferences.audioinput }
            : true
      }
      video={
        !camOnJoin
          ? false
          : devicePreferences.videoinput
            ? { deviceId: devicePreferences.videoinput }
            : true
      }
      style={{ display: "contents" }}
      onDisconnected={leaveCall}
    >
      <RoomAudioRenderer />
      {/* Só aparece se o navegador bloquear o som (autoplay). */}
      <StartAudio
        label="Clique pra ativar o som da call"
        className="fixed bottom-24 left-1/2 z-50 -translate-x-1/2 rounded-full bg-primary px-5 py-2.5 text-sm font-bold text-white shadow-xl"
      />
      <SmoothScreenShare />
      <JoinLeaveSounds />
      <ScreenWatchManager />
      <PingPresence />
      <SpeakingTracker />
      <OverlaySync />
      <CallRoomRef roomRef={roomRef} />
      {/* Krisp só existe no LiveKit Cloud; no servidor próprio fica a
          supressão de ruído do próprio navegador (sempre ligada). */}
      {isLiveKitCloud(serverUrl) && <NoiseFilter />}
      <CallDeviceSync
        micEnabled={micEnabled}
        deafened={deafened}
        activeCall={activeCall}
        setMicEnabled={setMicEnabled}
        setDeafened={setDeafened}
        setForceMuted={setForceMuted}
        setForceDeafened={setForceDeafened}
        joinCall={joinCall}
      />
      <CinemaProvider>{children}</CinemaProvider>
    </LiveKitRoom>
  );
}

function isLiveKitCloud(url: string) {
  try {
    return new URL(url).hostname.endsWith(".livekit.cloud");
  } catch {
    return false;
  }
}

/** Turns on LiveKit Cloud's Krisp-based noise cancellation for the local mic
 * as soon as it's published -- runs as a WASM track processor entirely in
 * the browser, on top of (not instead of) the browser's own
 * echoCancellation/noiseSuppression/autoGainControl (already on by default
 * for a plain `audio: true`/`{deviceId}` capture). This is the "supressão
 * de ruído" that was missing: those browser constraints handle echo/gain,
 * Krisp is what actually cuts background noise (keyboard, fan, other people
 * talking) the way Discord's own noise suppression does. No UI toggle for
 * now -- always on, same as it being unconditional in a real Discord call. */
function NoiseFilter() {
  const { setNoiseFilterEnabled } = useKrispNoiseFilter();
  const { microphoneTrack } = useLocalParticipant();
  const [wanted, setWanted] = useState(() => noiseFilterEnabled());

  useEffect(() => onNoiseFilterChange(setWanted), []);

  useEffect(() => {
    if (microphoneTrack) setNoiseFilterEnabled(wanted).catch(() => {});
  }, [microphoneTrack, setNoiseFilterEnabled, wanted]);

  return null;
}

function CallDeviceSync({
  micEnabled,
  deafened,
  activeCall,
  setMicEnabled,
  setDeafened,
  setForceMuted,
  setForceDeafened,
  joinCall,
}: {
  micEnabled: boolean;
  deafened: boolean;
  activeCall: ActiveCall | null;
  setMicEnabled: (value: boolean) => void;
  setDeafened: (value: boolean) => void;
  setForceMuted: (value: boolean) => void;
  setForceDeafened: (value: boolean) => void;
  joinCall: (roomId: string, roomName: string, href: string) => void;
}) {
  const { localParticipant } = useLocalParticipant();
  const remoteParticipants = useRemoteParticipants();
  const prevForceMutedRef = useRef(false);

  useEffect(() => {
    localParticipant.setMicrophoneEnabled(micEnabled).catch(() => {});
  }, [localParticipant, micEnabled]);

  useEffect(() => {
    // Ensurdecer silencia voz e tela. Fora isso, cada pessoa fica no volume
    // que você escolheu (salvo em src/lib/volumes.ts) -- roda de novo quando
    // alguém entra/sai, mas reaplica o salvo em vez de voltar pra 100%.
    setDeafenedVolumes(deafened);
    remoteParticipants.forEach((p) => applySavedVolumes(p));
  }, [remoteParticipants, deafened]);

  // Server-side moderation signals (forced mute, moved to another channel)
  // arrive as attribute updates on our own participant.
  useEffect(() => {
    function handleAttributesChanged() {
      const attrs = localParticipant.attributes;

      const nowForceMuted = attrs.forceMuted === "true";
      setForceMuted(nowForceMuted);
      if (nowForceMuted) {
        setMicEnabled(false);
        // LocalParticipant reconciles its published tracks against every
        // ParticipantInfo update it receives from the server — if the
        // publication's own `isMuted` doesn't already agree with the
        // server-side mute LiveKit just applied (mutePublishedTrack), the
        // SDK "corrects" it by immediately telling the server to unmute
        // again. Muting the publication directly (not just flipping React
        // state, which only calls setMicrophoneEnabled on a later effect)
        // keeps that reconcile from fighting — and racing — the mod-mute.
        localParticipant
          .getTrackPublication(Track.Source.Microphone)
          ?.mute()
          .catch(() => {});
      } else if (prevForceMutedRef.current) {
        // Force-mute was just lifted. We muted the publication directly
        // above (not through setMicrophoneEnabled), so the effect that
        // syncs `micEnabled` never reruns on its own here — without this,
        // the publication stays muted forever and every future reconcile
        // keeps "correcting" the server back to muted, even after an
        // admin unmute. Re-sync it to whatever the user's own mic state
        // should be (usually still off, same as real Discord: lifting a
        // server mute doesn't turn your mic back on by itself).
        localParticipant.setMicrophoneEnabled(micEnabled).catch(() => {});
      }
      prevForceMutedRef.current = nowForceMuted;

      const nowForceDeafened = attrs.forceDeafened === "true";
      setForceDeafened(nowForceDeafened);
      if (nowForceDeafened) setDeafened(true);

      const movedToChannelId = attrs.movedToChannelId;
      const movedToChannelName = attrs.movedToChannelName;
      if (movedToChannelId && activeCall) {
        // The bando-scoped href always ends in the channel id — swap it for
        // the destination channel's id instead of replacing the whole path,
        // so this keeps working regardless of the /bandos/{bandoId}/ prefix.
        const nextHref = activeCall.href.replace(
          /[^/]+$/,
          movedToChannelId,
        );
        joinCall(
          movedToChannelId,
          movedToChannelName ?? "canal de voz",
          nextHref,
        );
      }
    }

    // Also check on attach, in case moderation landed moments before this
    // listener was wired up (e.g. right after joining).
    handleAttributesChanged();

    localParticipant.on(ParticipantEvent.AttributesChanged, handleAttributesChanged);
    return () => {
      localParticipant.off(
        ParticipantEvent.AttributesChanged,
        handleAttributesChanged,
      );
    };
  }, [
    localParticipant,
    activeCall,
    setForceMuted,
    setForceDeafened,
    setMicEnabled,
    setDeafened,
    joinCall,
    micEnabled,
  ]);

  useEffect(() => {
    localParticipant
      .setAttributes({ deafened: deafened ? "true" : "false" })
      .catch(() => {});
  }, [localParticipant, deafened]);

  return null;
}

/** Stashes the connected Room instance in a ref so setDevicePreference (which
 * lives outside the LiveKitRoom subtree) can hot-swap devices mid-call, and
 * applies the saved speaker preference once on connect -- there's no
 * join-time prop for audio output like there is for audio/video input. */
function CallRoomRef({ roomRef }: { roomRef: React.MutableRefObject<Room | null> }) {
  const room = useRoomContext();

  useEffect(() => {
    roomRef.current = room;
    const speakerId = loadDevicePreferences().audiooutput;
    if (speakerId) room.switchActiveDevice("audiooutput", speakerId).catch(() => {});
    return () => {
      roomRef.current = null;
    };
  }, [room, roomRef]);

  return null;
}

// Transmissão mais lisa, tipo Discord: pede pro navegador segurar um pouco
// mais de buffer (~200 ms) no vídeo e no áudio da tela de quem assiste.
// Absorve a oscilação da rede (jitter) em vez de mostrar engasgo; voz da
// call não entra, pra conversa continuar sem atraso. Navegador sem
// jitterBufferTarget (Chrome < 124) simplesmente ignora.
const SCREEN_JITTER_MS = 200;

function SmoothScreenShare() {
  const room = useRoomContext();
  useEffect(() => {
    setVolumeRoom(room);
    return () => setVolumeRoom(null);
  }, [room]);
  useEffect(() => {
    function apply(track: RemoteTrack, pub: RemoteTrackPublication) {
      if (pub.source !== Track.Source.ScreenShare && pub.source !== Track.Source.ScreenShareAudio) return;
      const receiver = track.receiver as (RTCRtpReceiver & { jitterBufferTarget?: number | null }) | undefined;
      if (receiver && "jitterBufferTarget" in receiver) {
        try {
          receiver.jitterBufferTarget = SCREEN_JITTER_MS;
        } catch {
          // valor fora do aceito pelo navegador: fica o padrão
        }
      }
    }
    room.remoteParticipants.forEach((p) =>
      p.trackPublications.forEach((pub) => {
        if (pub.track) apply(pub.track, pub);
      }),
    );
    const onSubscribed = (track: RemoteTrack, pub: RemoteTrackPublication) => apply(track, pub);
    room.on(RoomEvent.TrackSubscribed, onSubscribed);
    return () => {
      room.off(RoomEvent.TrackSubscribed, onSubscribed);
    };
  }, [room]);
  return null;
}

// Som de entrar/sair: você entrando/saindo e outras pessoas na sua call.
function JoinLeaveSounds() {
  const room = useRoomContext();
  useEffect(() => {
    let joined = room.state === ConnectionState.Connected;
    const onConnected = () => {
      if (!joined) playSound("join");
      joined = true;
    };
    const onJoin = () => playSound("join");
    const onLeave = () => playSound("leave");
    room.on(RoomEvent.Connected, onConnected);
    room.on(RoomEvent.ParticipantConnected, onJoin);
    room.on(RoomEvent.ParticipantDisconnected, onLeave);
    return () => {
      room.off(RoomEvent.Connected, onConnected);
      room.off(RoomEvent.ParticipantConnected, onJoin);
      room.off(RoomEvent.ParticipantDisconnected, onLeave);
      if (joined) playSound("leave");
    };
  }, [room]);
  return null;
}

// Assina a tela (e o som da tela) de cada pessoa só se você clicou em
// Assistir nela (lib/watching.ts). O LiveKit assina tudo por padrão ao
// entrar; aqui desassina na hora o que você não está assistindo.
function ScreenWatchManager() {
  const room = useRoomContext();
  useEffect(() => {
    function sync() {
      room.remoteParticipants.forEach((p) => {
        // Cinema: todo mundo da call assiste (e ouve) sem precisar clicar.
        const cinema = [...p.trackPublications.values()].some(
          (pub) => pub.source === Track.Source.ScreenShare && pub.trackName === "cinema",
        );
        p.trackPublications.forEach((pub) => {
          if (pub.source !== Track.Source.ScreenShare && pub.source !== Track.Source.ScreenShareAudio) return;
          const key =
            pub.source === Track.Source.ScreenShare ? screenWatchKey(p.identity, pub.trackName) : p.identity;
          const isCinemaPub =
            cinema && (pub.source === Track.Source.ScreenShareAudio || pub.trackName === "cinema");
          const want = isCinemaPub || isWatching(key);
          if (pub.isDesired !== want) pub.setSubscribed(want);
        });
      });
    }
    sync();
    const off = onWatchingChange(sync);
    room.on(RoomEvent.TrackPublished, sync);
    room.on(RoomEvent.TrackSubscribed, sync);
    room.on(RoomEvent.ParticipantConnected, sync);
    return () => {
      off();
      room.off(RoomEvent.TrackPublished, sync);
      room.off(RoomEvent.TrackSubscribed, sync);
      room.off(RoomEvent.ParticipantConnected, sync);
    };
  }, [room]);
  return null;
}

// Manda o seu ping pros outros (atributo "ping" da presença no lobby), pras
// barrinhas de conexão na lista do canal e no seu nome dentro da call. Só
// atualiza quando muda de verdade (±25 ms ou troca de cor), pra não ficar
// mandando mensagem à toa.
function pingTier(ms: number) {
  return ms > 300 ? 2 : ms > 100 ? 1 : 0;
}

function PingPresence() {
  const ms = usePingMs();
  const { setPresence } = useLobby();
  const lastRef = useRef<number | null>(null);

  useEffect(() => {
    if (ms === null) return;
    const last = lastRef.current;
    if (last === null || Math.abs(ms - last) >= 25 || pingTier(ms) !== pingTier(last)) {
      lastRef.current = ms;
      setPresence({ ping: String(ms) });
    }
  }, [ms, setPresence]);

  useEffect(() => () => setPresence({ ping: "" }), [setPresence]);

  return null;
}
