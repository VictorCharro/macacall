"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Film, Maximize, MonitorPlay, Pause, Play, Square, Users, Volume2, VolumeX, X } from "lucide-react";
import { useRoomContext } from "@livekit/components-react";
import { useCinema } from "@/components/CinemaProvider";
import { BIG_JUMP_S, MAX_LATENCY_S, SEEK_COOLDOWN_MS } from "@/hooks/useCinemaSync";
import { loadYouTubeApi, YT_STATE, youtubeIdFromStream, type YTPlayer } from "@/lib/youtube";

function fmt(t: number) {
  if (!Number.isFinite(t) || t < 0) t = 0;
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = Math.floor(t % 60);
  const mm = h ? String(m).padStart(2, "0") : String(m);
  return `${h ? `${h}:` : ""}${mm}:${String(s).padStart(2, "0")}`;
}

/**
 * Cinema com YouTube: cada pessoa toca o vídeo no player oficial do YouTube,
 * no próprio PC (qualidade cheia, nada passa pela call), e o estado
 * compartilhado do cinema (useCinemaSync) manda play/pause/posição. Volume é
 * só seu. Mesma regra de controle do cinema: quem criou, ou todos se liberado.
 */
/** Volume inicial do YouTube no Cinema (100 ficava alto demais; pedido do dono). */
const START_VOLUME = 20;

function hideCaptions(p: YTPlayer | null) {
  try {
    p?.unloadModule?.("captions");
    p?.unloadModule?.("cc");
  } catch {
    // versão do player sem esses módulos
  }
}

export function YouTubeCinemaPlayer({ onOpenPicker }: { onOpenPicker: () => void }) {
  const { state: s, isHost, canControl, update, stop, setPlayer, syncError } = useCinema();
  const room = useRoomContext();
  const wrapRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<YTPlayer | null>(null);
  const lastSeekRef = useRef(0);
  const syncedRef = useRef(false);
  const syncRef = useRef<() => void>(() => {});
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [buffering, setBuffering] = useState(true);
  const [blocked, setBlocked] = useState(false);
  const [cur, setCur] = useState(0);
  const [dur, setDur] = useState(0);
  const [seek, setSeek] = useState<number | null>(null);
  const [volume, setVolume] = useState(START_VOLUME);
  const [muted, setMuted] = useState(false);
  const [hiddenSync, setHiddenSync] = useState<string | null>(null);
  // O navegador deixou tocar, mas sem som (autoplay mudo), ou o YouTube
  // lembrou um mudo/volume antigo dessa pessoa: precisa de um clique.
  const [soundBlocked, setSoundBlocked] = useState(false);
  // Mouse parado em cima do vídeo tocando: some o cursor e os controles,
  // igual player de filme. Mexeu, volta.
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
  const videoId = youtubeIdFromStream(s?.streamUrl);

  useEffect(() => {
    // Até o primeiro sync o player está no 0 (carregando): sem valor, o host
    // manda o tempo da sala em vez de puxar todo mundo pro início.
    setPlayer({ getTime: () => (syncedRef.current ? playerRef.current?.getCurrentTime() : undefined) });
    return () => setPlayer(null);
  }, [setPlayer]);

  // Fim do vídeo: o host pausa pra todos (refs pra não recriar o player).
  const isHostRef = useRef(isHost);
  const updateRef = useRef(update);
  useEffect(() => {
    isHostRef.current = isHost;
    updateRef.current = update;
  }, [isHost, update]);

  // Cria o player oficial do YouTube (o pai remonta ao trocar de vídeo).
  useEffect(() => {
    const el = hostRef.current;
    if (!el || !videoId) return;
    let cancelled = false;
    let player: YTPlayer | null = null;
    const mount = document.createElement("div");
    el.appendChild(mount);
    loadYouTubeApi()
      .then((YT) => {
        if (cancelled) return;
        player = new YT.Player(mount, {
          videoId,
          width: "100%",
          height: "100%",
          playerVars: {
            controls: 0,
            disablekb: 1,
            rel: 0,
            playsinline: 1,
            modestbranding: 1,
            iv_load_policy: 3,
            // Sem legenda (vinha em inglês ligada pra alguns).
            cc_load_policy: 0,
            origin: window.location.origin,
          },
          events: {
            onReady: () => {
              if (cancelled) return;
              playerRef.current = player;
              hideCaptions(player);
              // Começa no volume da nossa barra, não no que o YouTube
              // lembrou dessa pessoa (podia estar mudo ou em 0).
              player?.unMute();
              player?.setVolume(START_VOLUME);
              setDur(player?.getDuration() ?? 0);
              setReady(true);
              setBuffering(false);
            },
            onStateChange: (e) => {
              if (e.data === YT_STATE.BUFFERING) setBuffering(true);
              if (e.data === YT_STATE.PLAYING) {
                setBuffering(false);
                setBlocked(false);
                hideCaptions(player);
                setDur(player?.getDuration() ?? 0);
                // Voltou a tocar depois de carregar: acerta com a sala.
                syncRef.current();
              }
              if (e.data === YT_STATE.PAUSED || e.data === YT_STATE.CUED) setBuffering(false);
              if (e.data === YT_STATE.ENDED && isHostRef.current) updateRef.current({ isPlaying: false });
            },
            onError: (e) => {
              setFailed(
                e.data === 101 || e.data === 150
                  ? "O dono desse vídeo não deixa ele tocar fora do YouTube."
                  : "Esse vídeo não carregou. Confere o link.",
              );
            },
          },
        });
      })
      .catch(() => setFailed("Não deu pra carregar o player do YouTube."));
    return () => {
      cancelled = true;
      playerRef.current = null;
      try {
        player?.destroy();
      } catch {
        // já foi
      }
      mount.remove();
    };
  }, [videoId]);

  // Relógio da barra (o player do YouTube não avisa o tempo sozinho). Também
  // vê se o vídeo está tocando mudo sem a pessoa ter mutado.
  useEffect(() => {
    if (!ready) return;
    const id = setInterval(() => {
      const p = playerRef.current;
      if (!p) return;
      if (seek === null) setCur(p.getCurrentTime());
      const d = p.getDuration();
      if (d) setDur(d);
      const playing = p.getPlayerState() === YT_STATE.PLAYING;
      setSoundBlocked(playing && !muted && volume > 0 && p.isMuted());
    }, 500);
    return () => clearInterval(id);
  }, [ready, seek, muted, volume]);

  const enableSound = () => {
    const p = playerRef.current;
    if (!p) return;
    p.unMute();
    p.setVolume(volume || START_VOLUME);
    if (!volume) setVolume(START_VOLUME);
    setMuted(false);
    setSoundBlocked(false);
  };

  // Aplica o estado compartilhado no player.
  const sync = useCallback(() => {
    const p = playerRef.current;
    if (!p || !s || !ready) return;
    syncedRef.current = true;
    const latency = s.isPlaying ? Math.min(Math.max((Date.now() - s.updatedAt) / 1000, 0), MAX_LATENCY_S) : 0;
    const target = s.currentTime + latency;
    const st = p.getPlayerState();
    // O YouTube não aceita velocidade 1,05x: com deriva, só pula. Mas não
    // enquanto carrega (ou logo depois de pular): pular de novo recomeça o
    // carregamento, num loop. Pausado ou cena nova: aplica já.
    const drift = Math.abs(target - p.getCurrentTime());
    const cooling = Date.now() - lastSeekRef.current < SEEK_COOLDOWN_MS;
    const hold = s.isPlaying && (st === YT_STATE.BUFFERING || cooling) && drift < BIG_JUMP_S;
    if (drift > (s.isPlaying ? 1.5 : 0.4) && !hold) {
      p.seekTo(target, true);
      lastSeekRef.current = Date.now();
    }
    if (s.isPlaying && st !== YT_STATE.PLAYING && st !== YT_STATE.BUFFERING) {
      p.playVideo();
      // Navegador bloqueou o play automático (precisa de um clique).
      setTimeout(() => {
        const now = playerRef.current?.getPlayerState();
        if (now !== YT_STATE.PLAYING && now !== YT_STATE.BUFFERING) setBlocked(true);
      }, 2500);
    } else if (!s.isPlaying && st === YT_STATE.PLAYING) {
      p.pauseVideo();
    }
  }, [s, ready]);

  useEffect(() => {
    sync();
    syncRef.current = sync;
  }, [sync]);

  if (!s?.active || !videoId) return null;
  const hideUi = idle && s.isPlaying && !blocked && !soundBlocked;
  const host = room.getParticipantByIdentity(s.hostIdentity);
  const hostName = isHost ? "você" : host?.name || "o host";
  const shown = seek ?? cur;
  const btn =
    "flex h-8 w-8 items-center justify-center rounded-full text-white/90 transition hover:bg-white/20 disabled:opacity-40 disabled:hover:bg-transparent";

  return (
    <div
      ref={wrapRef}
      onMouseMove={wakeUp}
      onMouseDown={wakeUp}
      className={`group relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl bg-black ${hideUi ? "cursor-none" : ""}`}
    >
      {/* O iframe não recebe clique: os controles são os nossos (sincronizados). */}
      <div ref={hostRef} className="pointer-events-none min-h-0 flex-1 [&>iframe]:h-full [&>iframe]:w-full" />

      <div className={`pip-topbar pointer-events-none absolute inset-x-0 top-0 flex items-center gap-2 bg-gradient-to-b from-black/70 to-transparent px-4 py-3 text-sm text-white opacity-0 transition ${hideUi ? "" : "group-hover:opacity-100"}`}>
        <MonitorPlay className="h-4 w-4 text-danger" />
        <span className="truncate font-bold">{s.title}</span>
        <span className="ml-auto flex items-center gap-1 text-xs text-white/70">
          <Users className="h-3.5 w-3.5" />
          {s.allowEveryoneControl ? "Todos controlam" : `Só ${hostName} controla`}
        </span>
      </div>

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
      {(buffering || failed) && !blocked && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <p className="rounded-full bg-black/70 px-4 py-2 text-sm text-white">{failed ?? "Carregando..."}</p>
        </div>
      )}
      {blocked && !failed && (
        <button
          type="button"
          onClick={() => {
            playerRef.current?.playVideo();
            enableSound();
            setBlocked(false);
          }}
          className="absolute inset-0 flex items-center justify-center bg-black/60 text-white"
        >
          <span className="flex items-center gap-2 rounded-full bg-primary px-5 py-3 font-bold">
            <Play className="h-5 w-5" /> Clique pra assistir junto
          </span>
        </button>
      )}

      {soundBlocked && !blocked && !failed && (
        <button
          type="button"
          onClick={enableSound}
          className="absolute inset-x-0 top-1/2 z-10 mx-auto flex w-fit -translate-y-1/2 items-center gap-2 rounded-full bg-primary px-5 py-3 text-sm font-bold text-white shadow-xl"
        >
          <VolumeX className="h-5 w-5" /> O vídeo está sem som aqui. Clique pra ouvir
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
              const p = playerRef.current;
              if (!p) return;
              if (muted) p.unMute();
              else p.mute();
              setMuted(!muted);
            }}
          >
            {muted || volume === 0 ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
          </button>
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={muted ? 0 : volume}
            title="Volume (só pra você)"
            onChange={(e) => {
              const p = playerRef.current;
              const v = Number(e.target.value);
              setVolume(v);
              if (!p) return;
              p.setVolume(v);
              if (muted) {
                p.unMute();
                setMuted(false);
              }
            }}
            className="h-1 w-20 cursor-pointer accent-primary"
          />
          <span className="flex-1" />
          {canControl && (
            <button type="button" className={btn} title="Trocar vídeo" onClick={onOpenPicker}>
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
            <button type="button" className={btn} title="Encerrar" onClick={stop}>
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
