"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import {
  useLocalParticipant,
  useParticipants,
  useTracks,
  useTrackToggle,
  useTrackMutedIndicator,
  useIsSpeaking,
  VideoTrack,
} from "@livekit/components-react";
import {
  LocalVideoTrack,
  RemoteVideoTrack,
  Track,
  type Participant,
  type RemoteParticipant,
} from "livekit-client";
import type { TrackReference } from "@livekit/components-core";
import {
  Mic,
  MicOff,
  Video,
  VideoOff,
  Monitor,
  MonitorOff,
  PhoneOff,
  Maximize2,
  Minimize2,
  Radio,
  Grid,
  Volume2,
  Headphones,
  HeadphoneOff,
  Settings2,
  Activity,
  Link2,
  Check,
} from "lucide-react";
import { GoLivePanel } from "@/components/GoLivePanel";
import { applyScreenShareLive, startScreenShare, type ShareSettings } from "@/lib/screenShare";
import { useCall } from "@/components/CallProvider";
import { ChatChannel } from "@/components/ChatChannel";
import { ContextMenuPortal } from "@/components/ContextMenuPortal";
import { UserProfileModal } from "@/components/UserProfileModal";
import { getUserProfile } from "@/app/actions/profiles";
import { avatarUrl } from "@/lib/avatar";
import type { RawReaction } from "@/lib/reactions";
import type { RawAttachment } from "@/lib/attachments";
import type { ThreadSummary } from "@/lib/threads";

type TextChannelData = {
  id: string;
  name: string;
  topic: string | null;
  initialMessages: {
    id: string;
    content: string;
    created_at: string;
    user_id: string;
    reply_to_id: string | null;
    pinned: boolean;
  }[];
  initialReactions: RawReaction[];
  initialAttachments: RawAttachment[];
  initialThreads: ThreadSummary[];
  members: Record<
    string,
    { username: string; avatarSeed: string; avatarUrl: string | null }
  >;
  canManageMessages: boolean;
};

export function VoiceChannelView({
  bandoId,
  channelId,
  channelName,
  currentUserId,
  textChannel,
  roomInvitePath = null,
}: {
  bandoId: string;
  channelId: string;
  channelName: string;
  currentUserId: string;
  textChannel: TextChannelData | null;
  /** /join/CODE?canal=ID -- link that drops a friend straight in this room,
   * asking only for a name if they don't have an account. */
  roomInvitePath?: string | null;
}) {
  const { activeCall, connected, error, joinCall } = useCall();
  const href = `/bandos/${bandoId}/${channelId}`;

  const isThisChannel = activeCall?.roomId === channelId;
  const [stageCollapsed, setStageCollapsed] = useState(false);

  return (
    <div className="macacall-call flex min-h-0 flex-1 flex-col overflow-hidden">
      {isThisChannel && error && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border-soft bg-card-3/60 px-6 py-3">
          <p className="text-sm text-danger">{error}</p>
          <button
            onClick={() => joinCall(channelId, channelName, href)}
            className="rounded-full border border-border px-4 py-1.5 text-sm font-semibold text-accent"
          >
            Tentar de novo
          </button>
        </div>
      )}

      {isThisChannel && !connected && !error && (
        <div className="flex shrink-0 items-center gap-3 border-b border-border-soft bg-card-3/60 px-6 py-3">
          <span className="animate-bounce text-xl">🐒</span>
          <p className="text-sm text-muted">
            Balançando de galho em galho até a call...
          </p>
        </div>
      )}

      {/* Clicking a voice channel connects straight away, so this only shows
          on a refresh or a direct link -- same as Discord, which also drops
          you from voice on reload rather than silently reopening your mic. */}
      {!isThisChannel && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border-soft bg-card-3/60 px-4 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <Volume2 className="h-4 w-4 shrink-0 text-muted" />
            <p className="truncate text-sm text-muted">{channelName}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {roomInvitePath && <CopyRoomLinkButton path={roomInvitePath} />}
          <button
            onClick={() => joinCall(channelId, channelName, href)}
            className="shrink-0 rounded bg-secondary px-3 py-1 text-xs font-semibold text-secondary-foreground transition hover:brightness-95"
          >
            Entrar na call
          </button>
          </div>
        </div>
      )}

      {isThisChannel && connected && (
        <CallInterface
          channelName={channelName}
          compact
          roomInvitePath={roomInvitePath}
          stageCollapsed={stageCollapsed}
          onToggleStageCollapsed={() => setStageCollapsed((v) => !v)}
        />
      )}

      {textChannel ? (
        <ChatChannel
          key={textChannel.id}
          channelId={textChannel.id}
          channelName={textChannel.name}
          channelTopic={textChannel.topic}
          initialMessages={textChannel.initialMessages}
          initialReactions={textChannel.initialReactions}
          initialAttachments={textChannel.initialAttachments}
          initialThreads={textChannel.initialThreads}
          members={textChannel.members}
          canManageMessages={textChannel.canManageMessages}
          currentUserId={currentUserId}
        />
      ) : (
        <div className="flex flex-1 items-center justify-center text-sm text-muted">
          Crie um canal de texto pra conversar por aqui também 🍌
        </div>
      )}
    </div>
  );
}

type StageItem = {
  key: string;
  trackRef?: TrackReference;
  participant: Participant;
};

export function CallInterface({
  channelName,
  roomInvitePath = null,
  compact = false,
  chatHidden = false,
  onToggleChatHidden,
  stageCollapsed = false,
  onToggleStageCollapsed,
}: {
  channelName: string;
  /** Channel-only: shows a "copy room link" button in the header. */
  roomInvitePath?: string | null;
  /** Used when a persistent text chat already exists alongside the call
   * (DMs): docks a shorter, self-scrolling call strip. */
  compact?: boolean;
  /** DM-only: whether the caller has hidden the message thread to give the
   * call more room -- when true this component expands to fill the space. */
  chatHidden?: boolean;
  /** DM-only: show a control-bar button to hide/show the message thread. */
  onToggleChatHidden?: () => void;
  /** Channel-only: the inverse of chatHidden -- collapses the video stage
   * itself down to a slim strip so the *text channel* below gets the room,
   * instead of hiding text to give the call more room. */
  stageCollapsed?: boolean;
  onToggleStageCollapsed?: () => void;
}) {
  const {
    leaveCall,
    micEnabled,
    deafened,
    forceMuted,
    forceDeafened,
    toggleMic,
    toggleDeafen,
  } = useCall();
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [forceGrid, setForceGrid] = useState(false);
  const participants = useParticipants();
  const videoTracks = useTracks([Track.Source.Camera, Track.Source.ScreenShare]);

  const videoParticipantKeys = new Set(
    videoTracks.map((t) => `${t.participant.identity}:${t.source}`),
  );
  const voiceOnlyParticipants = participants.filter(
    (p) => !videoParticipantKeys.has(`${p.identity}:${Track.Source.Camera}`),
  );

  const stageItems: StageItem[] = [
    ...videoTracks.map((t) => ({
      key: `${t.participant.identity}:${t.source}`,
      trackRef: t,
      participant: t.participant,
    })),
    ...voiceOnlyParticipants.map((p) => ({
      key: `${p.identity}:avatar`,
      participant: p,
    })),
  ];

  // Clicking any tile pins it, overriding the default; an active screen share
  // is only the *default* spotlight, so people can still click away to look at
  // someone else while it's running. The grid button forces the even grid.
  const screenShareItem = stageItems.find(
    (i) => i.trackRef?.source === Track.Source.ScreenShare,
  );
  const spotlightKey = forceGrid
    ? null
    : focusedKey && stageItems.some((i) => i.key === focusedKey)
      ? focusedKey
      : (screenShareItem?.key ?? null);
  const spotlightItem = stageItems.find((i) => i.key === spotlightKey) ?? null;
  const otherItems = stageItems.filter((i) => i.key !== spotlightKey);

  const cam = useTrackToggle({ source: Track.Source.Camera });
  // Screen share: "Go Live" panel instead of a plain toggle -- whoever
  // shares picks resolution/fps/content profile/system audio, and can change
  // the quality mid-share (lib/screenShare.ts has the why of each setting).
  const { localParticipant, isScreenShareEnabled } = useLocalParticipant();
  const [goLiveOpen, setGoLiveOpen] = useState(false);
  const goLiveAnchorRef = useRef<HTMLDivElement>(null);
  const [shareBusy, setShareBusy] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);

  async function runShareAction(action: () => Promise<void>) {
    setShareBusy(true);
    setShareError(null);
    try {
      await action();
      setGoLiveOpen(false);
    } catch (e) {
      // NotAllowedError/AbortError = closed the browser's picker without
      // choosing anything. Not an error worth showing.
      const name = e instanceof Error ? e.name : "";
      if (name !== "NotAllowedError" && name !== "AbortError") {
        setShareError(
          name === "NotSupportedError" || name === "DeviceUnsupportedError"
            ? "Esse navegador não deixa compartilhar a tela (no celular quase nenhum deixa)."
            : "Não deu pra começar a transmissão. Tenta de novo.",
        );
      }
    } finally {
      setShareBusy(false);
    }
  }

  function handleStartShare(settings: ShareSettings) {
    void runShareAction(() => startScreenShare(localParticipant, settings));
  }

  function handleApplyShare(settings: ShareSettings) {
    void runShareAction(() => applyScreenShareLive(localParticipant, settings));
  }

  function handleScreenButton() {
    if (isScreenShareEnabled) {
      setGoLiveOpen(false);
      localParticipant.setScreenShareEnabled(false).catch(() => {});
    } else {
      setShareError(null);
      setGoLiveOpen((v) => !v);
    }
  }

  // Mirrors the clone: one tile gets a roomy single column, two split the row,
  // three or four form a 2x2, anything more packs into thirds.
  const gridCols =
    stageItems.length <= 1
      ? "grid-cols-1 mx-auto max-w-2xl"
      : stageItems.length <= 2
        ? "grid-cols-1 md:grid-cols-2"
        : stageItems.length <= 4
          ? "grid-cols-2"
          : "grid-cols-3";

  const stageContent = spotlightItem ? (
    <div className="flex h-full flex-col gap-3">
      <Tile
        trackRef={spotlightItem.trackRef}
        participant={spotlightItem.trackRef ? undefined : spotlightItem.participant}
        size="focus"
        allowFullscreen
      />
      {otherItems.length > 0 && (
        <div className="flex shrink-0 gap-3 overflow-x-auto py-1">
          {otherItems.map((i) => (
            <Tile
              key={i.key}
              trackRef={i.trackRef}
              participant={i.trackRef ? undefined : i.participant}
              size="thumb"
              onFocus={() => setFocusedKey(i.key)}
            />
          ))}
        </div>
      )}
    </div>
  ) : (
    <div className={`grid gap-4 ${gridCols}`}>
      {stageItems.map((i) => (
        <Tile
          key={i.key}
          trackRef={i.trackRef}
          participant={i.trackRef ? undefined : i.participant}
          size="grid"
          onFocus={() => {
            setForceGrid(false);
            setFocusedKey(i.key);
          }}
        />
      ))}
    </div>
  );

  return (
    <div
      className={`flex flex-col border-b border-border-soft bg-stage ${
        compact && !chatHidden ? "" : "min-h-0 flex-1"
      }`}
    >
      <header className="z-20 flex h-12 shrink-0 items-center justify-between border-b border-border-soft bg-card-3/90 px-4 backdrop-blur">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex shrink-0 items-center gap-1.5 rounded-full border border-secondary/30 bg-secondary/10 px-2.5 py-1 text-xs font-bold text-secondary">
            <Radio className="h-3.5 w-3.5 animate-pulse" />
            <span>AO VIVO</span>
          </div>
          <div className="flex min-w-0 items-center gap-2 text-sm font-bold text-accent">
            <span className="truncate">🌴 {channelName}</span>
            <span className="shrink-0 text-xs font-normal text-muted">
              ({participants.length}{" "}
              {participants.length === 1 ? "macaco conectado" : "macacos conectados"})
            </span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {roomInvitePath && <CopyRoomLinkButton path={roomInvitePath} />}
          {onToggleStageCollapsed && (
            <button
              type="button"
              onClick={onToggleStageCollapsed}
              title={stageCollapsed ? "Mostrar vídeo" : "Minimizar vídeo"}
              aria-label={stageCollapsed ? "Mostrar vídeo" : "Minimizar vídeo"}
              className="rounded-lg bg-card-2 p-1.5 text-muted transition hover:text-accent"
            >
              {stageCollapsed ? (
                <Maximize2 className="h-4 w-4" />
              ) : (
                <Minimize2 className="h-4 w-4" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setForceGrid((v) => !v);
              setFocusedKey(null);
            }}
            title={forceGrid ? "Voltar ao palco" : "Ver em grade"}
            aria-label={forceGrid ? "Voltar ao palco" : "Ver em grade"}
            className={`rounded-lg p-1.5 transition ${
              forceGrid
                ? "bg-secondary/20 text-secondary"
                : "bg-card-2 text-muted hover:text-accent"
            }`}
          >
            <Grid className="h-4 w-4" />
          </button>
        </div>
      </header>

      {!stageCollapsed && (
        <div
          className={`scroll-hover min-h-0 overflow-y-auto overscroll-y-contain p-4 ${
            compact && !chatHidden ? "max-h-[45vh]" : "flex-1"
          }`}
        >
          {stageContent}
        </div>
      )}

      <div className="flex h-20 shrink-0 items-center justify-center gap-3 border-t border-border-soft bg-card-3 px-6">
        <CallButton
          onClick={toggleMic}
          disabled={forceMuted}
          title={
            forceMuted
              ? "Mutado por um moderador"
              : micEnabled
                ? "Silenciar"
                : "Ativar microfone"
          }
          tone={micEnabled ? "neutral" : forceMuted ? "danger" : "muted"}
        >
          {micEnabled ? <Mic className="h-5 w-5" /> : <MicOff className="h-5 w-5" />}
        </CallButton>

        <CallButton
          onClick={toggleDeafen}
          disabled={forceDeafened}
          title={
            forceDeafened
              ? "Ensurdecido por um moderador"
              : deafened
                ? "Voltar a ouvir"
                : "Parar de ouvir (surdo)"
          }
          tone={deafened ? "muted" : "neutral"}
        >
          {deafened ? (
            <HeadphoneOff className="h-5 w-5" />
          ) : (
            <Headphones className="h-5 w-5" />
          )}
        </CallButton>

        <CallButton
          onClick={() => cam.toggle()}
          title={cam.enabled ? "Desligar câmera" : "Ligar câmera"}
          tone={cam.enabled ? "secondary" : "neutral"}
        >
          {cam.enabled ? <Video className="h-5 w-5" /> : <VideoOff className="h-5 w-5" />}
        </CallButton>

        <div ref={goLiveAnchorRef} className="relative">
          <CallButton
            onClick={handleScreenButton}
            title={isScreenShareEnabled ? "Parar transmissão" : "Transmitir tela"}
            tone={isScreenShareEnabled ? "primary" : "neutral"}
          >
            {isScreenShareEnabled ? (
              <MonitorOff className="h-5 w-5" />
            ) : (
              <Monitor className="h-5 w-5" />
            )}
          </CallButton>
          {isScreenShareEnabled && (
            <button
              type="button"
              onClick={() => {
                setShareError(null);
                setGoLiveOpen((v) => !v);
              }}
              title="Qualidade da transmissão"
              aria-label="Qualidade da transmissão"
              className="absolute -right-1 -top-1 flex h-6 w-6 items-center justify-center rounded-full border border-border bg-card text-accent shadow transition hover:brightness-125"
            >
              <Settings2 className="h-3.5 w-3.5" />
            </button>
          )}
          {goLiveOpen && (
            <GoLivePanel
              sharing={isScreenShareEnabled}
              busy={shareBusy}
              error={shareError}
              onStart={handleStartShare}
              onApply={handleApplyShare}
              onClose={() => setGoLiveOpen(false)}
              anchorRef={goLiveAnchorRef}
            />
          )}
        </div>

        {onToggleChatHidden && (
          <CallButton
            onClick={onToggleChatHidden}
            title={chatHidden ? "Mostrar chat" : "Minimizar chat"}
            tone={chatHidden ? "neutral" : "secondary"}
          >
            {chatHidden ? (
              <Maximize2 className="h-5 w-5" />
            ) : (
              <Minimize2 className="h-5 w-5" />
            )}
          </CallButton>
        )}

        <button
          onClick={leaveCall}
          title="Sair da call"
          aria-label="Sair da call"
          className="ml-3 flex h-12 w-14 items-center justify-center rounded-full bg-danger text-white shadow-lg shadow-danger/30 transition active:scale-95 hover:brightness-90"
        >
          <PhoneOff className="h-5 w-5" />
        </button>
      </div>
    </div>
  );
}

function CopyRoomLinkButton({ path }: { path: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(`${window.location.origin}${path}`);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          // Clipboard blocked (insecure context / permission) -- nothing to do.
        }
      }}
      title="Copiar link da sala: quem abrir só digita o nome e entra"
      aria-label="Copiar link da sala"
      className={`flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-semibold transition ${
        copied ? "bg-secondary/20 text-secondary" : "bg-card-2 text-muted hover:text-accent"
      }`}
    >
      {copied ? <Check className="h-4 w-4" /> : <Link2 className="h-4 w-4" />}
      <span className="hidden sm:inline">{copied ? "Copiado!" : "Link da sala"}</span>
    </button>
  );
}

function CallButton({
  onClick,
  title,
  tone,
  disabled,
  children,
}: {
  onClick: () => void;
  title: string;
  tone: "neutral" | "secondary" | "primary" | "danger" | "muted";
  disabled?: boolean;
  children: React.ReactNode;
}) {
  const toneClasses = {
    neutral: "bg-card-2 text-foreground hover:brightness-125",
    secondary: "bg-secondary text-secondary-foreground hover:brightness-110",
    primary:
      "bg-primary text-primary-foreground shadow-primary/30 ring-2 ring-primary/40 hover:brightness-105",
    danger: "bg-danger text-white hover:brightness-90",
    muted: "bg-card-3 text-muted hover:brightness-125",
  } as const;

  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      className={`flex h-12 w-12 items-center justify-center rounded-full font-bold shadow-lg transition active:scale-95 disabled:cursor-not-allowed disabled:active:scale-100 ${toneClasses[tone]}`}
    >
      {children}
    </button>
  );
}

const TILE_SIZE = {
  /** Large spotlight tile: fills the row, capped so it never eats the page. */
  focus: "w-full flex-1 min-h-0",
  /** Small tile in the strip alongside a spotlight. */
  thumb: "w-36 shrink-0 aspect-video",
  /** Even grid: sized by the CSS grid itself. */
  grid: "w-full aspect-video",
} as const;

/**
 * One participant tile: their video if they have a camera/screen-share track,
 * otherwise a centred avatar. Both get the same corner name badge, so the name
 * is never rendered twice.
 */
function Tile({
  trackRef,
  participant: standaloneParticipant,
  size,
  onFocus,
  allowFullscreen,
}: {
  trackRef?: TrackReference;
  participant?: Participant;
  size: keyof typeof TILE_SIZE;
  /** Present when clicking this tile should send it to the spotlight. */
  onFocus?: () => void;
  allowFullscreen?: boolean;
}) {
  const participant = trackRef?.participant ?? standaloneParticipant!;
  const isScreenShare = trackRef?.source === Track.Source.ScreenShare;
  const containerRef = useRef<HTMLDivElement>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [volumeMenuPos, setVolumeMenuPos] = useState<{ x: number; y: number } | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [avatar, setAvatar] = useState<{ seed: string; url: string | null } | null>(null);
  const { isMuted } = useTrackMutedIndicator({
    participant,
    source: Track.Source.Microphone,
  });
  const isSpeaking = useIsSpeaking(participant);

  // Only remote participants expose setVolume -- adjusting your own volume
  // makes no sense, so the tile just skips the right-click menu for it.
  // Mic and screen-share audio are separately adjustable per participant.
  const remoteParticipant = !participant.isLocal ? (participant as RemoteParticipant) : null;
  const volumeSource = isScreenShare ? Track.Source.ScreenShareAudio : Track.Source.Microphone;
  const [volume, setVolumeState] = useState(
    () => remoteParticipant?.getVolume(volumeSource) ?? 1,
  );

  useEffect(() => {
    let cancelled = false;
    getUserProfile(participant.identity).then((p) => {
      if (!cancelled && p) setAvatar({ seed: p.avatarSeed, url: p.avatarUrl });
    });
    return () => {
      cancelled = true;
    };
  }, [participant.identity]);

  useEffect(() => {
    if (!allowFullscreen) return;
    function onChange() {
      setIsFullscreen(document.fullscreenElement === containerRef.current);
    }
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, [allowFullscreen]);

  function toggleFullscreen(e: React.MouseEvent) {
    e.stopPropagation();
    if (document.fullscreenElement) {
      document.exitFullscreen();
    } else {
      containerRef.current?.requestFullscreen();
    }
  }

  function handleContextMenu(e: React.MouseEvent) {
    if (!remoteParticipant) return;
    e.preventDefault();
    e.stopPropagation();
    setVolumeMenuPos({ x: e.clientX, y: e.clientY });
  }

  const name = participant.name || participant.identity;

  return (
    <div
      ref={containerRef}
      onClick={onFocus}
      onContextMenu={handleContextMenu}
      className={`group relative overflow-hidden rounded-2xl border-2 bg-card-2 shadow-xl transition ${TILE_SIZE[size]} ${
        isSpeaking
          ? "border-secondary shadow-secondary/20 ring-4 ring-secondary/25"
          : isScreenShare
            ? "border-primary/40"
            : "border-border"
      } ${onFocus ? "cursor-pointer hover:border-secondary/60" : ""} ${
        isFullscreen ? "!aspect-auto !h-screen !w-screen !max-h-none" : ""
      }`}
    >
      {trackRef ? (
        <VideoTrack
          trackRef={trackRef}
          className={`h-full w-full ${
            size === "focus" || isScreenShare ? "bg-black object-contain" : "object-cover"
          }`}
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center bg-card-2 p-4">
          <div className="relative">
            <Image
              src={avatarUrl(avatar?.seed ?? participant.identity, avatar?.url)}
              alt=""
              width={size === "thumb" ? 48 : 96}
              height={size === "thumb" ? 48 : 96}
              unoptimized={!avatar?.url}
              className={`rounded-full border-4 bg-background object-cover transition-transform duration-200 ${
                size === "thumb" ? "h-12 w-12" : "h-24 w-24"
              } ${
                isSpeaking
                  ? "scale-105 border-secondary shadow-xl shadow-secondary/40"
                  : "border-border"
              }`}
            />
            {isSpeaking && (
              <span className="pointer-events-none absolute inset-0 animate-ping rounded-full border-2 border-secondary opacity-60" />
            )}
          </div>
        </div>
      )}

      <span className="absolute bottom-3 left-3 z-20 flex max-w-[calc(100%-1.5rem)] items-center gap-2 rounded-lg border border-white/10 bg-black/60 px-2.5 py-1 text-xs font-semibold text-white backdrop-blur">
        {isScreenShare && <Monitor className="h-3.5 w-3.5 shrink-0 text-primary" />}
        <span
          role="button"
          tabIndex={0}
          onClick={(e) => {
            e.stopPropagation();
            setProfileOpen(true);
          }}
          className="truncate hover:underline"
        >
          {isScreenShare ? `Tela de ${name}` : name}
        </span>
        {!isScreenShare &&
          (isMuted ? (
            <>
              <MicOff
                className={`h-3.5 w-3.5 shrink-0 ${
                  participant.attributes?.forceMuted === "true"
                    ? "text-danger"
                    : "text-muted"
                }`}
              />
              {participant.attributes?.deafened === "true" && (
                <HeadphoneOff
                  className={`h-3.5 w-3.5 shrink-0 ${
                    participant.attributes?.forceMuted === "true"
                      ? "text-danger"
                      : "text-muted"
                  }`}
                />
              )}
            </>
          ) : (
            <Mic className="h-3.5 w-3.5 shrink-0 text-secondary" />
          ))}
      </span>

      {isScreenShare && trackRef && size !== "thumb" && (
        <>
          <button
            onClick={(e) => {
              e.stopPropagation();
              setStatsOpen((v) => !v);
            }}
            title={statsOpen ? "Esconder detalhes da transmissão" : "Detalhes da transmissão"}
            aria-label="Detalhes da transmissão"
            className={`absolute top-3 z-20 flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white transition group-hover:opacity-100 ${
              allowFullscreen ? "right-14" : "right-3"
            } ${statsOpen ? "opacity-100" : "opacity-0"}`}
          >
            <Activity className="h-4 w-4" />
          </button>
          {statsOpen && <StreamStats trackRef={trackRef} />}
        </>
      )}

      {allowFullscreen && (
        <button
          onClick={toggleFullscreen}
          title={isFullscreen ? "Sair da tela cheia" : "Tela cheia"}
          aria-label={isFullscreen ? "Sair da tela cheia" : "Tela cheia"}
          className="absolute right-3 top-3 z-20 flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white opacity-0 transition group-hover:opacity-100"
        >
          {isFullscreen ? (
            <Minimize2 className="h-4 w-4" />
          ) : (
            <Maximize2 className="h-4 w-4" />
          )}
        </button>
      )}

      {volumeMenuPos && remoteParticipant && (
        <ContextMenuPortal x={volumeMenuPos.x} y={volumeMenuPos.y} onClose={() => setVolumeMenuPos(null)}>
          <div className="w-56 p-2" onClick={(e) => e.stopPropagation()}>
            <p className="mb-2 truncate text-xs font-bold text-foreground">
              {isScreenShare ? `Volume da tela de ${name}` : `Volume de ${name}`}
            </p>
            <div className="flex items-center gap-2">
              <Volume2 className="h-4 w-4 shrink-0 text-muted" />
              <input
                type="range"
                min={0}
                max={2}
                step={0.05}
                value={volume}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setVolumeState(next);
                  remoteParticipant.setVolume(next, volumeSource);
                }}
                className="w-full accent-primary"
              />
              <span className="w-9 shrink-0 text-right text-xs text-muted">
                {Math.round(volume * 100)}%
              </span>
            </div>
          </div>
        </ContextMenuPortal>
      )}

      {profileOpen && (
        <UserProfileModal userId={participant.identity} onClose={() => setProfileOpen(false)} />
      )}
    </div>
  );
}

const LIMIT_REASON: Record<string, string> = {
  bandwidth: "limitado pela internet",
  cpu: "limitado pelo processador",
  other: "limitado por outro motivo",
};

/**
 * Overlay com o que a transmissão está entregando de verdade agora
 * (resolução, fps, bitrate, codec) -- pra quem transmite saber se a internet
 * ou o PC estão segurando a qualidade, e pra quem assiste saber o que está
 * recebendo. Lê as estatísticas do WebRTC a cada segundo, só enquanto aberto.
 */
function StreamStats({ trackRef }: { trackRef: TrackReference }) {
  const [text, setText] = useState("Medindo...");
  const [limit, setLimit] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let prevFrames: { frames: number; at: number } | null = null;

    async function sample() {
      const track = trackRef.publication?.track;
      const codec = trackRef.publication?.mimeType?.split("/")[1]?.toUpperCase();
      let width = 0;
      let height = 0;
      let fps = 0;
      let reason: string | null = null;

      if (track instanceof LocalVideoTrack) {
        const layers = await track.getSenderStats();
        const top = layers.reduce<(typeof layers)[number] | null>(
          (best, l) => (!best || (l.frameWidth ?? 0) > (best.frameWidth ?? 0) ? l : best),
          null,
        );
        if (top) {
          width = top.frameWidth ?? 0;
          height = top.frameHeight ?? 0;
          fps = Math.round(top.framesPerSecond ?? 0);
          if (top.qualityLimitationReason && top.qualityLimitationReason !== "none") {
            reason = LIMIT_REASON[top.qualityLimitationReason] ?? top.qualityLimitationReason;
          }
        }
      } else if (track instanceof RemoteVideoTrack) {
        const stats = await track.getReceiverStats();
        if (stats) {
          width = stats.frameWidth ?? 0;
          height = stats.frameHeight ?? 0;
          const now = performance.now();
          if (prevFrames && now > prevFrames.at) {
            fps = Math.round(((stats.framesDecoded - prevFrames.frames) * 1000) / (now - prevFrames.at));
          }
          prevFrames = { frames: stats.framesDecoded, at: now };
        }
      }

      if (cancelled) return;
      const mbps = ((track?.currentBitrate ?? 0) / 1_000_000).toLocaleString("pt-BR", {
        maximumFractionDigits: 1,
      });
      const parts = [
        width && height ? `${width}×${height}` : null,
        `${fps} fps`,
        `${mbps} Mbps`,
        codec ?? null,
      ].filter(Boolean);
      setText(parts.join(" · "));
      setLimit(reason);
    }

    void sample();
    const id = window.setInterval(() => void sample(), 1000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [trackRef]);

  return (
    <div className="pointer-events-none absolute left-3 top-3 z-20 rounded-lg border border-white/10 bg-black/70 px-2.5 py-1.5 font-mono text-[11px] text-white backdrop-blur">
      <div>{text}</div>
      {limit && <div className="text-primary">{limit}</div>}
    </div>
  );
}
