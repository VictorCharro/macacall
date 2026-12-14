"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRoomContext } from "@livekit/components-react";
import { ConnectionState, RoomEvent, type RemoteParticipant } from "livekit-client";

/**
 * Estado do Cinema integrado, sincronizado por data packets do LiveKit na
 * própria sala da call (sem banco, sem servidor). Quem controla manda o
 * estado completo; todo mundo aplica no seu <video> (CinemaPlayer).
 *
 *  - `state`: mudança de controle (play/pause/seek/trocar/encerrar).
 *  - heartbeat do host a cada 4 s enquanto toca: corrige deriva.
 *  - `hello`: quem entra pede o estado; o host responde.
 *  - host saiu: o menor identity que sobrou assume.
 *
 * `updatedAt` é o relógio UTC de quem mandou: serve pra compensar a latência
 * (limitada a 3 s, porque relógio de PC pode estar torto).
 */
export interface CinemaState {
  active: boolean;
  mediaType: "movie" | "series";
  imdbId: string;
  title: string;
  poster?: string;
  /** Série: temporada/episódio (só pra mostrar o título). */
  season?: number;
  episode?: number;
  streamUrl: string;
  subtitles: Array<{ lang: string; url: string }>;
  isPlaying: boolean;
  currentTime: number;
  updatedAt: number;
  hostIdentity: string;
  allowEveryoneControl: boolean;
}

export type CinemaStart = Pick<
  CinemaState,
  "mediaType" | "imdbId" | "title" | "poster" | "season" | "episode" | "streamUrl" | "subtitles"
>;

export type CinemaPlayerHandle = { getTime: () => number };

export type CinemaSync = {
  state: CinemaState | null;
  isHost: boolean;
  canControl: boolean;
  start: (init: CinemaStart) => void;
  /** Mexe no estado (play/pause/seek...). Ignorado se você não controla. */
  update: (patch: Partial<Pick<CinemaState, "isPlaying" | "currentTime" | "allowEveryoneControl">>) => void;
  stop: () => void;
  setPlayer: (p: CinemaPlayerHandle | null) => void;
  /** Quem não conseguiu tocar o stream atual. */
  failures: CinemaFailure[];
  /** Avisa a call que o seu player falhou (code) ou voltou a funcionar (null). */
  reportPlayback: (code: number | null) => void;
};

const TOPIC = "mc-cinema";
const HEARTBEAT_MS = 4000;
export const MAX_LATENCY_S = 3;

type Msg = { t: "state"; s: unknown } | { t: "hello" } | { t: "err"; code: number; url: string } | { t: "ok"; url: string };

/** Alguém que não conseguiu tocar o stream atual (aviso pro host trocar). */
export type CinemaFailure = { identity: string; name: string; code: number };

const isHttp = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 2000 && /^https?:\/\//i.test(v);
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** Tudo que chega da rede é de outra pessoa: valida e limita. */
export function sanitizeCinemaState(raw: unknown): CinemaState | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.hostIdentity !== "string" || !r.hostIdentity) return null;
  if (r.active !== true) {
    return { ...EMPTY, hostIdentity: r.hostIdentity, active: false };
  }
  if (!isHttp(r.streamUrl)) return null;
  const subtitles = (Array.isArray(r.subtitles) ? r.subtitles : [])
    .slice(0, 20)
    .flatMap((s: unknown) => {
      const o = s as Record<string, unknown> | null;
      return o && isHttp(o.url) ? [{ lang: str(o.lang, 12) || "und", url: o.url }] : [];
    });
  return {
    active: true,
    mediaType: r.mediaType === "series" ? "series" : "movie",
    imdbId: str(r.imdbId, 40),
    title: str(r.title, 140) || "Cinema",
    poster: isHttp(r.poster) ? r.poster : undefined,
    season: typeof r.season === "number" ? num(r.season) : undefined,
    episode: typeof r.episode === "number" ? num(r.episode) : undefined,
    streamUrl: r.streamUrl,
    subtitles,
    isPlaying: r.isPlaying === true,
    currentTime: Math.max(0, num(r.currentTime)),
    updatedAt: num(r.updatedAt) || Date.now(),
    hostIdentity: r.hostIdentity,
    allowEveryoneControl: r.allowEveryoneControl === true,
  };
}

const EMPTY: CinemaState = {
  active: false,
  mediaType: "movie",
  imdbId: "",
  title: "",
  streamUrl: "",
  subtitles: [],
  isPlaying: false,
  currentTime: 0,
  updatedAt: 0,
  hostIdentity: "",
  allowEveryoneControl: true,
};

export function useCinemaSync(): CinemaSync {
  const room = useRoomContext();
  const [state, setState] = useState<CinemaState | null>(null);
  const stateRef = useRef<CinemaState | null>(null);
  const playerRef = useRef<CinemaPlayerHandle | null>(null);

  const [failures, setFailures] = useState<CinemaFailure[]>([]);

  const commit = useCallback((next: CinemaState | null) => {
    // Stream novo (ou cinema encerrado): os avisos de falha do anterior não valem mais.
    if (!next || next.streamUrl !== stateRef.current?.streamUrl) setFailures([]);
    stateRef.current = next;
    setState(next);
  }, []);

  const send = useCallback(
    (msg: Msg) => {
      if (room.state !== ConnectionState.Connected) return;
      room.localParticipant
        .publishData(new TextEncoder().encode(JSON.stringify(msg)), { reliable: true, topic: TOPIC })
        .catch(() => {});
    },
    [room],
  );

  const playerTime = (fallback: number) => playerRef.current?.getTime() ?? fallback;

  const publishState = useCallback(
    (next: CinemaState) => {
      commit(next);
      send({ t: "state", s: next });
    },
    [commit, send],
  );

  const start = useCallback(
    (init: CinemaStart) => {
      const cur = stateRef.current;
      if (cur?.active && cur.hostIdentity !== room.localParticipant.identity && !cur.allowEveryoneControl) return;
      publishState({
        ...EMPTY,
        ...init,
        active: true,
        isPlaying: true,
        currentTime: 0,
        updatedAt: Date.now(),
        hostIdentity: cur?.active ? cur.hostIdentity : room.localParticipant.identity,
        allowEveryoneControl: cur?.active ? cur.allowEveryoneControl : true,
      });
    },
    [publishState, room],
  );

  const update = useCallback<CinemaSync["update"]>(
    (patch) => {
      const cur = stateRef.current;
      if (!cur?.active) return;
      const isHost = cur.hostIdentity === room.localParticipant.identity;
      if (!isHost && !cur.allowEveryoneControl) return;
      const next: CinemaState = {
        ...cur,
        isPlaying: patch.isPlaying ?? cur.isPlaying,
        currentTime: patch.currentTime ?? playerRef.current?.getTime() ?? cur.currentTime,
        updatedAt: Date.now(),
        // Só o host muda quem pode controlar.
        allowEveryoneControl: isHost ? (patch.allowEveryoneControl ?? cur.allowEveryoneControl) : cur.allowEveryoneControl,
      };
      publishState(next);
    },
    [publishState, room],
  );

  const stop = useCallback(() => {
    const cur = stateRef.current;
    if (!cur?.active) return;
    if (cur.hostIdentity !== room.localParticipant.identity && !cur.allowEveryoneControl) return;
    send({ t: "state", s: { ...cur, active: false, isPlaying: false, updatedAt: Date.now() } });
    commit(null);
  }, [commit, room, send]);

  const setPlayer = useCallback((p: CinemaPlayerHandle | null) => {
    playerRef.current = p;
  }, []);

  const reportPlayback = useCallback(
    (code: number | null) => {
      const url = stateRef.current?.streamUrl;
      if (!url) return;
      send(code === null ? { t: "ok", url } : { t: "err", code, url });
    },
    [send],
  );

  // Receber.
  useEffect(() => {
    function hostPresent(cur: CinemaState) {
      return cur.hostIdentity === room.localParticipant.identity || room.remoteParticipants.has(cur.hostIdentity);
    }
    function onData(payload: Uint8Array, participant?: RemoteParticipant, _kind?: unknown, topic?: string) {
      if (topic !== TOPIC || !participant) return;
      let msg: Msg;
      try {
        msg = JSON.parse(new TextDecoder().decode(payload)) as Msg;
      } catch {
        return;
      }
      const cur = stateRef.current;
      if (msg.t === "err" || msg.t === "ok") {
        if (!cur?.active || msg.url !== cur.streamUrl) return;
        const id = participant.identity;
        setFailures((list) => {
          const rest = list.filter((f) => f.identity !== id);
          return msg.t === "err"
            ? [...rest, { identity: id, name: participant.name || "Alguém", code: Number(msg.code) || 0 }]
            : rest;
        });
        return;
      }
      if (msg.t === "hello") {
        if (cur?.active && cur.hostIdentity === room.localParticipant.identity) {
          send({ t: "state", s: { ...cur, currentTime: playerTime(cur.currentTime), updatedAt: Date.now() } });
        }
        return;
      }
      if (msg.t !== "state") return;
      const incoming = sanitizeCinemaState(msg.s);
      if (!incoming) return;
      const sender = participant.identity;
      let next: CinemaState = incoming;

      if (!cur?.active) {
        // Ninguém passando nada: só vale quem se declara host de si mesmo.
        if (incoming.hostIdentity !== sender) return;
      } else if (sender === cur.hostIdentity) {
        next = { ...incoming, hostIdentity: sender };
      } else if (cur.allowEveryoneControl) {
        next = { ...incoming, hostIdentity: cur.hostIdentity, allowEveryoneControl: cur.allowEveryoneControl };
      } else if (!hostPresent(cur) && incoming.hostIdentity === sender) {
        // Eleição: o host sumiu e o novo avisa.
      } else {
        return;
      }
      commit(next.active ? next : null);
    }
    room.on(RoomEvent.DataReceived, onData);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
    };
  }, [room, commit, send]);

  // Entrou: pede o estado pro host. Alguém entrou: o host manda.
  useEffect(() => {
    const hello = () => send({ t: "hello" });
    if (room.state === ConnectionState.Connected) hello();
    room.on(RoomEvent.Connected, hello);
    const onJoin = () => {
      const cur = stateRef.current;
      if (cur?.active && cur.hostIdentity === room.localParticipant.identity) {
        send({ t: "state", s: { ...cur, currentTime: playerTime(cur.currentTime), updatedAt: Date.now() } });
      }
    };
    room.on(RoomEvent.ParticipantConnected, onJoin);
    return () => {
      room.off(RoomEvent.Connected, hello);
      room.off(RoomEvent.ParticipantConnected, onJoin);
    };
  }, [room, send]);

  // Host saiu: o menor identity que sobrou assume.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    function onLeft() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const cur = stateRef.current;
        if (!cur?.active) return;
        const myId = room.localParticipant.identity;
        if (cur.hostIdentity === myId || room.remoteParticipants.has(cur.hostIdentity)) return;
        const lowest = [myId, ...room.remoteParticipants.keys()].sort()[0];
        if (lowest !== myId) return;
        publishState({
          ...cur,
          hostIdentity: myId,
          currentTime: playerTime(cur.currentTime),
          updatedAt: Date.now(),
        });
      }, 1500);
    }
    room.on(RoomEvent.ParticipantDisconnected, onLeft);
    return () => {
      clearTimeout(timer);
      room.off(RoomEvent.ParticipantDisconnected, onLeft);
    };
  }, [room, publishState]);

  // Heartbeat do host.
  const hosting = Boolean(state?.active && state.isPlaying && state.hostIdentity === room.localParticipant.identity);
  useEffect(() => {
    if (!hosting) return;
    const id = setInterval(() => {
      const cur = stateRef.current;
      if (!cur?.active || !cur.isPlaying) return;
      // Só atualiza a ref (sem re-render): o host não precisa se corrigir.
      const next = { ...cur, currentTime: playerTime(cur.currentTime), updatedAt: Date.now() };
      stateRef.current = next;
      send({ t: "state", s: next });
    }, HEARTBEAT_MS);
    return () => clearInterval(id);
  }, [hosting, send]);

  const myId = room.localParticipant.identity;
  const isHost = Boolean(state?.active && state.hostIdentity === myId);
  const canControl = Boolean(state?.active && (isHost || state.allowEveryoneControl));

  return { state, isHost, canControl, start, update, stop, setPlayer, failures, reportPlayback };
}
