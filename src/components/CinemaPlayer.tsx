"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type Hls from "hls.js";
import {
  AudioLines,
  Captions,
  Clapperboard,
  Film,
  Maximize,
  Pause,
  Play,
  Square,
  Users,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useRoomContext } from "@livekit/components-react";
import { useCinema } from "@/components/CinemaProvider";
import { BIG_JUMP_S, MAX_LATENCY_S, SEEK_COOLDOWN_MS } from "@/hooks/useCinemaSync";
import { fetchText, langLabel, toVtt } from "@/lib/stremio";
import { markEnded, markStreamFailed } from "@/lib/cinemaRecent";

type AudioOpt = { id: string; label: string };

function setNativeAudio(v: HTMLVideoElement | null, id: string) {
  const list = (v as unknown as { audioTracks?: { length: number; [i: number]: { enabled: boolean } } } | null)
    ?.audioTracks;
  if (list) for (let i = 0; i < list.length; i++) list[i].enabled = String(i) === id;
}

const ERR_TEXT: Record<number, string> = {
  1: "carregamento cancelado",
  2: "erro de rede (link fora do ar ou bloqueado)",
  3: "codec/vídeo corrompido que o navegador não decodifica",
  4: "formato ou link não suportado (ex.: MKV/HEVC, ou o link virou uma página de erro)",
};

function failText(code: number) {
  return code === -1 ? "não carregou a tempo" : (ERR_TEXT[code] ?? "erro desconhecido");
}

/** Volume inicial do Cinema (100% era alto demais; igual ao YouTube do Cinema). */
const START_VOLUME = 0.2;

function fmt(t: number) {
  if (!Number.isFinite(t) || t < 0) t = 0;
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = Math.floor(t % 60);
  const mm = h ? String(m).padStart(2, "0") : String(m);
  return `${h ? `${h}:` : ""}${mm}:${String(s).padStart(2, "0")}`;
}

/**
 * Player do cinema integrado: cada pessoa toca o mesmo link no seu <video> e
 * o estado compartilhado (useCinemaSync) manda play/pause/posição. Volume,
 * legenda e áudio são só seus. Quem controla (host, ou todos se liberado)
 * usa os botões; os outros só assistem.
 */
export function CinemaPlayer({ onOpenPicker, onRetry }: { onOpenPicker: () => void; onRetry: () => void }) {
  const { state: s, isHost, canControl, update, stop, setPlayer, failures, reportPlayback, syncError } = useCinema();
  const room = useRoomContext();
  const wrapRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const reportedRef = useRef(false);
  const lastSeekRef = useRef(0);
  const syncedRef = useRef(false);
  const [ready, setReady] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [buffering, setBuffering] = useState(true);
  const [failed, setFailed] = useState(false);
  const [slow, setSlow] = useState(false);
  const [errCode, setErrCode] = useState<number | null>(null);
  const [cur, setCur] = useState(0);
  const [dur, setDur] = useState(0);
  const [seek, setSeek] = useState<number | null>(null);
  const [volume, setVolume] = useState(START_VOLUME);
  const [muted, setMuted] = useState(false);
  const [subUrl, setSubUrl] = useState<string | null>(null);
  const [audios, setAudios] = useState<AudioOpt[]>([]);
  const [audioId, setAudioId] = useState<string | null>(null);
  const [menu, setMenu] = useState<"sub" | "audio" | null>(null);
  // Avisos vermelhos com X: fechado fica fechado até mudar quem falhou.
  const failSig = failures.map((f) => `${f.identity}:${f.code}`).join("|");
  const [hiddenFail, setHiddenFail] = useState("");
  const [hiddenSync, setHiddenSync] = useState<string | null>(null);
  // Mouse parado em cima do vídeo tocando: some o cursor e os controles,
  // igual ao YouTube do Cinema. Mexeu ou clicou, volta.
  const [idle, setIdle] = useState(false);
  const idleTimer = useRef<number | null>(null);
  const wakeUp = useCallback(() => {
    setIdle(false);
    if (idleTimer.current) window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => setIdle(true), 2500);
  }, []);
  useEffect(
    () => () => {
      if (idleTimer.current) window.clearTimeout(idleTimer.current);
    },
    [],
  );

  const streamUrl = s?.streamUrl ?? "";
  // O pai usa key={streamUrl}: trocar o stream remonta o player (estado zerado).
  const { isHls, badUrl } = useMemo(() => {
    try {
      return { isHls: /\.m3u8$/i.test(new URL(streamUrl).pathname), badUrl: false };
    } catch {
      return { isHls: false, badUrl: true };
    }
  }, [streamUrl]);

  // Começa em 20%. O pai remonta o player a cada stream novo (key), então
  // cada filme/episódio começa em 20% de novo; mudou, vale só pra você.
  useEffect(() => {
    if (videoRef.current) videoRef.current.volume = START_VOLUME;
  }, []);

  useEffect(() => {
    // Até o primeiro sync o <video> está no 0 (carregando): sem valor, o host
    // manda o tempo da sala no heartbeat em vez de puxar todo mundo pro início
    // (trocar o stream no meio do filme, "Tentar de novo").
    setPlayer({ getTime: () => (syncedRef.current ? videoRef.current?.currentTime : undefined) });
    return () => setPlayer(null);
  }, [setPlayer]);

  // Carrega o vídeo (HLS pelo hls.js; o resto direto).
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !streamUrl) return;
    let cancelled = false;
    if (badUrl) return;
    if (isHls && !v.canPlayType("application/vnd.apple.mpegurl")) {
      void import("hls.js").then(({ default: HlsLib }) => {
        if (cancelled) return;
        if (!HlsLib.isSupported()) {
          setFailed(true);
          return;
        }
        const hls = new HlsLib({ enableWorker: true });
        hlsRef.current = hls;
        hls.on(HlsLib.Events.MANIFEST_PARSED, () => {
          const list = hls.audioTracks.map((t, i) => ({
            id: String(i),
            label: t.name || t.lang || `Faixa ${i + 1}`,
          }));
          setAudios(list.length > 1 ? list : []);
          setAudioId(String(hls.audioTrack));
        });
        hls.on(HlsLib.Events.ERROR, (_e, data) => {
          if (data.fatal) {
            setFailed(true);
            markStreamFailed(streamUrl);
            reportedRef.current = true;
            reportPlayback(2);
          }
        });
        hls.loadSource(streamUrl);
        hls.attachMedia(v);
      });
    } else {
      v.src = streamUrl;
    }
    return () => {
      cancelled = true;
      hlsRef.current?.destroy();
      hlsRef.current = null;
      v.removeAttribute("src");
      v.load();
    };
  }, [streamUrl, isHls, badUrl]);

  // Link que não carrega nem dá erro: avisa em vez de girar pra sempre.
  useEffect(() => {
    if (ready) return;
    const id = setTimeout(() => {
      setSlow(true);
      markStreamFailed(streamUrl);
      reportedRef.current = true;
      reportPlayback(-1);
    }, 15_000);
    return () => clearTimeout(id);
  }, [ready, streamUrl, reportPlayback]);

  // Aplica o estado compartilhado no <video>.
  const sync = useCallback(() => {
    const v = videoRef.current;
    if (!v || !s || !ready) return;
    const latency = s.isPlaying ? Math.min(Math.max((Date.now() - s.updatedAt) / 1000, 0), MAX_LATENCY_S) : 0;
    const target = s.currentTime + latency;
    const drift = target - v.currentTime;
    // Carregando (ou acabou de pular): pular de novo só recomeça o
    // carregamento, num loop. Espera tocar; o próximo heartbeat acerta.
    // Pausado ou atraso muito grande (alguém pulou pra outra cena): aplica já.
    const loading = v.seeking || v.readyState < 3;
    const cooling = Date.now() - lastSeekRef.current < SEEK_COOLDOWN_MS;
    const hold = s.isPlaying && (loading || cooling) && Math.abs(drift) < BIG_JUMP_S;
    if (Math.abs(drift) > (s.isPlaying ? 1.2 : 0.3) && !hold) {
      v.currentTime = target;
      v.playbackRate = 1;
      lastSeekRef.current = Date.now();
    } else if (loading) {
      v.playbackRate = 1;
    } else {
      // Deriva pequena: acelera/desacelera um tiquinho em vez de pular.
      v.playbackRate = s.isPlaying && Math.abs(drift) > 0.25 ? (drift > 0 ? 1.05 : 0.95) : 1;
    }
    syncedRef.current = true;
    if (s.isPlaying && v.paused) {
      v.play().then(() => setBlocked(false)).catch(() => setBlocked(true));
    } else if (!s.isPlaying && !v.paused) {
      v.pause();
    }
  }, [s, ready]);

  useEffect(() => {
    sync();
  }, [sync]);

  // Legenda local (só sua): baixa, converte pra VTT e liga no <video>.
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !subUrl) return;
    let cancelled = false;
    let blobUrl = "";
    let track: HTMLTrackElement | null = null;
    fetchText(subUrl)
      .then((txt) => {
        if (cancelled) return;
        blobUrl = URL.createObjectURL(new Blob([toVtt(txt)], { type: "text/vtt" }));
        track = document.createElement("track");
        track.kind = "subtitles";
        track.src = blobUrl;
        track.default = true;
        v.appendChild(track);
        track.track.mode = "showing";
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      track?.remove();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [subUrl]);

  function pickAudio(id: string) {
    setAudioId(id);
    setMenu(null);
    if (hlsRef.current) {
      hlsRef.current.audioTrack = Number(id);
      return;
    }
    setNativeAudio(videoRef.current, id);
  }

  function onMeta() {
    const v = videoRef.current;
    if (!v) return;
    setDur(v.duration);
    setReady(true);
    if (reportedRef.current) {
      reportedRef.current = false;
      reportPlayback(null);
    }
    setBuffering(false);
    // Áudio nativo com várias faixas (Safari/Chromium com a flag).
    const list = (v as unknown as { audioTracks?: { length: number; [i: number]: { label?: string; language?: string } } })
      .audioTracks;
    if (!hlsRef.current && list && list.length > 1) {
      setAudios(
        Array.from({ length: list.length }, (_, i) => ({
          id: String(i),
          label: list[i].label || list[i].language || `Faixa ${i + 1}`,
        })),
      );
      setAudioId("0");
    }
  }

  if (!s?.active) return null;
  // Não some pausado, com aviso de clique na tela ou com menu aberto.
  const hideUi = idle && s.isPlaying && !blocked && !menu;
  const host = room.getParticipantByIdentity(s.hostIdentity);
  const hostName = isHost ? "você" : (host?.name || "o host");
  const episode = s.mediaType === "series" && s.season !== undefined && s.episode !== undefined
    ? ` · T${s.season} E${s.episode}`
    : "";
  const shown = seek ?? cur;
  const btn = "flex h-8 w-8 items-center justify-center rounded-full text-white/90 transition hover:bg-white/20 disabled:opacity-40 disabled:hover:bg-transparent";

  return (
    <div
      ref={wrapRef}
      onMouseMove={wakeUp}
      onMouseDown={wakeUp}
      className={`group relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl bg-black ${hideUi ? "cursor-none" : ""}`}
      onPointerLeave={() => setMenu(null)}
    >
      <video
        ref={videoRef}
        className="cinema-video min-h-0 flex-1 bg-black object-contain"
        playsInline
        preload="auto"
        onLoadedMetadata={onMeta}
        onDurationChange={(e) => setDur(e.currentTarget.duration)}
        onTimeUpdate={(e) => seek === null && setCur(e.currentTarget.currentTime)}
        onWaiting={() => setBuffering(true)}
        onPlaying={() => {
          setBuffering(false);
          setBlocked(false);
          // Voltou a tocar depois de carregar: acerta com a sala.
          sync();
        }}
        onCanPlay={() => setBuffering(false)}
        onError={(e) => {
          const code = e.currentTarget.error?.code ?? 0;
          setErrCode(code);
          setFailed(true);
          markStreamFailed(streamUrl);
          reportedRef.current = true;
          reportPlayback(code);
        }}
        onEnded={() => {
          // Da próxima vez o "Continuar" já sugere o próximo episódio.
          markEnded(s.imdbId, s.season, s.episode);
          if (isHost) update({ isPlaying: false });
        }}
        muted={muted}
        onVolumeChange={(e) => {
          setVolume(e.currentTarget.volume);
          setMuted(e.currentTarget.muted);
        }}
      />

      <div className={`pip-topbar pointer-events-none absolute inset-x-0 top-0 flex items-center gap-2 bg-gradient-to-b from-black/70 to-transparent px-4 py-3 text-sm text-white opacity-0 transition ${hideUi ? "" : "group-hover:opacity-100"}`}>
        <Clapperboard className="h-4 w-4 text-secondary" />
        <span className="truncate font-bold">
          {s.title}
          {episode}
        </span>
        <span className="ml-auto flex items-center gap-1 text-xs text-white/70">
          <Users className="h-3.5 w-3.5" />
          {s.allowEveryoneControl ? "Todos controlam" : `Só ${hostName} controla`}
        </span>
      </div>

      {canControl && failures.length > 0 && failSig !== hiddenFail && (
        <div className="absolute inset-x-0 top-0 z-10 flex items-center gap-3 bg-danger/90 px-4 py-2 text-xs text-white">
          <span className="min-w-0 flex-1">
            {failures.map((f) => f.name).join(", ")}{" "}
            {failures.length > 1 ? "não conseguiram" : "não conseguiu"} tocar esse link
            {failures.length === 1 ? ` (${failText(failures[0].code)})` : ""}.
          </span>
          <button type="button" onClick={onOpenPicker} className="shrink-0 rounded-full bg-white/20 px-3 py-1 font-bold hover:bg-white/30">
            Trocar stream
          </button>
          <button
            type="button"
            onClick={() => setHiddenFail(failSig)}
            title="Fechar aviso"
            aria-label="Fechar aviso"
            className="shrink-0 rounded-full p-1 hover:bg-white/20"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {syncError && canControl && syncError !== hiddenSync && (
        <div className="absolute inset-x-0 bottom-16 z-10 mx-auto flex w-fit items-center gap-2 rounded-full bg-danger/90 py-1.5 pl-4 pr-1.5 text-xs font-bold text-white">
          {syncError}
          <button
            type="button"
            onClick={() => setHiddenSync(syncError)}
            title="Fechar aviso"
            aria-label="Fechar aviso"
            className="shrink-0 rounded-full p-1 hover:bg-white/20"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {(buffering || failed || badUrl) && !blocked && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <p className="rounded-full bg-black/70 px-4 py-2 text-sm text-white">
            {failed || badUrl
              ? `Esse link não tocou: ${ERR_TEXT[errCode ?? 0] ?? "erro desconhecido"}. Troque o stream.`
              : slow && !ready
                ? "Esse link não carregou (demorando demais). Pode estar fora do ar ou não tocar no navegador: troque o stream."
                : "Carregando..."}
          </p>
          {(failed || slow) && (
            <button
              type="button"
              onClick={onRetry}
              className="pointer-events-auto ml-2 rounded-full bg-primary px-4 py-2 text-sm font-bold text-white"
            >
              Tentar de novo
            </button>
          )}
          {(failed || slow || badUrl) && canControl && (
            // Volta direto na lista de streams desse filme/episódio (sem buscar de novo).
            <button
              type="button"
              onClick={onOpenPicker}
              className="pointer-events-auto ml-2 rounded-full bg-white/20 px-4 py-2 text-sm font-bold text-white hover:bg-white/30"
            >
              Trocar stream
            </button>
          )}
        </div>
      )}
      {blocked && (
        <button
          type="button"
          onClick={() => {
            void videoRef.current?.play();
            setBlocked(false);
          }}
          className="absolute inset-0 flex items-center justify-center bg-black/60 text-white"
        >
          <span className="flex items-center gap-2 rounded-full bg-primary px-5 py-3 font-bold">
            <Play className="h-5 w-5" /> Clique pra assistir junto
          </span>
        </button>
      )}

      <div
        className={`absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-4 pb-3 pt-8 opacity-0 transition ${
          hideUi ? "pointer-events-none" : "focus-within:opacity-100 group-hover:opacity-100"
        }`}
      >
        <input
          type="range"
          min={0}
          max={dur || 0}
          step={0.5}
          value={Math.min(shown, dur || 0)}
          disabled={!canControl || !ready}
          title={canControl ? "Pular" : `Só ${hostName} controla`}
          onChange={(e) => setSeek(Number(e.target.value))}
          onPointerUp={() => {
            if (seek !== null) update({ currentTime: seek });
            setSeek(null);
          }}
          onKeyUp={() => {
            if (seek !== null) update({ currentTime: seek });
            setSeek(null);
          }}
          className="mb-1 h-1 w-full cursor-pointer accent-primary disabled:cursor-not-allowed"
        />
        <div className="flex items-center gap-1">
          <button
            type="button"
            className={btn}
            disabled={!canControl}
            title={canControl ? (s.isPlaying ? "Pausar" : "Tocar") : `Só ${hostName} controla`}
            onClick={() => update({ isPlaying: !s.isPlaying })}
          >
            {s.isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
          </button>
          <span className="px-2 text-xs tabular-nums text-white/80">
            {fmt(shown)} / {fmt(dur)}
          </span>
          <button
            type="button"
            className={btn}
            title={muted ? "Ativar som" : "Silenciar (só pra você)"}
            onClick={() => {
              const v = videoRef.current;
              if (!v) return;
              if (muted || volume === 0) {
                // Desmutar com a barra em 0 volta pros 20% (senão seguia mudo).
                if (v.volume === 0) v.volume = START_VOLUME;
                v.muted = false;
              } else v.muted = true;
            }}
          >
            {muted || volume === 0 ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={muted ? 0 : volume}
            title="Volume (só pra você)"
            onChange={(e) => {
              const v = videoRef.current;
              if (!v) return;
              v.volume = Number(e.target.value);
              v.muted = false;
            }}
            className="h-1 w-20 cursor-pointer accent-primary"
          />
          <span className="flex-1" />

          <div className="relative">
            <button
              type="button"
              className={btn}
              title="Legenda (só pra você)"
              onClick={() => setMenu(menu === "sub" ? null : "sub")}
            >
              <Captions className={`h-4 w-4 ${subUrl ? "text-secondary" : ""}`} />
            </button>
            {menu === "sub" && (
              <Menu>
                <MenuItem active={!subUrl} onClick={() => (setSubUrl(null), setMenu(null))}>
                  Desligada
                </MenuItem>
                {s.subtitles.map((t, i) => (
                  <MenuItem
                    key={t.url}
                    active={subUrl === t.url}
                    onClick={() => (setSubUrl(t.url), setMenu(null))}
                  >
                    {langLabel(t.lang)} {i + 1}
                  </MenuItem>
                ))}
                {s.subtitles.length === 0 && (
                  <p className="px-3 py-2 text-xs text-white/60">Nenhuma legenda nesse filme.</p>
                )}
              </Menu>
            )}
          </div>
          {audios.length > 1 && (
            <div className="relative">
              <button
                type="button"
                className={btn}
                title="Áudio (só pra você)"
                onClick={() => setMenu(menu === "audio" ? null : "audio")}
              >
                <AudioLines className="h-4 w-4" />
              </button>
              {menu === "audio" && (
                <Menu>
                  {audios.map((a) => (
                    <MenuItem key={a.id} active={audioId === a.id} onClick={() => pickAudio(a.id)}>
                      {a.label}
                    </MenuItem>
                  ))}
                </Menu>
              )}
            </div>
          )}

          {canControl && (
            <button type="button" className={btn} title="Trocar filme/episódio" onClick={onOpenPicker}>
              <Film className="h-4 w-4" />
            </button>
          )}
          {isHost && (
            <button
              type="button"
              className={btn}
              title={s.allowEveryoneControl ? "Só eu controlo" : "Liberar controle pra todos"}
              onClick={() => update({ allowEveryoneControl: !s.allowEveryoneControl })}
            >
              <Users className={`h-4 w-4 ${s.allowEveryoneControl ? "text-secondary" : ""}`} />
            </button>
          )}
          {canControl && (
            <button type="button" className={btn} title="Encerrar cinema" onClick={stop}>
              <Square className="h-4 w-4 text-danger" />
            </button>
          )}
          <button
            type="button"
            className={btn}
            title="Tela cheia"
            onClick={() => {
              if (document.fullscreenElement) void document.exitFullscreen();
              else void wrapRef.current?.requestFullscreen();
            }}
          >
            <Maximize className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}

function Menu({ children }: { children: React.ReactNode }) {
  return (
    <div className="absolute bottom-10 right-0 z-10 max-h-56 w-44 overflow-y-auto rounded-xl border border-white/10 bg-black/90 py-1 shadow-xl">
      {children}
    </div>
  );
}

function MenuItem({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`block w-full truncate px-3 py-1.5 text-left text-xs transition hover:bg-white/10 ${
        active ? "font-bold text-secondary" : "text-white/90"
      }`}
    >
      {children}
    </button>
  );
}
