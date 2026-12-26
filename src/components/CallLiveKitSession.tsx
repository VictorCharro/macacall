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
import {
  ConnectionState,
  type DisconnectReason,
  type LocalAudioTrack,
  ParticipantEvent,
  RoomEvent,
  Track,
  type RemoteTrack,
  type RemoteTrackPublication,
  type Room,
  type RoomOptions,
} from "livekit-client";
import "@livekit/components-styles";
import { X } from "lucide-react";
import { playSound } from "@/lib/sounds";
import { useLobbyActions } from "@/components/LobbyProvider";
import { OverlaySync } from "@/components/OverlaySync";
import { CinemaProvider } from "@/components/CinemaProvider";
import { PipHost } from "@/components/PipHost";
import { SpeakingTracker } from "@/components/SpeakingTracker";
import { usePingMs } from "@/components/PingIndicator";
import { isWatching, onWatchingChange, screenWatchKey } from "@/lib/watching";
import {
  getNoiseFilterKind,
  onNoiseFilterChange,
  setNoiseFilterKind,
  setNoiseFilterStatus,
  type NoiseFilterKind,
} from "@/lib/noiseFilter";
import { MicNoiseProcessor, noiseFilterSupported, processorName, type NoiseEngine } from "@/lib/micNoiseProcessor";
import { isMicTestRunning } from "@/lib/micTest";
import { applySavedVolumes, setDeafenedVolumes, setVolumeRoom, watchCinemaVolumes } from "@/lib/volumes";
import { loadDevicePreferences, type DevicePreferences } from "@/lib/devicePreferences";
import { followAudioDevices } from "@/lib/followDevices";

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
      {/* Filtro de ruído do mic (DeepFilterNet / RNNoise / nenhum), roda no
          próprio PC, funciona com qualquer servidor LiveKit. */}
      <NoiseFilter />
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
      <CinemaProvider>
        {/* Janelinha por cima de tudo (fora do palco: trocar de canal não fecha). */}
        <PipHost />
        {children}
      </CinemaProvider>
    </LiveKitRoom>
  );
}

/**
 * Põe o filtro de ruído escolhido em Configurações > Voz e vídeo na faixa do
 * mic (`setProcessor`) assim que ela é publicada, e troca na hora quando a
 * escolha muda. O mic sai cru enquanto o filtro carrega, então entrar na
 * call nunca espera por ele. Se o DeepFilterNet não der conta (o próprio
 * worklet mede: >70% do tempo real em 2 janelas seguidas de 2 s) ou não
 * carregar, cai pro RNNoise; se o RNNoise falhar, fica sem filtro. Avisa
 * nos dois casos.
 */
function NoiseFilter() {
  const room = useRoomContext();
  const { microphoneTrack } = useLocalParticipant();
  const track = microphoneTrack?.track as LocalAudioTrack | undefined;
  const [wanted, setWanted] = useState<NoiseFilterKind>(() => getNoiseFilterKind());
  const [notice, setNotice] = useState<string | null>(null);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const latest = useRef(0);

  useEffect(() => onNoiseFilterChange(setWanted), []);

  useEffect(() => {
    if (!track) return;
    const id = ++latest.current;
    const stale = () => id !== latest.current;

    const applyEngine = async (engine: NoiseEngine) => {
      if (track.getProcessor()?.name === processorName(engine)) {
        setNoiseFilterStatus({ state: "on", kind: engine });
        return;
      }
      setNoiseFilterStatus({ state: "loading", kind: engine });
      const proc = new MicNoiseProcessor(engine, () => {
        // Áudio picotando: o PC não acompanha o DeepFilterNet. Durante o
        // teste de microfone há dois filtros ligados: não conta.
        if (isMicTestRunning()) return;
        setNoiseFilterKind("rnnoise");
        setNotice(
          "Seu PC não deu conta do DeepFilterNet (o áudio podia picotar). Troquei pro RNNoise, que é mais leve. Dá pra voltar em Configurações > Voz e vídeo.",
        );
      });
      await track.setProcessor(proc);
      if (stale()) return;
      setNoiseFilterStatus({ state: "on", kind: engine });
    };

    const turnOff = async () => {
      if (track.getProcessor()) await track.stopProcessor();
      setNoiseFilterStatus({ state: "off" });
    };

    chain.current = chain.current.then(async () => {
      if (stale()) return;
      try {
        if (wanted === "off" || !noiseFilterSupported()) return await turnOff();
        try {
          await applyEngine(wanted);
        } catch (err) {
          console.warn("[noise-filter]", wanted, err);
          if (stale()) return;
          if (wanted === "deepfilternet") {
            try {
              await applyEngine("rnnoise");
              setNotice("O DeepFilterNet não carregou neste aparelho. Usando o RNNoise nesta call.");
              return;
            } catch (err2) {
              console.warn("[noise-filter] rnnoise", err2);
            }
          }
          await turnOff().catch(() => {});
          setNotice("O filtro de ruído não carregou. Seu mic está sem filtro nesta call.");
        }
      } catch (err) {
        console.warn("[noise-filter]", err);
      } finally {
        if (!stale()) kickRemoteAudio();
      }
    });

    // Bug relatado em 15/12: trocar pro DeepFilterNet no meio da call
    // deixava a pessoa sem ouvir ninguém até dar Ctrl+R. O DeepFilterNet
    // monta o modelo de uma vez no thread de áudio (segundos de CPU) e isso
    // podia derrubar a saída da call. Depois de cada troca, religa o som dos
    // outros do jeito que o botão "ativar o som" faz (`room.startAudio`:
    // retoma o AudioContext da call e reconecta cada voz nele) -- agora e de
    // novo 2 s depois, caso o thread ainda esteja pesado.
    function kickRemoteAudio() {
      const kick = () => {
        if (room.state !== ConnectionState.Connected) return;
        room.startAudio().catch(() => {});
      };
      kick();
      window.setTimeout(kick, 2000);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [track, wanted]);

  useEffect(() => () => setNoiseFilterStatus({ state: "idle" }), []);

  if (!notice) return null;
  return (
    <div className="fixed bottom-24 left-1/2 z-50 flex w-[min(92vw,32rem)] -translate-x-1/2 items-start gap-2 rounded-xl bg-danger/90 py-2 pl-4 pr-1.5 text-xs font-bold text-white shadow-xl">
      <span className="min-w-0 flex-1 pt-0.5">{notice}</span>
      <button
        type="button"
        onClick={() => setNotice(null)}
        title="Fechar aviso"
        aria-label="Fechar aviso"
        className="shrink-0 rounded-full p-1 hover:bg-white/20"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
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
 * join-time prop for audio output like there is for audio/video input.
 * Também liga o "seguir o fone novo" (lib/followDevices.ts): trocar de fone
 * ou ligar o fone no meio da call muda saída e mic sozinho, sem Ctrl+R. */
function CallRoomRef({ roomRef }: { roomRef: React.MutableRefObject<Room | null> }) {
  const room = useRoomContext();

  useEffect(() => {
    roomRef.current = room;
    let cancelled = false;
    const speakerId = loadDevicePreferences().audiooutput;
    if (speakerId) {
      // Só se o aparelho escolhido existir agora: um id que sumiu deixava a
      // saída apontando pro nada. Se ele aparecer depois, o followAudioDevices
      // troca pra ele.
      navigator.mediaDevices
        ?.enumerateDevices()
        .then((devices) => {
          if (cancelled) return;
          if (devices.some((d) => d.kind === "audiooutput" && d.deviceId === speakerId)) {
            room.switchActiveDevice("audiooutput", speakerId).catch(() => {});
          }
        })
        .catch(() => {});
    }
    // Depois de trocar de aparelho, religa o som dos outros (mesmo do botão
    // "ativar o som"), agora e 2 s depois.
    const kick = () => {
      if (room.state === ConnectionState.Connected) room.startAudio().catch(() => {});
    };
    const stopFollowing = followAudioDevices(room, () => {
      kick();
      window.setTimeout(kick, 2000);
    });
    return () => {
      cancelled = true;
      stopFollowing();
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
    const stopCinemaVolumes = watchCinemaVolumes(room);
    return () => {
      stopCinemaVolumes();
      setVolumeRoom(null);
    };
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
  const { setPresence } = useLobbyActions();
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
