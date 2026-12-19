"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import { useTracks, VideoTrack } from "@livekit/components-react";
import { Track } from "livekit-client";
import type { TrackReference } from "@livekit/components-core";
import { Clapperboard, Monitor, Video, Volume2, VolumeX, X } from "lucide-react";
import { CinemaSlotProvider, useCinemas } from "@/components/CinemaProvider";
import { closePip, desktopPip, usePip, type PipTarget } from "@/lib/pip";
import { isSecondScreenName } from "@/lib/screenShare";
import { MAX_VOLUME, saveVolume, useSavedVolume } from "@/lib/volumes";
import { youtubeIdFromStream } from "@/lib/youtube";

const CinemaPanel = dynamic(() => import("@/components/CinemaPanel").then((m) => m.CinemaPanel), { ssr: false });
const CinemaPlayer = dynamic(() => import("@/components/CinemaPlayer").then((m) => m.CinemaPlayer), { ssr: false });
const YouTubeCinemaPlayer = dynamic(
  () => import("@/components/YouTubeCinemaPlayer").then((m) => m.YouTubeCinemaPlayer),
  { ssr: false },
);
const YouTubeLinkModal = dynamic(() => import("@/components/YouTubeLink").then((m) => m.YouTubeLinkModal), {
  ssr: false,
});

/** Chave da faixa pra janelinha: "camera", "screen" (tela principal/cinema) ou "screen-2". */
export function pipTrackKey(t: TrackReference) {
  if (t.source === Track.Source.Camera) return "camera";
  return isSecondScreenName(t.publication?.trackName) ? "screen-2" : "screen";
}

/**
 * Desenha a janelinha (lib/pip.ts). Fica dentro da call (LiveKitRoom +
 * CinemaProvider), fora do palco: trocar o app pro #geral ou recolher o palco
 * não fecha nem recarrega o que está na janelinha.
 */
export function PipHost() {
  const { target, root } = usePip();
  // Saiu da call (o CallProvider desmonta tudo aqui dentro): fecha.
  useEffect(() => () => closePip(), []);
  if (!target || !root) return null;
  if (target.kind === "cinema") return <PipCinema key={`c${target.index}`} target={target} root={root} />;
  return <PipTrack key={`${target.identity}|${target.trackKey}`} target={target} root={root} />;
}

function PipCinema({ target, root }: { target: Extract<PipTarget, { kind: "cinema" }>; root: HTMLElement }) {
  const cinema = useCinemas()[target.index];
  const state = cinema?.state;
  const active = Boolean(state?.active);
  const [picker, setPicker] = useState(false);
  const [youtubePicker, setYoutubePicker] = useState(false);
  const [retry, setRetry] = useState(0);

  // O Cinema acabou: a janelinha não tem mais o que mostrar.
  useEffect(() => {
    if (!active) closePip();
  }, [active]);

  if (!active || !state) return null;
  const youtube = Boolean(youtubeIdFromStream(state.streamUrl));
  return (
    <CinemaSlotProvider index={target.index}>
      {createPortal(
        // O player do Cinema já tem título e controles: a moldura só põe o X.
        <PipFrame bare>
          {youtube ? (
            <YouTubeCinemaPlayer key={state.streamUrl} onOpenPicker={() => setYoutubePicker(true)} />
          ) : (
            <CinemaPlayer
              key={`${state.streamUrl}|${retry}`}
              onOpenPicker={() => setPicker(true)}
              onRetry={() => setRetry((n) => n + 1)}
            />
          )}
        </PipFrame>,
        root,
      )}
      {/* Trocar stream/link abre na janela principal (cabe a busca toda). */}
      {picker && <CinemaPanel initial="current" onClose={() => setPicker(false)} />}
      {youtubePicker && <YouTubeLinkModal onClose={() => setYoutubePicker(false)} />}
    </CinemaSlotProvider>
  );
}

function PipTrack({ target, root }: { target: Extract<PipTarget, { kind: "track" }>; root: HTMLElement }) {
  const tracks = useTracks([Track.Source.Camera, Track.Source.ScreenShare], { onlySubscribed: false });
  const trackRef = tracks.find((t) => t.participant.identity === target.identity && pipTrackKey(t) === target.trackKey);
  const gone = !trackRef;

  // A tela parou (ou a pessoa saiu): espera um pouco (republicar a tela dura
  // ~1 s) e fecha.
  useEffect(() => {
    if (!gone) return;
    const id = window.setTimeout(() => closePip(), 3000);
    return () => window.clearTimeout(id);
  }, [gone]);

  const isScreen = target.trackKey !== "camera";
  const remote = trackRef && !trackRef.participant.isLocal ? trackRef.participant : null;
  return createPortal(
    <PipFrame
      icon={
        isScreen ? (
          trackRef?.publication?.trackName === "cinema" ? (
            <Clapperboard className="h-3.5 w-3.5 shrink-0 text-secondary" />
          ) : (
            <Monitor className="h-3.5 w-3.5 shrink-0 text-primary" />
          )
        ) : (
          <Video className="h-3.5 w-3.5 shrink-0 text-primary" />
        )
      }
      label={target.label}
      volume={remote && isScreen ? <PipVolume identity={remote.identity} /> : undefined}
    >
      {trackRef?.publication?.track ? (
        <VideoTrack trackRef={trackRef} className="h-full w-full bg-black object-contain" />
      ) : (
        <div className="flex h-full w-full items-center justify-center text-sm text-white/70">Carregando...</div>
      )}
    </PipFrame>,
    root,
  );
}

/** Volume do som da tela da pessoa: o mesmo do quadro na call (salvo). */
function PipVolume({ identity }: { identity: string }) {
  const volume = useSavedVolume(identity, Track.Source.ScreenShareAudio);
  const last = useRef(volume > 0 ? volume : 1);
  function apply(next: number) {
    if (next > 0) last.current = next;
    saveVolume(identity, Track.Source.ScreenShareAudio, next);
  }
  return (
    <div className="group/vol flex h-7 items-center rounded-full bg-black/70 text-white" title="Volume da tela">
      <div className="flex w-0 items-center gap-1.5 overflow-hidden transition-all duration-150 group-hover/vol:w-28 group-hover/vol:pl-2.5">
        <input
          type="range"
          min={0}
          max={MAX_VOLUME}
          step={0.05}
          value={volume}
          onChange={(e) => apply(Number(e.target.value))}
          aria-label="Volume"
          className="w-full min-w-0 accent-primary"
        />
        <span className="w-8 shrink-0 text-right text-[10px] tabular-nums text-white/80">
          {Math.round(volume * 100)}%
        </span>
      </div>
      <button
        type="button"
        onClick={() => apply(volume > 0 ? 0 : last.current)}
        title={volume > 0 ? "Mutar" : "Desmutar"}
        aria-label={volume > 0 ? "Mutar" : "Desmutar"}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full hover:bg-white/20"
      >
        {volume > 0 ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5 text-danger" />}
      </button>
    </div>
  );
}

const NO_DRAG = "button, input, select, textarea, a, [data-no-drag]";

/**
 * Moldura da janelinha: nome e botões no topo (aparecem com o mouse em
 * cima), arrastar por qualquer lugar e redimensionar pelo canto (desktop; no
 * navegador a janela do Document PiP já tem barra e borda próprias).
 */
function PipFrame({
  icon,
  label,
  volume,
  bare = false,
  children,
}: {
  icon?: React.ReactNode;
  label?: string;
  volume?: React.ReactNode;
  /** Só o X (o conteúdo tem a própria barra de título). */
  bare?: boolean;
  children: React.ReactNode;
}) {
  const desk = desktopPip();
  const drag = useRef<{ x: number; y: number; id: number; moving: boolean } | null>(null);
  const suppressClick = useRef(false);

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (!desk || e.button !== 0) return;
    if ((e.target as Element).closest?.(NO_DRAG)) return;
    drag.current = { x: e.screenX, y: e.screenY, id: e.pointerId, moving: false };
  }
  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!desk || !d || d.moving || d.id !== e.pointerId) return;
    // Só vira arrastar depois de mexer um pouco: clique continua sendo clique
    // (play/pause do player, botões).
    if (Math.hypot(e.screenX - d.x, e.screenY - d.y) < 5) return;
    d.moving = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    desk.moveStart("move");
  }
  function onPointerEnd(e: React.PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (d.moving) {
      desk?.moveEnd();
      suppressClick.current = true;
      window.setTimeout(() => (suppressClick.current = false), 0);
    }
  }

  return (
    <div
      className="group/pip relative flex min-h-0 min-w-0 flex-1 select-none flex-col overflow-hidden bg-black text-white"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onClickCapture={(e) => {
        if (suppressClick.current) {
          e.stopPropagation();
          e.preventDefault();
        }
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* Barra de título do player do Cinema abre espaço pro X. */}
      <div className="flex min-h-0 flex-1 flex-col [&_.pip-topbar]:pr-12">{children}</div>
      <div
        className={`pointer-events-none absolute inset-x-0 top-0 z-30 flex items-center gap-2 px-2.5 pb-4 pt-2 opacity-0 transition-opacity duration-200 group-hover/pip:opacity-100 ${
          bare ? "" : "bg-gradient-to-b from-black/70 to-transparent"
        }`}
      >
        {!bare && (
          <span className="flex min-w-0 items-center gap-1.5 truncate text-xs font-semibold">
            {icon}
            <span className="truncate">{label}</span>
          </span>
        )}
        <span className="pointer-events-auto ml-auto flex shrink-0 items-center gap-1.5">
          {volume}
          <button
            type="button"
            onClick={() => closePip()}
            title="Fechar a janelinha"
            aria-label="Fechar a janelinha"
            className="flex h-7 w-7 items-center justify-center rounded-full bg-black/70 text-white transition hover:bg-danger"
          >
            <X className="h-4 w-4" />
          </button>
        </span>
      </div>
      {desk && <ResizeGrip />}
    </div>
  );
}

/** Canto de redimensionar (desktop): mantém 16:9, o main.js mexe na janela. */
function ResizeGrip() {
  const desk = desktopPip();
  const active = useRef<number | null>(null);
  return (
    <div
      data-no-drag
      title="Arraste pra mudar o tamanho"
      onPointerDown={(e) => {
        if (!desk || e.button !== 0) return;
        e.stopPropagation();
        active.current = e.pointerId;
        e.currentTarget.setPointerCapture(e.pointerId);
        desk.moveStart("resize");
      }}
      onPointerUp={(e) => {
        if (active.current !== e.pointerId) return;
        active.current = null;
        desk?.moveEnd();
      }}
      onPointerCancel={() => {
        if (active.current === null) return;
        active.current = null;
        desk?.moveEnd();
      }}
      className="absolute bottom-0 right-0 z-40 h-5 w-5 cursor-nwse-resize opacity-0 transition-opacity group-hover/pip:opacity-100"
    >
      <svg viewBox="0 0 20 20" className="h-full w-full text-white/80">
        <path d="M18 8 8 18M18 13l-5 5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
    </div>
  );
}
