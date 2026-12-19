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
 *  - `hello`: quem entra pede o estado; o host responde. Se quem pede é o
 *    próprio host (caiu e reconectou, perdeu o estado), quem está assistindo
 *    devolve o filme e o controle pra ele.
 *  - host saiu: o menor identity que sobrou assume; quando quem criou
 *    (`ownerIdentity`) volta, o controle volta pra ele.
 *
 * `updatedAt` é sempre do relógio LOCAL: ao receber, troca pelo horário de
 * chegada (menos uma latência estimada). Assim relógio torto de outro PC não
 * faz o vídeo pular a cada heartbeat.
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
  /** Série: id do episódio no Stremio (`tt123:1:2`), pra voltar direto nele. */
  episodeId?: string;
  streamUrl: string;
  subtitles: Array<{ lang: string; url: string }>;
  isPlaying: boolean;
  currentTime: number;
  updatedAt: number;
  hostIdentity: string;
  /** Quem criou: recupera o controle quando volta. */
  ownerIdentity?: string;
  allowEveryoneControl: boolean;
}

export type CinemaStart = Pick<
  CinemaState,
  "mediaType" | "imdbId" | "title" | "poster" | "season" | "episode" | "episodeId" | "streamUrl" | "subtitles"
>;

/** `getTime` sem valor = o player ainda não carregou (usa o tempo da sala). */
export type CinemaPlayerHandle = { getTime: () => number | undefined };

export type CinemaSync = {
  state: CinemaState | null;
  isHost: boolean;
  canControl: boolean;
  /** `startAt`: começa desse ponto (segundos), ex.: trocar o stream no meio do filme. */
  start: (init: CinemaStart, startAt?: number) => void;
  /** Mexe no estado (play/pause/seek...). Ignorado se você não controla. */
  update: (patch: Partial<Pick<CinemaState, "isPlaying" | "currentTime" | "allowEveryoneControl">>) => void;
  stop: () => void;
  setPlayer: (p: CinemaPlayerHandle | null) => void;
  /** Quem não conseguiu tocar o stream atual. */
  failures: CinemaFailure[];
  /** Avisa a call que o seu player falhou (code) ou voltou a funcionar (null). */
  reportPlayback: (code: number | null) => void;
  /** O estado não chegou nos outros (pacote recusado). */
  syncError: string | null;
};

/** Quantos Cinemas independentes cabem na mesma call (cada um é uma tela). */
export const CINEMA_SLOTS = 2;
/** Tópico de cada Cinema: o primeiro mantém o nome antigo. */
export const cinemaTopic = (slot: number) => (slot === 0 ? "mc-cinema" : `mc-cinema-${slot + 1}`);
const HEARTBEAT_MS = 4000;
export const MAX_LATENCY_S = 3;
/** Depois de pular o vídeo, espera isso antes de pular de novo (deixa carregar). */
export const SEEK_COOLDOWN_MS = 6000;
/** Diferença que sempre pula na hora (alguém mudou de cena). */
export const BIG_JUMP_S = 8;
/** Latência média estimada de um pacote (ms), somada ao horário de chegada. */
const NET_DELAY_MS = 150;
/** Limite de um pacote confiável do LiveKit é 15 KiB: fica com folga. */
const MAX_PACKET_BYTES = 14_000;

/** Tempo atual da sala calculado pelo estado (sem olhar o player). */
export function roomTime(s: CinemaState, now = Date.now()) {
  return s.isPlaying ? s.currentTime + Math.min(Math.max((now - s.updatedAt) / 1000, 0), MAX_LATENCY_S * 4) : s.currentTime;
}

/** Corta legendas até o estado caber num pacote. */
function encodeState(s: CinemaState): Uint8Array<ArrayBuffer> | null {
  const enc = new TextEncoder();
  let subs = s.subtitles;
  for (;;) {
    const bytes = enc.encode(JSON.stringify({ t: "state", s: { ...s, subtitles: subs } }));
    if (bytes.length <= MAX_PACKET_BYTES) return bytes;
    if (!subs.length) return null;
    subs = subs.slice(0, Math.floor(subs.length / 2));
  }
}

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
    episodeId: typeof r.episodeId === "string" && r.episodeId ? r.episodeId.slice(0, 120) : undefined,
    streamUrl: r.streamUrl,
    subtitles,
    isPlaying: r.isPlaying === true,
    currentTime: Math.max(0, num(r.currentTime)),
    updatedAt: num(r.updatedAt) || Date.now(),
    hostIdentity: r.hostIdentity,
    ownerIdentity: typeof r.ownerIdentity === "string" && r.ownerIdentity ? r.ownerIdentity.slice(0, 80) : undefined,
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

/**
 * Um Cinema da call. Cada `slot` tem seu próprio tópico, estado, dono,
 * heartbeat e avisos: nada de um mexe no outro (pausar o Cinema 1 não pausa o 2).
 */
export function useCinemaSync(slot = 0): CinemaSync {
  const TOPIC = cinemaTopic(slot);
  const room = useRoomContext();
  const [state, setState] = useState<CinemaState | null>(null);
  const stateRef = useRef<CinemaState | null>(null);
  const playerRef = useRef<CinemaPlayerHandle | null>(null);

  const [failures, setFailures] = useState<CinemaFailure[]>([]);
  const [syncError, setSyncError] = useState<string | null>(null);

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
    [room, TOPIC],
  );

  const playerTime = (fallback: number) => playerRef.current?.getTime() ?? fallback;

  /** Manda o estado (cortando legendas se precisar); tenta de novo uma vez se falhar. */
  const sendState = useCallback(
    (next: CinemaState) => {
      if (room.state !== ConnectionState.Connected) return;
      const bytes = encodeState(next);
      if (!bytes) {
        setSyncError("Esse link é grande demais pra mandar pros outros. Tenta outro.");
        return;
      }
      const go = () => room.localParticipant.publishData(bytes, { reliable: true, topic: TOPIC });
      go()
        .then(() => setSyncError(null))
        .catch(() => {
          setTimeout(() => {
            if (room.state !== ConnectionState.Connected) return;
            go()
              .then(() => setSyncError(null))
              .catch(() => setSyncError("Não deu pra sincronizar com os outros. Tenta de novo."));
          }, 1000);
        });
    },
    [room, TOPIC],
  );

  /** Estado atual com o tempo do seu player (quem está tocando de fato). */
  const snapshot = (cur: CinemaState): CinemaState => ({
    ...cur,
    currentTime: cur.isPlaying ? playerTime(roomTime(cur)) : cur.currentTime,
    updatedAt: Date.now(),
  });

  const publishState = useCallback(
    (next: CinemaState) => {
      commit(next);
      sendState(next);
    },
    [commit, sendState],
  );

  const start = useCallback(
    (init: CinemaStart, startAt?: number) => {
      const cur = stateRef.current;
      if (cur?.active && cur.hostIdentity !== room.localParticipant.identity && !cur.allowEveryoneControl) return;
      publishState({
        ...EMPTY,
        ...init,
        active: true,
        isPlaying: true,
        currentTime: startAt && Number.isFinite(startAt) && startAt > 0 ? startAt : 0,
        updatedAt: Date.now(),
        hostIdentity: cur?.active ? cur.hostIdentity : room.localParticipant.identity,
        ownerIdentity: cur?.active ? (cur.ownerIdentity ?? cur.hostIdentity) : room.localParticipant.identity,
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
      // Play/pause sem tempo: o host usa o próprio player (é a referência);
      // os outros usam o tempo da sala, pra quem está atrasado não puxar
      // todo mundo pra trás.
      const time = patch.currentTime ?? (isHost ? playerTime(roomTime(cur)) : roomTime(cur));
      const next: CinemaState = {
        ...cur,
        isPlaying: patch.isPlaying ?? cur.isPlaying,
        currentTime: time,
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
    sendState({ ...cur, active: false, isPlaying: false, updatedAt: Date.now() });
    commit(null);
  }, [commit, room, sendState]);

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
      const myId = room.localParticipant.identity;
      if (msg.t === "hello") {
        if (!cur?.active) return;
        const asker = participant.identity;
        if (cur.hostIdentity === myId) {
          // Quem criou voltou: devolve o controle pra ele.
          const back = cur.ownerIdentity && asker === cur.ownerIdentity && asker !== myId;
          const snap = snapshot(cur);
          if (back) publishState({ ...snap, hostIdentity: asker });
          else sendState(snap);
        } else if (asker === cur.hostIdentity || asker === cur.ownerIdentity) {
          // O host caiu e voltou sem estado: quem está assistindo devolve.
          // Vários podem responder; o estado é o mesmo, então tanto faz.
          sendState({ ...snapshot(cur), hostIdentity: asker });
        }
        return;
      }
      if (msg.t !== "state") return;
      const incoming = sanitizeCinemaState(msg.s);
      if (!incoming) return;
      const sender = participant.identity;
      // Relógio local: horário de chegada menos a latência estimada.
      let next: CinemaState = { ...incoming, updatedAt: Date.now() - NET_DELAY_MS };

      if (!cur?.active) {
        // Ninguém passando nada: vale quem se declara host, ou quem devolve
        // o filme pra mim (eu era o host e caí).
        if (incoming.hostIdentity !== sender && incoming.hostIdentity !== myId) return;
      } else if (sender === cur.hostIdentity) {
        // O host pode passar o controle de volta pra quem criou.
        const handBack = incoming.hostIdentity === incoming.ownerIdentity && incoming.hostIdentity !== sender;
        next = { ...next, hostIdentity: handBack ? incoming.hostIdentity : sender };
      } else if (cur.allowEveryoneControl) {
        next = {
          ...next,
          hostIdentity: cur.hostIdentity,
          ownerIdentity: cur.ownerIdentity,
          allowEveryoneControl: cur.allowEveryoneControl,
        };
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
    // snapshot/playerTime leem refs; não precisam recriar o listener.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room, commit, publishState, sendState, TOPIC]);

  // Entrou: pede o estado pro host. Alguém entrou: o host manda.
  useEffect(() => {
    const hello = () => send({ t: "hello" });
    if (room.state === ConnectionState.Connected) hello();
    room.on(RoomEvent.Connected, hello);
    const onJoin = () => {
      const cur = stateRef.current;
      if (cur?.active && cur.hostIdentity === room.localParticipant.identity) sendState(snapshot(cur));
    };
    room.on(RoomEvent.ParticipantConnected, onJoin);
    return () => {
      room.off(RoomEvent.Connected, hello);
      room.off(RoomEvent.ParticipantConnected, onJoin);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room, send, sendState]);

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
        publishState({ ...snapshot(cur), hostIdentity: myId, ownerIdentity: cur.ownerIdentity ?? cur.hostIdentity });
      }, 1500);
    }
    room.on(RoomEvent.ParticipantDisconnected, onLeft);
    return () => {
      clearTimeout(timer);
      room.off(RoomEvent.ParticipantDisconnected, onLeft);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room, publishState]);

  // Heartbeat do host.
  const hosting = Boolean(state?.active && state.isPlaying && state.hostIdentity === room.localParticipant.identity);
  useEffect(() => {
    if (!hosting) return;
    const id = setInterval(() => {
      const cur = stateRef.current;
      if (!cur?.active || !cur.isPlaying) return;
      // O estado do host também anda (não só a ref): se o player dele remontar
      // (alguém entrou e a grade mudou, abriu o "geral", voltou pra call), ele
      // sincroniza com o tempo de agora, não com o do último play/pulo — senão
      // o vídeo dele voltava e o heartbeat seguinte puxava todo mundo junto.
      publishState(snapshot(cur));
    }, HEARTBEAT_MS);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hosting, publishState]);

  const myId = room.localParticipant.identity;
  const isHost = Boolean(state?.active && state.hostIdentity === myId);
  const canControl = Boolean(state?.active && (isHost || state.allowEveryoneControl));

  return { state, isHost, canControl, start, update, stop, setPlayer, failures, reportPlayback, syncError };
}
