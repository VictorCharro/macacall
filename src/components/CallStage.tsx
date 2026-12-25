"use client";

import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import Image from "next/image";
import {
  useLocalParticipant,
  useParticipants,
  useTracks,
  useTrackToggle,
  useTrackMutedIndicator,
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
  Volume2,
  Headphones,
  HeadphoneOff,
  Settings2,
  Activity,
  VolumeX,
  Eye,
  EyeOff,
  ChevronDown,
  ChevronUp,
  Users,
  Check,
  Clapperboard,
  LayoutGrid,
  PictureInPicture2,
} from "lucide-react";
import { useCall } from "@/components/CallProvider";
import { useAvatarSeeds, usePings } from "@/components/LobbyProvider";
import { SignalBars } from "@/components/PingIndicator";
import { ContextMenuPortal } from "@/components/ContextMenuPortal";
import { GoLivePanel } from "@/components/GoLivePanel";
import {
  applyScreenShareLive,
  startScreenShare,
  type ShareSettings,
} from "@/lib/screenShare";
import { ShareMenu } from "@/components/SharePanel";
import { CinemaButton } from "@/components/CinemaButton";
import dynamic from "next/dynamic";
import { youtubeIdFromStream } from "@/lib/youtube";
import { CinemaSlotProvider, useCinema, useCinemas } from "@/components/CinemaProvider";
import { avatarUrl } from "@/lib/avatar";
import { useSeason } from "@/components/Seasonal";
import { useIsSpeakingId } from "@/lib/speaking";
import { JOIN_LEAVE_EVENTS, STAGE_PARTICIPANT_EVENTS } from "@/lib/participantEvents";
import { MAX_VOLUME, saveVolume, useSavedVolume } from "@/lib/volumes";
import { closePip, openPip, pipMode, sameTarget, usePip, type PipTarget } from "@/lib/pip";
import { pipTrackKey } from "@/components/PipHost";
import {
  isOwnWatched,
  isWatching,
  screenWatchKey,
  setOwnWatched,
  setWatching,
  useIsWatching,
} from "@/lib/watching";

// Carregados só quando abrem (code splitting): Cinema, players e o painel
// de busca não pesam no carregamento do app.
const CinemaPanel = dynamic(() => import("@/components/CinemaPanel").then((m) => m.CinemaPanel), { ssr: false });
const CinemaPlayer = dynamic(() => import("@/components/CinemaPlayer").then((m) => m.CinemaPlayer), { ssr: false });
const YouTubeCinemaPlayer = dynamic(
  () => import("@/components/YouTubeCinemaPlayer").then((m) => m.YouTubeCinemaPlayer),
  { ssr: false },
);
const YouTubeLinkModal = dynamic(() => import("@/components/YouTubeLink").then((m) => m.YouTubeLinkModal), {
  ssr: false,
});

type StageItem = {
  key: string;
  trackRef?: TrackReference;
  participant: Participant;
  /** O player do Cinema integrado (um "tile" a mais na grade). */
  cinema?: true;
  /** Qual Cinema (0 = Cinema 1, 1 = Cinema 2). */
  cinemaIndex?: number;
};

/** Chave do quadro de cada Cinema na grade. */
const cinemaKey = (i: number) => (i === 0 ? "cinema-player" : `cinema-player-${i + 1}`);

// memo: o AppShell re-renderiza com coisas da barra de cima; a grade só
// precisa re-renderizar com o que é dela.
export const CallInterface = memo(function CallInterface({
  channelName,
  compact = false,
  chatHidden = false,
  onToggleChatHidden,
  stageCollapsed = false,
  onToggleStageCollapsed,
}: {
  channelName: string;
  /** Channel-only: shows a "copy room link" button in the header. */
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
  const participants = useParticipants({ updateOnlyOn: STAGE_PARTICIPANT_EVENTS });
  // Câmera desligada continua publicada (só "mutada") -- sem esse filtro o
  // tile ficava preto em vez de voltar pro avatar.
  // onlySubscribed: false -- tela que você ainda não está assistindo não é
  // assinada (lib/watching.ts), e sem isso ela nem aparecia como prévia.
  const videoTracks = useTracks([Track.Source.Camera, Track.Source.ScreenShare], {
    onlySubscribed: false,
  }).filter(
    (t) =>
      t.source === Track.Source.ScreenShare ||
      (t.publication && !t.publication.isMuted && t.publication.track),
  );

  const videoParticipantKeys = new Set(
    videoTracks.map((t) => `${t.participant.identity}:${t.source}`),
  );
  const voiceOnlyParticipants = participants.filter(
    (p) => !videoParticipantKeys.has(`${p.identity}:${Track.Source.Camera}`),
  );

  const cinemas = useCinemas();
  // Onde o player de cada Cinema aparece (ver CinemaLayer). Setters do
  // useState são estáveis: dá pra usar como ref callback.
  const [cinemaSlot1, setCinemaSlot1] = useState<HTMLDivElement | null>(null);
  const [cinemaSlot2, setCinemaSlot2] = useState<HTMLDivElement | null>(null);
  const cinemaSlots = [cinemaSlot1, cinemaSlot2];
  const setCinemaSlots = [setCinemaSlot1, setCinemaSlot2];
  const [screensOnly, setScreensOnly] = useScreensOnly();
  const [stripHidden, setStripHidden] = useStoredFlag("macacall-hide-strip");
  const allStageItems: StageItem[] = [
    ...videoTracks.map((t) => ({
      // Com 2 telas da mesma pessoa, o nome da faixa separa as duas.
      key:
        t.source === Track.Source.ScreenShare
          ? `${t.participant.identity}:${t.source}:${t.publication?.trackName === "screen-2" ? 2 : 1}`
          : `${t.participant.identity}:${t.source}`,
      trackRef: t,
      participant: t.participant,
    })),
    ...voiceOnlyParticipants.map((p) => ({
      key: `${p.identity}:avatar`,
      participant: p,
    })),
  ];
  // "Mostrar apenas telas compartilhadas": esconde avatares e câmeras.
  // Cada Cinema integrado ativo entra como mais um quadro (os primeiros).
  const activeCinemas = cinemas.flatMap((c, i) => (c.state?.active ? [i] : []));
  const { localParticipant } = useLocalParticipant();
  const stageItems: StageItem[] = [
    ...activeCinemas.map((i) => ({
      key: cinemaKey(i),
      participant: localParticipant,
      cinema: true as const,
      cinemaIndex: i,
    })),
    ...(screensOnly
      ? allStageItems.filter((i) => i.trackRef?.source === Track.Source.ScreenShare)
      : allStageItems),
  ];
  const stageRef = useRef<HTMLDivElement>(null);
  const stageSize = useElementSize(stageRef);
  const tileMenu = { screensOnly, onToggleScreensOnly: () => setScreensOnly(!screensOnly) };
  // Re-renderiza quando alguém começa/para de assistir uma tela.
  useIsWatching("");

  // Clicking any tile pins it, overriding the default; an active screen share
  // is only the *default* spotlight, so people can still click away to look at
  // someone else while it's running. The grid button forces the even grid.
  // Destaque automático só pra tela que você está vendo (a sua ou uma em
  // que clicou Assistir); tela não assistida fica como prévia na grade.
  const screenShareItem =
    stageItems.find((i) => i.cinema) ??
    stageItems.find((i) => i.trackRef?.publication?.trackName === "cinema") ??
    stageItems.find(
    (i) =>
      i.trackRef?.source === Track.Source.ScreenShare &&
      (i.trackRef.publication?.trackName === "cinema" ||
        (i.participant.isLocal
          ? isOwnWatched()
          : isWatching(screenWatchKey(i.participant.identity, i.trackRef.publication?.trackName)))),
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
  const { isScreenShareEnabled } = useLocalParticipant();
  const [goLiveOpen, setGoLiveOpen] = useState(false);
  const [shareMenuOpen, setShareMenuOpen] = useState(false);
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
      // Transmitindo: abre o menu (parar / alterar / outra tela).
      setGoLiveOpen(false);
      setShareMenuOpen((v) => !v);
    } else {
      setShareError(null);
      setGoLiveOpen((v) => !v);
    }
  }

  // Grade que sempre cabe na área, sem rolar: testa cada número de colunas e
  // fica com o que deixa os tiles (16:9) maiores.
  const tileSize = bestTileSize(stageItems.length, stageSize.width, stageSize.height, 16);
  const backToGrid = () => {
    setFocusedKey(null);
    setForceGrid(true);
  };
  const regularContent = spotlightItem ? (
    <div className="group/stage flex h-full flex-col gap-2">
      {spotlightItem.cinema ? (
        <CinemaSlot size="focus" slotRef={setCinemaSlots[spotlightItem.cinemaIndex ?? 0]} />
      ) : (
        <Tile
          trackRef={spotlightItem.trackRef}
          participant={spotlightItem.trackRef ? undefined : spotlightItem.participant}
          size="focus"
          {...tileMenu}
          allowFullscreen
          // Igual ao Discord: clicar no destaque volta pra grade.
          onFocus={backToGrid}
          focusHint="Clique pra voltar à grade"
        />
      )}
      {otherItems.length > 0 && (
        <div className="mx-auto flex shrink-0 items-center gap-2">
        {spotlightItem.cinema && (
          // O player usa o clique pros controles: a grade fica num botão.
          <button
            type="button"
            onClick={backToGrid}
            title="Ver todos em grade"
            aria-label="Ver todos em grade"
            className="flex items-center rounded-full bg-black/50 px-2.5 py-1 text-white/80 transition hover:bg-black/70 hover:text-white"
          >
            <LayoutGrid className="h-3.5 w-3.5" />
          </button>
        )}
        {/* Igual ao Discord: setinha embaixo do destaque (sempre visível)
            esconde/mostra a faixa de quadros pequenos. */}
        <button
          type="button"
          onClick={() => setStripHidden(!stripHidden)}
          title={stripHidden ? "Mostrar participantes" : "Esconder participantes"}
          aria-label={stripHidden ? "Mostrar participantes" : "Esconder participantes"}
          className="mx-auto flex shrink-0 items-center gap-1 rounded-full bg-black/50 px-2.5 py-1 text-white/80 transition hover:bg-black/70 hover:text-white"
        >
          {stripHidden ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          <Users className="h-3.5 w-3.5" />
        </button>
        </div>
      )}
      {otherItems.length > 0 && !stripHidden && (
        <div className="flex shrink-0 gap-3 overflow-x-auto py-1">
          {otherItems.map((i) =>
            i.cinema ? (
              <CinemaSlot
                key={i.key}
                size="thumb"
                slotRef={setCinemaSlots[i.cinemaIndex ?? 0]}
                onFocus={() => setFocusedKey(i.key)}
              />
            ) : (
            <Tile
              key={i.key}
              trackRef={i.trackRef}
              participant={i.trackRef ? undefined : i.participant}
              size="thumb"
              {...tileMenu}
              onFocus={() => setFocusedKey(i.key)}
              focusHint="Clique pra destacar"
            />
            ),
          )}
        </div>
      )}
    </div>
  ) : stageItems.length === 0 ? (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-sm text-muted">
      <Monitor className="h-10 w-10" />
      <p>Ninguém está transmitindo a tela agora.</p>
      <button
        type="button"
        onClick={() => setScreensOnly(false)}
        className="rounded-full bg-card-2 px-4 py-1.5 font-semibold text-accent hover:brightness-125"
      >
        Mostrar todo mundo
      </button>
    </div>
  ) : (
    <div className="flex h-full flex-wrap content-center items-center justify-center gap-4">
      {stageItems.map((i) =>
        i.cinema ? (
          <CinemaSlot
            key={i.key}
            size="grid"
            slotRef={setCinemaSlots[i.cinemaIndex ?? 0]}
            style={tileSize ? { width: tileSize.width, height: tileSize.height } : undefined}
            onFocus={() => {
              setForceGrid(false);
              setFocusedKey(i.key);
            }}
          />
        ) : (
        <Tile
          key={i.key}
          trackRef={i.trackRef}
          participant={i.trackRef ? undefined : i.participant}
          size="grid"
          {...tileMenu}
          style={tileSize ? { width: tileSize.width, height: tileSize.height } : undefined}
          compact={Boolean(tileSize && tileSize.height < 190)}
          allowFullscreen={Boolean(i.trackRef)}
          onFocus={() => {
            setForceGrid(false);
            setFocusedKey(i.key);
          }}
          focusHint="Clique pra destacar"
        />
        ),
      )}
    </div>
  );

  const stageContent = (
    <>
      {regularContent}
      {/* Um player por Cinema, cada um com key fixa: nunca troca de lugar no
          DOM (remontar recarregaria o vídeo), nem quando o outro acaba. */}
      {cinemas.map((_, i) => (
        <CinemaSlotProvider key={i} index={i}>
          <CinemaLayer
            index={i}
            slot={cinemaSlots[i] ?? null}
            stageRef={stageRef}
            focused={spotlightItem?.cinemaIndex === i}
            label={activeCinemas.length > 1 ? `Cinema ${i + 1}` : "Cinema"}
            onFocus={() => {
              setForceGrid(false);
              setFocusedKey(cinemaKey(i));
            }}
          />
        </CinemaSlotProvider>
      ))}
    </>
  );

  return (
    <div
      className={`flex flex-col border-b border-border-soft bg-stage ${
        compact && !chatHidden ? "" : "min-h-0 flex-1"
      }`}
    >

      {!stageCollapsed && (
        <div
          ref={stageRef}
          className={`relative min-h-0 overflow-hidden p-4 ${
            compact && !chatHidden ? "h-[45vh]" : "flex-1"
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
            title={isScreenShareEnabled ? "Opções da transmissão" : "Transmitir tela"}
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
                setShareMenuOpen(false);
                setGoLiveOpen((v) => !v);
              }}
              title="Qualidade da transmissão"
              aria-label="Qualidade da transmissão"
              className="absolute -right-1 -top-1 flex h-6 w-6 items-center justify-center rounded-full border border-border bg-card text-accent shadow transition hover:brightness-125"
            >
              <Settings2 className="h-3.5 w-3.5" />
            </button>
          )}
          {shareMenuOpen && isScreenShareEnabled && (
            <ShareMenu
              basic
              lp={localParticipant}
              anchorRef={goLiveAnchorRef}
              onClose={() => setShareMenuOpen(false)}
              run={(action) => {
                setShareMenuOpen(false);
                return runShareAction(action);
              }}
            />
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

        <CinemaButton />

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
});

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
  /** Grade: tamanho calculado (bestTileSize) e passado por style. */
  grid: "shrink-0",
} as const;

type Rect = { left: number; top: number; width: number; height: number };

/**
 * Player de UM Cinema (o do CinemaSlotProvider em volta). Fica montado sempre
 * num lugar só (trocar de lugar remontaria o <video>/iframe e recarregaria o
 * filme) e é posicionado por cima do "slot" desse Cinema, que entra na
 * grade/destaque/faixa como qualquer tela. Sem slot visível (faixa
 * escondida), fica oculto e tocando. Cada Cinema tem seu próprio player,
 * janela de trocar e "tentar de novo": um não mexe no outro.
 */
function CinemaLayer({
  index,
  slot,
  stageRef,
  focused,
  label,
  onFocus,
}: {
  index: number;
  slot: HTMLDivElement | null;
  stageRef: React.RefObject<HTMLDivElement | null>;
  focused: boolean;
  label: string;
  onFocus: () => void;
}) {
  const cinema = useCinema();
  const [picker, setPicker] = useState(false);
  const [retry, setRetry] = useState(0);
  const [youtubePicker, setYoutubePicker] = useState(false);
  const [rect, setRect] = useState<Rect | null>(null);
  const [menuPos, setMenuPos] = useState<{ x: number; y: number } | null>(null);
  const pip = usePip();
  const inPip = pip.target?.kind === "cinema" && pip.target.index === index;
  const active = Boolean(cinema.state?.active);
  const measure = useRef<() => void>(() => {});
  useLayoutEffect(() => {
    measure.current = () => {
      const stage = stageRef.current;
      if (!slot || !stage || !active) {
        setRect((r) => (r ? null : r));
        return;
      }
      const a = slot.getBoundingClientRect();
      const b = stage.getBoundingClientRect();
      const next = { left: a.left - b.left, top: a.top - b.top, width: a.width, height: a.height };
      setRect((r) =>
        r &&
        Math.abs(r.left - next.left) < 0.5 &&
        Math.abs(r.top - next.top) < 0.5 &&
        Math.abs(r.width - next.width) < 0.5 &&
        Math.abs(r.height - next.height) < 0.5
          ? r
          : next,
      );
    };
    // A cada render: a grade pode ter mudado de lugar sem mudar de tamanho.
    measure.current();
  });
  useEffect(() => {
    if (!slot) return;
    const run = () => measure.current();
    const ro = new ResizeObserver(run);
    ro.observe(slot);
    if (stageRef.current) ro.observe(stageRef.current);
    // Rolar a faixa de quadros pequenos move o slot.
    window.addEventListener("scroll", run, true);
    window.addEventListener("resize", run);
    return () => {
      ro.disconnect();
      window.removeEventListener("scroll", run, true);
      window.removeEventListener("resize", run);
    };
  }, [slot, stageRef]);

  if (!active || !cinema.state) return null;
  // Na janelinha (PipHost desenha o player lá): aqui fica só o aviso.
  if (inPip) {
    return rect ? (
      <div data-cinema={index + 1} className="absolute z-[5] flex" style={rect}>
        <PipPlaceholder
          title={`${label}: ${cinema.state.title}`}
          small={!focused}
          onFocus={focused ? undefined : onFocus}
        />
      </div>
    ) : null;
  }
  return (
    <>
      <div
        data-cinema={index + 1}
        className={
          rect ? "absolute z-[5] flex flex-col" : "pointer-events-none absolute h-px w-px overflow-hidden opacity-0"
        }
        style={rect ?? undefined}
        onContextMenu={(e) => {
          if (!pipMode()) return;
          e.preventDefault();
          e.stopPropagation();
          setMenuPos({ x: e.clientX, y: e.clientY });
        }}
      >
        {youtubeIdFromStream(cinema.state.streamUrl) ? (
          <YouTubeCinemaPlayer key={cinema.state.streamUrl} onOpenPicker={() => setYoutubePicker(true)} />
        ) : (
          <CinemaPlayer
            key={`${cinema.state.streamUrl}|${retry}`}
            onOpenPicker={() => setPicker(true)}
            onRetry={() => setRetry((n) => n + 1)}
          />
        )}
        {!focused && rect && (
          // Quadro pequeno/grade: o clique destaca (os controles ficam pro destaque).
          <button
            type="button"
            onClick={onFocus}
            title="Clique pra destacar"
            className="absolute inset-0 rounded-xl border-2 border-transparent transition hover:border-secondary/60"
          >
            <span className="absolute bottom-1.5 left-1.5 flex max-w-[90%] items-center gap-1 truncate rounded-md bg-black/70 px-1.5 py-0.5 text-xs font-semibold text-white">
              <Clapperboard className="h-3.5 w-3.5 shrink-0 text-secondary" />
              <span className="truncate">
                {label}: {cinema.state.title}
              </span>
            </span>
          </button>
        )}
      </div>
      {picker && <CinemaPanel initial="current" onClose={() => setPicker(false)} />}
      {youtubePicker && <YouTubeLinkModal onClose={() => setYoutubePicker(false)} />}
      {menuPos && (
        <ContextMenuPortal x={menuPos.x} y={menuPos.y} onClose={() => setMenuPos(null)}>
          <div className="w-60 p-1" onClick={(e) => e.stopPropagation()}>
            <PipMenuItem
              onClick={() => {
                setMenuPos(null);
                openPip({ kind: "cinema", index, label });
              }}
            />
          </div>
        </ContextMenuPortal>
      )}
    </>
  );
}

/** Item "Abrir em janelinha" dos menus do botão direito. */
function PipMenuItem({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm text-foreground hover:bg-primary hover:text-white"
    >
      <PictureInPicture2 className="h-4 w-4 shrink-0" />
      Abrir em janelinha
    </button>
  );
}

/** No lugar do vídeo que foi pra janelinha. */
function PipPlaceholder({ title, small, onFocus }: { title: string; small?: boolean; onFocus?: () => void }) {
  return (
    <div
      onClick={onFocus}
      className={`flex h-full w-full flex-col items-center justify-center gap-2 rounded-xl bg-gradient-to-b from-card-3 to-black p-3 text-center ${
        onFocus ? "cursor-pointer" : ""
      }`}
    >
      <PictureInPicture2 className={small ? "h-5 w-5 text-muted" : "h-8 w-8 text-muted"} />
      {!small && <p className="max-w-[90%] truncate text-sm font-semibold text-foreground">{title}</p>}
      <p className={`text-muted ${small ? "text-[11px]" : "text-sm"}`}>Passando na janelinha</p>
      {!small && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            closePip();
          }}
          className="mt-1 rounded-full bg-primary px-4 py-1.5 text-sm font-bold text-white transition hover:brightness-110"
        >
          Trazer de volta
        </button>
      )}
    </div>
  );
}

/** Lugar do Cinema na grade: o player é posicionado por cima (CallInterface). */
function CinemaSlot({
  size,
  slotRef,
  style,
  onFocus,
}: {
  size: keyof typeof TILE_SIZE;
  slotRef: (el: HTMLDivElement | null) => void;
  style?: React.CSSProperties;
  onFocus?: () => void;
}) {
  return (
    <div
      ref={slotRef}
      onClick={onFocus}
      style={style}
      className={`${TILE_SIZE[size]} rounded-xl bg-black`}
    />
  );
}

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
  focusHint,
  style,
  compact = false,
  screensOnly = false,
  onToggleScreensOnly,
}: {
  trackRef?: TrackReference;
  participant?: Participant;
  size: keyof typeof TILE_SIZE;
  /** Present when clicking this tile should send it to the spotlight. */
  onFocus?: () => void;
  allowFullscreen?: boolean;
  /** Tooltip do clique no tile. */
  focusHint?: string;
  style?: React.CSSProperties;
  /** Quadro pequeno (grade cheia): avatar e etiqueta menores. */
  compact?: boolean;
  screensOnly?: boolean;
  onToggleScreensOnly?: () => void;
}) {
  const participant = trackRef?.participant ?? standaloneParticipant!;
  const isScreenShare = trackRef?.source === Track.Source.ScreenShare;
  const containerRef = useRef<HTMLDivElement>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [volumeMenuPos, setVolumeMenuPos] = useState<{ x: number; y: number } | null>(null);
  const avatarSeeds = useAvatarSeeds();
  useSeason(); // avatar com/sem enfeite de fim de ano
  const pings = usePings();
  const small = (size === "thumb" || compact) && !isFullscreen;
  const watchKey = isScreenShare
    ? screenWatchKey(participant.identity, trackRef?.publication?.trackName)
    : participant.identity;
  const watchedOther = useIsWatching(watchKey);
  const isCinema = isScreenShare && trackRef?.publication?.trackName === "cinema";
  // Cinema: todo mundo assiste direto, sem prévia.
  const watched = isCinema || (participant.isLocal ? isOwnWatched() : watchedOther);
  // Tela que você não está assistindo (de outra pessoa, ou a sua escondida):
  // só prévia com o botão de assistir.
  const preview = isScreenShare && !watched;
  const [statsOpen, setStatsOpen] = useState(false);
  // Tela cheia: cursor e controles somem depois de 2s com o mouse parado
  // (voltam ao mexer), igual player de vídeo.
  const [idle, setIdle] = useState(false);
  // Cinema pela janela (fora da miniatura): mouse parado em cima do filme
  // também some o cursor e os controles, igual ao YouTube do Cinema.
  const autoHide = isFullscreen || (isCinema && !small);
  const hideChrome = autoHide && idle;
  const { isMuted } = useTrackMutedIndicator({
    participant,
    source: Track.Source.Microphone,
  });
  // Lido do SpeakingTracker (que já mede o áudio de cada um uma vez só).
  // Antes cada quadro abria a própria medição: uma pessoa com câmera e duas
  // telas era medida 4x, cada uma com um timer de 50 ms.
  const isSpeaking = useIsSpeakingId(participant.identity);

  // Only remote participants expose setVolume -- adjusting your own volume
  // makes no sense, so the tile just skips the right-click menu for it.
  // Mic and screen-share audio are separately adjustable per participant.
  const remoteParticipant = !participant.isLocal ? (participant as RemoteParticipant) : null;
  const volumeSource = isScreenShare ? Track.Source.ScreenShareAudio : Track.Source.Microphone;
  const volume = useSavedVolume(participant.identity, volumeSource);
  // Volume antes de mutar pelo botão do tile, pra voltar no mesmo nível.
  const lastVolumeRef = useRef(volume > 0 ? volume : 1);
  function applyVolume(next: number) {
    if (!remoteParticipant) return;
    if (next > 0) lastVolumeRef.current = next;
    saveVolume(remoteParticipant.identity, volumeSource, next);
  }

  useEffect(() => {
    if (!allowFullscreen) return;
    function onChange() {
      setIsFullscreen(document.fullscreenElement === containerRef.current);
    }
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, [allowFullscreen]);

  useEffect(() => {
    if (!autoHide) return;
    const el = containerRef.current;
    // Tela cheia já começa contando; o Cinema na grade só conta com o mouse
    // em cima (senão o nome some sem ninguém ter passado o mouse).
    let timer = isFullscreen ? window.setTimeout(() => setIdle(true), 2000) : 0;
    function wake() {
      setIdle(false);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setIdle(true), 2000);
    }
    function leave() {
      if (isFullscreen) return;
      window.clearTimeout(timer);
      setIdle(false);
    }
    el?.addEventListener("mousemove", wake);
    el?.addEventListener("mousedown", wake);
    el?.addEventListener("mouseleave", leave);
    return () => {
      window.clearTimeout(timer);
      el?.removeEventListener("mousemove", wake);
      el?.removeEventListener("mousedown", wake);
      el?.removeEventListener("mouseleave", leave);
      setIdle(false);
    };
  }, [autoHide, isFullscreen]);

  function toggleFullscreen(e: React.MouseEvent) {
    e.stopPropagation();
    setIdle(false);
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      containerRef.current?.requestFullscreen().catch(() => {});
    }
  }

  const name = participant.name || participant.identity;
  const tileLabel = isScreenShare
    ? isCinema
      ? `Cinema de ${name}`
      : trackRef?.publication?.trackName === "screen-2"
        ? `Tela 2 de ${name}`
        : `Tela de ${name}`
    : name;
  // Janelinha (picture in picture) pelo botão direito: telas e câmeras.
  const pipTarget: PipTarget | null = trackRef
    ? { kind: "track", identity: participant.identity, trackKey: pipTrackKey(trackRef), label: tileLabel }
    : null;
  const pip = usePip();
  const inPip = sameTarget(pip.target, pipTarget);
  const canPip = Boolean(pipTarget) && !inPip && pipMode() !== null;
  function openInPip() {
    if (!pipTarget) return;
    // Tela que você ainda não estava assistindo: assiste (a janelinha precisa
    // da faixa) e vai direto pra janelinha.
    if (preview) {
      if (participant.isLocal) setOwnWatched(true);
      else setWatching(watchKey, true);
    }
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    openPip(pipTarget);
  }

  function handleContextMenu(e: React.MouseEvent) {
    if (!remoteParticipant && !onToggleScreensOnly && !canPip) return;
    e.preventDefault();
    e.stopPropagation();
    setVolumeMenuPos({ x: e.clientX, y: e.clientY });
  }

  return (
    <div
      ref={containerRef}
      style={isFullscreen ? undefined : style}
      onClick={isFullscreen ? undefined : onFocus}
      title={isFullscreen ? undefined : focusHint}
      onContextMenu={handleContextMenu}
      className={`group relative overflow-hidden rounded-2xl border-2 bg-card-2 ${
        // Tela: borda fixa, sem sombra animada nem anel de fala por cima do
        // vídeo (cada piscada de fala repintava o quadro inteiro na GPU).
        isScreenShare ? "" : "shadow-xl transition-colors"
      } ${TILE_SIZE[size]} ${
        isScreenShare
          ? "border-primary/40"
          : isSpeaking
            ? "border-secondary ring-4 ring-secondary/25"
            : "border-border"
      } ${onFocus && !hideChrome ? "cursor-pointer hover:border-secondary/60" : ""} ${
        isFullscreen ? "!aspect-auto !h-screen !w-screen !max-h-none !rounded-none !border-0" : ""
      } ${hideChrome ? "cursor-none" : ""}`}
    >
      {preview ? (
        <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-gradient-to-b from-card-3 to-black p-4 text-center">
          <div className="flex items-center gap-2">
            <Image
              src={avatarUrl(avatarSeeds[participant.identity] ?? participant.identity)}
              alt=""
              width={size === "thumb" ? 24 : 40}
              height={size === "thumb" ? 24 : 40}
              unoptimized
              className="rounded-full"
            />
            <span className="rounded bg-danger px-1.5 py-0.5 text-[10px] font-black uppercase text-white">
              Ao vivo
            </span>
          </div>
          {size !== "thumb" && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (participant.isLocal) setOwnWatched(true);
                else setWatching(watchKey, true);
              }}
              className="flex items-center gap-2 rounded-full bg-primary px-5 py-2 text-sm font-bold text-white shadow-lg transition hover:brightness-110"
            >
              <Eye className="h-4 w-4" />
              {participant.isLocal ? "Ver minha transmissão" : "Assistir transmissão"}
            </button>
          )}
        </div>
      ) : trackRef && inPip ? (
        <PipPlaceholder title={tileLabel} small={small} onFocus={undefined} />
      ) : trackRef ? (
        <VideoTrack
          trackRef={trackRef}
          className={`h-full w-full ${
            size === "focus" || isScreenShare || isFullscreen ? "bg-black object-contain" : "object-cover"
          }`}
        />
      ) : (
        <div
          className={`flex h-full w-full items-center justify-center bg-card-2 ${
            small ? "px-2 pb-7 pt-1.5" : "p-4 pb-12"
          }`}
        >
          <div className="relative">
            <Image
              src={avatarUrl(avatarSeeds[participant.identity] ?? participant.identity)}
              alt=""
              width={small ? 40 : 96}
              height={small ? 40 : 96}
              unoptimized
              className={`rounded-full bg-background object-cover transition-transform duration-200 ${
                small ? "h-10 w-10 border-[3px]" : "h-24 w-24 border-4"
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

      <span
        className={`absolute z-20 flex items-center rounded-lg border border-white/10 bg-black/70 font-semibold text-white transition-opacity duration-300 ${
          small
            ? "bottom-1.5 left-1.5 max-w-[calc(100%-0.75rem)] gap-1 px-1.5 py-0.5 text-[11px]"
            : "bottom-3 left-3 max-w-[calc(100%-1.5rem)] gap-2 px-2.5 py-1 text-xs"
        } ${
          hideChrome ? "opacity-0" : ""
        }`}
      >
        {isScreenShare &&
          (isCinema ? (
            <Clapperboard className="h-3.5 w-3.5 shrink-0 text-secondary" />
          ) : (
            <Monitor className="h-3.5 w-3.5 shrink-0 text-primary" />
          ))}
        <span className="truncate">{tileLabel}</span>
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
        {!isScreenShare && pings[participant.identity] !== undefined && (
          <SignalBars ms={pings[participant.identity]} size={12} />
        )}
      </span>

      {trackRef && size !== "thumb" && !preview && (
        <div
          className={`absolute right-3 top-3 z-20 flex items-center gap-2 transition-opacity duration-300 ${
            hideChrome ? "pointer-events-none opacity-0" : ""
          }`}
          onClick={(e) => e.stopPropagation()}
        >
          {isScreenShare && (
            <button
              type="button"
              onClick={() => {
                if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
                if (participant.isLocal) setOwnWatched(false);
                else setWatching(watchKey, false);
              }}
              title={participant.isLocal ? "Esconder minha transmissão (só pra você)" : "Parar de assistir"}
              aria-label="Parar de assistir"
              className="flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white opacity-0 transition hover:bg-black/80 group-hover:opacity-100"
            >
              <EyeOff className="h-4 w-4" />
            </button>
          )}
          {isScreenShare && (
            <button
              type="button"
              onClick={() => setStatsOpen((v) => !v)}
              title={statsOpen ? "Esconder detalhes da transmissão" : "Detalhes da transmissão"}
              aria-label="Detalhes da transmissão"
              className={`flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white transition hover:bg-black/80 group-hover:opacity-100 ${
                statsOpen ? "opacity-100" : "opacity-0"
              }`}
            >
              <Activity className="h-4 w-4" />
            </button>
          )}
          {remoteParticipant && (
            <div
              className="group/vol flex h-8 items-center rounded-full bg-black/60 text-white opacity-0 transition group-hover:opacity-100"
              title={isScreenShare ? `Volume da tela de ${name}` : `Volume de ${name}`}
            >
              <div className="flex w-0 items-center gap-2 overflow-hidden transition-all duration-150 group-hover/vol:w-36 group-hover/vol:pl-3">
                <input
                  type="range"
                  min={0}
                  max={MAX_VOLUME}
                  step={0.05}
                  value={volume}
                  onChange={(e) => applyVolume(Number(e.target.value))}
                  aria-label="Volume"
                  className="w-full min-w-0 accent-primary"
                />
                <span className="w-9 shrink-0 text-right text-[11px] tabular-nums text-white/80">
                  {Math.round(volume * 100)}%
                </span>
              </div>
              <button
                type="button"
                onClick={() => applyVolume(volume > 0 ? 0 : lastVolumeRef.current)}
                title={volume > 0 ? "Mutar" : "Desmutar"}
                aria-label={volume > 0 ? "Mutar" : "Desmutar"}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full hover:bg-black/40"
              >
                {volume > 0 ? (
                  <Volume2 className="h-4 w-4" />
                ) : (
                  <VolumeX className="h-4 w-4 text-danger" />
                )}
              </button>
            </div>
          )}
          {allowFullscreen && (
            <button
              type="button"
              onClick={toggleFullscreen}
              title={isFullscreen ? "Sair da tela cheia" : "Tela cheia"}
              aria-label={isFullscreen ? "Sair da tela cheia" : "Tela cheia"}
              className="flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white opacity-0 transition hover:bg-black/80 group-hover:opacity-100"
            >
              {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            </button>
          )}
        </div>
      )}
      {isScreenShare && trackRef && size !== "thumb" && statsOpen && <StreamStats trackRef={trackRef} />}

      {volumeMenuPos && (
        <ContextMenuPortal x={volumeMenuPos.x} y={volumeMenuPos.y} onClose={() => setVolumeMenuPos(null)}>
          <div className="w-60 p-1" onClick={(e) => e.stopPropagation()}>
            {canPip && (
              <div className={remoteParticipant || onToggleScreensOnly ? "mb-1 border-b border-border pb-1" : ""}>
                <PipMenuItem
                  onClick={() => {
                    setVolumeMenuPos(null);
                    openInPip();
                  }}
                />
              </div>
            )}
            {remoteParticipant && (
              <div className="p-1.5">
                <p className="mb-2 truncate text-xs font-bold text-foreground">
                  {isScreenShare ? `Volume da tela de ${name}` : `Volume de ${name}`}
                </p>
                <div className="flex items-center gap-2">
                  <Volume2 className="h-4 w-4 shrink-0 text-muted" />
                  <input
                    type="range"
                    min={0}
                    max={MAX_VOLUME}
                    step={0.05}
                    value={volume}
                    onChange={(e) => applyVolume(Number(e.target.value))}
                    className="w-full accent-primary"
                  />
                  <span className="w-9 shrink-0 text-right text-xs text-muted">
                    {Math.round(volume * 100)}%
                  </span>
                </div>
              </div>
            )}
            {onToggleScreensOnly && (
              <button
                type="button"
                onClick={() => {
                  onToggleScreensOnly();
                  setVolumeMenuPos(null);
                }}
                className={`flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-sm text-foreground hover:bg-primary hover:text-white ${
                  remoteParticipant ? "mt-1 border-t border-border pt-2" : ""
                }`}
              >
                Mostrar apenas telas compartilhadas
                <span
                  className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                    screensOnly ? "border-primary bg-primary" : "border-muted"
                  }`}
                >
                  {screensOnly && <Check className="h-3 w-3 text-white" />}
                </span>
              </button>
            )}
          </div>
        </ContextMenuPortal>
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
  const [implText, setImplText] = useState<{ label: string; value: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    let prevFrames: { frames: number; at: number } | null = null;

    async function sample() {
      const track = trackRef.publication?.track;
      let codec = trackRef.publication?.mimeType?.split("/")[1]?.toUpperCase();
      let encoder: string | null = null;
      let impl: string | null = null;
      let width = 0;
      let height = 0;
      let fps = 0;
      let reason: string | null = null;
      let loss: string | null = null;

      if (track instanceof LocalVideoTrack) {
        // Na própria tela o mimeType da publicação vem vazio: lê o codec
        // negociado direto do WebRTC, e se o encoder é da placa de vídeo.
        try {
          const report = await track.sender?.getStats();
          let best: { w: number; codecId?: string; hw?: boolean; impl?: string } | null = null;
          report?.forEach((r) => {
            if (r.type !== "outbound-rtp" || r.kind !== "video") return;
            const w = r.frameWidth ?? 0;
            if (!best || w > best.w)
              best = { w, codecId: r.codecId, hw: r.powerEfficientEncoder, impl: r.encoderImplementation };
          });
          const top = best as { w: number; codecId?: string; hw?: boolean; impl?: string } | null;
          impl = top?.impl ?? null;
          const codecStat = top?.codecId ? report?.get(top.codecId) : undefined;
          const mime = codecStat?.mimeType;
          if (typeof mime === "string") codec = mime.split("/")[1]?.toUpperCase();
          if (codec === "H264" && /profile-level-id=64/i.test(String(codecStat?.sdpFmtpLine ?? ""))) codec = "H264 High";
          if (top?.hw === true) encoder = "placa de vídeo";
          else if (top?.hw === false) encoder = "processador";
        } catch {
          // sem stats: fica sem codec
        }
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
        // Quem assiste: decodificando pela placa de vídeo ou pelo processador.
        try {
          const report = await track.receiver?.getStats();
          report?.forEach((r) => {
            if (r.type !== "inbound-rtp" || r.kind !== "video") return;
            if (r.powerEfficientDecoder === true) encoder = "placa de vídeo";
            else if (r.powerEfficientDecoder === false) encoder = "processador";
            if (typeof r.decoderImplementation === "string") impl = r.decoderImplementation;
            const c = r.codecId ? report.get(r.codecId) : undefined;
            if (typeof c?.mimeType === "string") {
              codec = c.mimeType.split("/")[1]?.toUpperCase();
              if (codec === "H264" && /profile-level-id=64/i.test(String(c.sdpFmtpLine ?? ""))) codec = "H264 High";
            }
          });
        } catch {
          // sem stats: fica sem essa info
        }
        const stats = await track.getReceiverStats();
        if (stats) {
          width = stats.frameWidth ?? 0;
          height = stats.frameHeight ?? 0;
          const now = performance.now();
          if (prevFrames && now > prevFrames.at) {
            fps = Math.round(((stats.framesDecoded - prevFrames.frames) * 1000) / (now - prevFrames.at));
          }
          prevFrames = { frames: stats.framesDecoded, at: now };
          // Perda de pacotes do lado de quem assiste (acumulada): acima de
          // ~2% é a internet de quem assiste (ou do caminho) engasgando.
          const lost = stats.packetsLost ?? 0;
          const got = stats.packetsReceived ?? 0;
          if (lost > 0 && got > 0) {
            const pct = (lost * 100) / (lost + got);
            if (pct >= 0.5) loss = `perda ${pct.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;
          }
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
        codec ? (encoder ? `${codec} (${encoder})` : codec) : null,
        loss,
      ].filter(Boolean);
      setText(parts.join(" · "));
      setLimit(reason);
      setImplText(impl ? { label: track instanceof LocalVideoTrack ? "codificador" : "decodificador", value: impl } : null);
    }

    void sample();
    const id = window.setInterval(() => void sample(), 1000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [trackRef]);

  return (
    <div className="pointer-events-none absolute left-3 top-3 z-20 rounded-lg border border-white/10 bg-black/75 px-2.5 py-1.5 font-mono text-[11px] text-white">
      <div>{text}</div>
      {limit && <div className="text-primary">{limit}</div>}
      {implText && (
        <div className="text-white/60">
          {implText.label}: {implText.value}
        </div>
      )}
    </div>
  );
}

const SCREENS_ONLY_KEY = "macacall-screens-only";
const screensOnlyListeners = new Set<(v: boolean) => void>();

// Compartilhado entre o botão no topo (CallHeaderInfo, na barra do app) e o
// palco da call.
function useScreensOnly(): [boolean, (value: boolean) => void] {
  const [value, setValue] = useState(() => {
    if (typeof window === "undefined") return false;
    return localStorage.getItem(SCREENS_ONLY_KEY) === "1";
  });
  useEffect(() => {
    screensOnlyListeners.add(setValue);
    return () => {
      screensOnlyListeners.delete(setValue);
    };
  }, []);
  return [
    value,
    (next: boolean) => {
      localStorage.setItem(SCREENS_ONLY_KEY, next ? "1" : "0");
      screensOnlyListeners.forEach((l) => l(next));
    },
  ];
}

/**
 * O que era a segunda barra da call (AO VIVO, quantos macacos, botão de só
 * telas), agora dentro da barra de cima do app, numa linha só.
 */
export function CallHeaderInfo() {
  const participants = useParticipants({ updateOnlyOn: JOIN_LEAVE_EVENTS });
  return (
    <div className="flex min-w-0 items-center gap-2">
      <div className="flex shrink-0 items-center gap-1 rounded-full border border-secondary/30 bg-secondary/10 px-2 py-0.5 text-[11px] font-bold text-secondary">
        <Radio className="h-3 w-3 animate-pulse" />
        <span>AO VIVO</span>
      </div>
      <span className="hidden shrink-0 text-xs text-muted sm:inline">
        {participants.length} {participants.length === 1 ? "macaco conectado" : "macacos conectados"}
      </span>
    </div>
  );
}

export function ScreensOnlyButton() {
  const [screensOnly, setScreensOnly] = useScreensOnly();
  return (
    <button
      type="button"
      onClick={() => setScreensOnly(!screensOnly)}
      title={screensOnly ? "Mostrar todo mundo" : "Mostrar apenas telas compartilhadas"}
      aria-label={screensOnly ? "Mostrar todo mundo" : "Mostrar apenas telas compartilhadas"}
      className={`rounded p-1.5 transition ${
        screensOnly ? "bg-secondary/20 text-secondary" : "text-muted hover:text-accent"
      }`}
    >
      <Monitor className="h-5 w-5" />
    </button>
  );
}

function useElementSize(ref: React.RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      const cs = getComputedStyle(el);
      const width = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const height = el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
      setSize((prev) =>
        Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1
          ? prev
          : { width, height },
      );
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

/** Maior tile 16:9 que deixa `count` tiles caberem em `width` x `height`. */
function bestTileSize(count: number, width: number, height: number, gap: number) {
  if (count === 0 || width <= 0 || height <= 0) return null;
  let best = { width: 0, height: 0 };
  for (let cols = 1; cols <= count; cols++) {
    const rows = Math.ceil(count / cols);
    const maxW = (width - gap * (cols - 1)) / cols;
    const maxH = (height - gap * (rows - 1)) / rows;
    const w = Math.min(maxW, (maxH * 16) / 9);
    if (w > best.width) best = { width: Math.floor(w), height: Math.floor((w * 9) / 16) };
  }
  return best.width > 0 ? best : null;
}

function useStoredFlag(key: string): [boolean, (value: boolean) => void] {
  const [value, setValue] = useState(() => {
    if (typeof window === "undefined") return false;
    return localStorage.getItem(key) === "1";
  });
  return [
    value,
    (next: boolean) => {
      setValue(next);
      localStorage.setItem(key, next ? "1" : "0");
    },
  ];
}
