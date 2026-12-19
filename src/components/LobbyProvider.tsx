"use client";

import { sessionAvatarSeed } from "@/lib/avatar";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ConnectionState,
  Room,
  RoomEvent,
  type Participant,
  type TextStreamReader,
} from "livekit-client";
import { LOBBY_ROOM } from "@/lib/rooms";
import {
  ATTACHMENT_MAX_BYTES,
  markAttachmentFailed,
  markAttachmentPending,
  storeAttachment,
  type ChatFile,
} from "@/lib/attachments";
import { getIdentity, loadDisplayName } from "@/lib/identity";
import { handlePasswordRejection, passwordHeaders } from "@/lib/serverPassword";
import { cleanGame } from "@/lib/activity";
import { findMentions, mentionsMe, notifyMention, type Mention } from "@/lib/mentions";

/**
 * O "servidor" inteiro sem banco de dados: todo mundo com o site aberto fica
 * conectado numa sala invisível do LiveKit (LOBBY_ROOM), sem áudio/vídeo.
 * Dela saem:
 *  - lista de membros online (participantes da sala);
 *  - quem está em qual canal de voz, mudo, ensurdecido, transmitindo
 *    (atributos que cada um seta no próprio participante);
 *  - chat dos canais de texto (text streams do LiveKit, tópico "mc-chat").
 *
 * Histórico do chat: cada navegador guarda as últimas mensagens no
 * localStorage, e quando alguém entra, quem está online há mais tempo manda
 * o histórico pra ele (tópico "mc-history"). Se todo mundo sair e ninguém
 * tiver o histórico salvo, ele some -- é o preço de não ter banco.
 */

export type ChatMessage = {
  id: string;
  channel: string;
  text: string;
  ts: number;
  from: string;
  name: string;
  /** Arquivo/print anexado (os bytes vão à parte, ver lib/attachments.ts). */
  file?: ChatFile;
  /** Mensagem respondida (cópia curta, caso a original não esteja aqui). */
  replyTo?: ChatReply;
  /** Quando foi editada pela última vez. */
  editedAt?: number;
  /** Apagada: fica como "lápide" pra o histórico dos outros não ressuscitar. */
  deleted?: boolean;
  /** Quem foi marcado com @ (ver lib/mentions.ts). */
  mentions?: Mention[];
  /** Marcou @todos. */
  mentionAll?: boolean;
};

export type ChatReply = { id: string; name: string; from: string; text: string };

/** Extras de uma mensagem nova: anexos e resposta. */
export type SendExtras = { files?: File[]; replyTo?: ChatMessage | null };

export type Member = {
  identity: string;
  name: string;
  isLocal: boolean;
  voice: string | null;
  sharing: boolean;
  /** Transmitindo um filme (sessão de cinema). */
  cinema: boolean;
  micMuted: boolean;
  deafened: boolean;
  /** Semente do macaco desta sessão da pessoa (ou o id, se não mandou). */
  avatar: string;
  /** Ping (ms) da pessoa na call, se ela estiver numa. */
  ping: number | null;
  /** Jogo que a pessoa está jogando (app desktop), se mostrar. */
  game: string | null;
};

export type Presence = {
  voice: string;
  sharing: string;
  mic: string;
  deaf: string;
  av: string;
  ping: string;
  game: string;
};

type LobbyValue = {
  connected: boolean;
  error: string | null;
  localIdentity: string;
  members: Member[];
  messages: Record<string, ChatMessage[]>;
  unread: Record<string, number>;
  activeChannel: string;
  setActiveChannel: (slug: string) => void;
  /** Manda texto e/ou anexos (até 10 MB cada), opcionalmente respondendo. */
  send: (channel: string, text: string, extras?: SendExtras) => Promise<void>;
  /** Edita o texto de uma mensagem sua. */
  editMessage: (channel: string, id: string, text: string) => void;
  /** Apaga uma mensagem sua (pra todo mundo online). */
  deleteMessage: (channel: string, id: string) => void;
  setPresence: (presence: Partial<Presence>) => void;
  rename: (name: string) => void;
  /** Semente do avatar de cada pessoa online (identity → semente). */
  avatarSeeds: Record<string, string>;
  /** Ping (ms) de quem está em call (identity → ms). */
  pings: Record<string, number>;
};

/*
 * Performance (16/12): o valor do lobby fica dividido em contextos menores.
 * Antes era um contexto só, e qualquer mudança (mensagem no chat, ping de
 * alguém, quem mutou) re-renderizava o app inteiro -- inclusive a grade da
 * call e a lista de 150 mensagens. Agora cada parte só acorda quem usa ela:
 *  - ações (funções estáveis + sua identity): nunca mudam;
 *  - canal aberto;
 *  - chat (mensagens + não lidas);
 *  - pessoas (membros, conectado, erro);
 *  - sementes dos avatares e pings, que só mudam quando o conteúdo muda.
 * `useLobby()` continua devolvendo tudo junto (e acorda com qualquer parte);
 * prefira os hooks específicos em componente que re-renderiza muito.
 */
type LobbyActions = Pick<
  LobbyValue,
  "localIdentity" | "setActiveChannel" | "send" | "editMessage" | "deleteMessage" | "setPresence" | "rename"
>;
type LobbyPeople = Pick<LobbyValue, "connected" | "error" | "members">;
type LobbyChat = Pick<LobbyValue, "messages" | "unread">;

const ActionsContext = createContext<LobbyActions | null>(null);
const PeopleContext = createContext<LobbyPeople | null>(null);
const ChatContext = createContext<LobbyChat | null>(null);
const ActiveChannelContext = createContext<string | null>(null);
const SeedsContext = createContext<Record<string, string> | null>(null);
const PingsContext = createContext<Record<string, number> | null>(null);

function need<T>(value: T | null): T {
  if (value === null) throw new Error("useLobby must be used inside LobbyProvider");
  return value;
}

/** Tudo do lobby junto. Re-renderiza com qualquer mudança. */
export function useLobby(): LobbyValue {
  const actions = need(useContext(ActionsContext));
  const people = need(useContext(PeopleContext));
  const chat = need(useContext(ChatContext));
  const activeChannel = need(useContext(ActiveChannelContext));
  const avatarSeeds = need(useContext(SeedsContext));
  const pings = need(useContext(PingsContext));
  return { ...actions, ...people, ...chat, activeChannel, avatarSeeds, pings };
}

/** Funções do lobby + sua identity. Estáveis: não re-renderizam ninguém. */
export function useLobbyActions() {
  return need(useContext(ActionsContext));
}

/** Membros online, conectado e erro. */
export function useLobbyPeople() {
  return need(useContext(PeopleContext));
}

export function useActiveChannel() {
  return need(useContext(ActiveChannelContext));
}

/** identity -> semente do avatar. Só muda quando alguém entra/sai/troca. */
export function useAvatarSeeds() {
  return need(useContext(SeedsContext));
}

/** identity -> ping (ms) de quem está em call. */
export function usePings() {
  return need(useContext(PingsContext));
}

/**
 * Devolve o valor anterior enquanto o novo for "igual" (pelo `equal`), pra
 * quem consome não re-renderizar à toa. setState durante o render é o padrão
 * do React pra "derivar do anterior".
 */
function useStable<T>(value: T, equal: (a: T, b: T) => boolean): T {
  const [stable, setStable] = useState(value);
  if (stable !== value && !equal(stable, value)) {
    setStable(value);
    return value;
  }
  return stable;
}

function sameRecord<V>(a: Record<string, V>, b: Record<string, V>) {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((k) => Object.is(a[k], b[k]));
}

function sameMember(a: Member, b: Member) {
  return (
    a.identity === b.identity &&
    a.name === b.name &&
    a.isLocal === b.isLocal &&
    a.voice === b.voice &&
    a.sharing === b.sharing &&
    a.cinema === b.cinema &&
    a.micMuted === b.micMuted &&
    a.deafened === b.deafened &&
    a.avatar === b.avatar &&
    a.ping === b.ping &&
    a.game === b.game
  );
}

function sameMembers(a: Member[], b: Member[]) {
  return a.length === b.length && a.every((m, i) => sameMember(m, b[i]));
}

const CHAT_TOPIC = "mc-chat";
const HISTORY_TOPIC = "mc-history";
const FILE_TOPIC = "mc-file";
const EDIT_TOPIC = "mc-edit";
const REPLY_SNIPPET = 200;
const STORAGE_KEY = "macacall-chat";
const PER_CHANNEL = 150;
export const MESSAGE_MAX = 2000;

function loadStoredMessages(): Record<string, ChatMessage[]> {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function isChatMessage(m: unknown): m is ChatMessage {
  if (!m || typeof m !== "object") return false;
  const x = m as Record<string, unknown>;
  return (
    typeof x.id === "string" &&
    typeof x.channel === "string" &&
    typeof x.text === "string" &&
    typeof x.ts === "number" &&
    typeof x.from === "string" &&
    typeof x.name === "string" &&
    x.text.length <= MESSAGE_MAX &&
    (x.file === undefined || isChatFile(x.file)) &&
    (x.replyTo === undefined || isChatReply(x.replyTo)) &&
    (x.editedAt === undefined || typeof x.editedAt === "number") &&
    (x.deleted === undefined || typeof x.deleted === "boolean") &&
    (x.mentionAll === undefined || typeof x.mentionAll === "boolean") &&
    (x.mentions === undefined ||
      (Array.isArray(x.mentions) &&
        x.mentions.length <= 50 &&
        x.mentions.every(
          (m) =>
            m &&
            typeof m === "object" &&
            typeof (m as Mention).id === "string" &&
            typeof (m as Mention).name === "string" &&
            (m as Mention).name.length <= 40,
        )))
  );
}

function isChatReply(r: unknown): r is ChatReply {
  if (!r || typeof r !== "object") return false;
  const x = r as Record<string, unknown>;
  return (
    typeof x.id === "string" &&
    typeof x.name === "string" &&
    typeof x.from === "string" &&
    typeof x.text === "string" &&
    x.text.length <= REPLY_SNIPPET
  );
}

/** Versão "mais nova" de uma mesma mensagem: apagada > editada depois. */
function isNewer(a: ChatMessage, b: ChatMessage) {
  if (a.deleted !== b.deleted) return !!a.deleted;
  return (a.editedAt ?? 0) > (b.editedAt ?? 0);
}

type EditEvent =
  | { kind: "edit"; channel: string; id: string; text: string; at: number }
  | { kind: "delete"; channel: string; id: string };

function isEditEvent(e: unknown): e is EditEvent {
  if (!e || typeof e !== "object") return false;
  const x = e as Record<string, unknown>;
  if (typeof x.channel !== "string" || typeof x.id !== "string") return false;
  if (x.kind === "delete") return true;
  return (
    x.kind === "edit" &&
    typeof x.text === "string" &&
    x.text.length <= MESSAGE_MAX &&
    typeof x.at === "number"
  );
}

/** Aplica uma edição/remoção, só se a mensagem for de quem mandou o evento. */
function applyEdit(
  prev: Record<string, ChatMessage[]>,
  ev: EditEvent,
  author: string,
): Record<string, ChatMessage[]> {
  const list = prev[ev.channel];
  if (!list) return prev;
  const idx = list.findIndex((m) => m.id === ev.id);
  if (idx < 0 || list[idx].from !== author || list[idx].deleted) return prev;
  const old = list[idx];
  const updated: ChatMessage =
    ev.kind === "delete"
      ? { ...old, text: "", file: undefined, replyTo: undefined, deleted: true }
      : { ...old, text: ev.text, editedAt: ev.at };
  const nextList = [...list];
  nextList[idx] = updated;
  return { ...prev, [ev.channel]: nextList };
}

function isChatFile(f: unknown): f is ChatFile {
  if (!f || typeof f !== "object") return false;
  const x = f as Record<string, unknown>;
  return (
    typeof x.id === "string" &&
    x.id.length <= 64 &&
    typeof x.name === "string" &&
    x.name.length <= 200 &&
    typeof x.size === "number" &&
    x.size <= ATTACHMENT_MAX_BYTES &&
    typeof x.mime === "string" &&
    x.mime.length <= 100
  );
}

/** Junta mensagens novas nas que já existem, sem repetir e em ordem. */
function merge(
  prev: Record<string, ChatMessage[]>,
  incoming: ChatMessage[],
): Record<string, ChatMessage[]> {
  const next = { ...prev };
  const touched = new Set<string>();
  for (const msg of incoming) {
    const list = next[msg.channel] ?? [];
    const idx = list.findIndex((m) => m.id === msg.id);
    if (idx >= 0) {
      // Já tem: só troca se a que chegou for edição/remoção mais nova.
      if (list[idx].from === msg.from && isNewer(msg, list[idx])) {
        const copy = [...list];
        copy[idx] = msg;
        next[msg.channel] = copy;
        touched.add(msg.channel);
      }
      continue;
    }
    next[msg.channel] = [...list, msg];
    touched.add(msg.channel);
  }
  for (const channel of touched) {
    next[channel] = next[channel].sort((a, b) => a.ts - b.ts).slice(-PER_CHANNEL);
  }
  return touched.size > 0 ? next : prev;
}

function toMember(p: Participant): Member {
  const a = p.attributes ?? {};
  return {
    identity: p.identity,
    name: p.name || "Macaco",
    isLocal: p.isLocal,
    voice: a.voice ? a.voice : null,
    sharing: a.sharing === "1" || a.sharing === "2",
    cinema: a.sharing === "2",
    micMuted: a.mic === "0",
    deafened: a.deaf === "1",
    avatar: p.isLocal ? sessionAvatarSeed : a.av || p.identity,
    ping: a.ping && Number.isFinite(Number(a.ping)) ? Number(a.ping) : null,
    game: cleanGame(a.game),
  };
}

function newLobbyRoom() {
  return new Room({ adaptiveStream: false, dynacast: false });
}

const RELOAD_KEY = "macacall-pc-reload";
function reloadAllowed() {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0);
    if (Date.now() - last < 120_000) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
    return true;
  } catch {
    return false;
  }
}

export function LobbyProvider({ children }: { children: React.ReactNode }) {
  // A Room é trocada por uma nova a cada falha (ver connect abaixo): reusar a
  // mesma Room em retentativas infinitas deixava PeerConnections presas e o
  // Chrome acabava recusando criar mais ("Cannot create so many
  // PeerConnections") -- aconteceu quando a cota do LiveKit Cloud estourou.
  const [room, setRoom] = useState(newLobbyRoom);
  const failuresRef = useRef(0);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [messages, setMessages] = useState<Record<string, ChatMessage[]>>(loadStoredMessages);
  const [unread, setUnread] = useState<Record<string, number>>({});
  const [activeChannel, setActiveChannelState] = useState("geral");
  const [localIdentity] = useState(() => getIdentity());
  const activeChannelRef = useRef(activeChannel);
  const setActiveChannelRef = useRef<(slug: string) => void>(() => {});
  const presenceRef = useRef<Partial<Presence>>({ av: sessionAvatarSeed });

  const bump = useCallback(() => setVersion((v) => v + 1), []);

  // Persiste o histórico localmente a cada mudança.
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(messages));
    } catch {
      // localStorage cheio/bloqueado: segue só em memória.
    }
  }, [messages]);

  const receive = useCallback(
    (incoming: ChatMessage[], countUnread: boolean) => {
      setMessages((prev) => merge(prev, incoming));
      if (!countUnread) return;
      setUnread((prev) => {
        const next = { ...prev };
        for (const m of incoming) {
          if (m.channel !== activeChannelRef.current && m.from !== localIdentity) {
            next[m.channel] = (next[m.channel] ?? 0) + 1;
          }
        }
        return next;
      });
    },
    [localIdentity],
  );

  useEffect(() => {
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let connecting = false;

    async function readJson(reader: TextStreamReader) {
      const text = await reader.readAll();
      return JSON.parse(text) as unknown;
    }

    room.registerTextStreamHandler(CHAT_TOPIC, async (reader, info) => {
      try {
        const msg = await readJson(reader);
        // O remetente tem que ser quem diz que é.
        if (isChatMessage(msg) && msg.from === info.identity) {
          if (msg.file) {
            const fileId = msg.file.id;
            markAttachmentPending(fileId);
            // Se os bytes não chegarem em 2 min, para de mostrar "recebendo".
            setTimeout(() => markAttachmentFailed(fileId), 120_000);
          }
          receive([msg], true);
          if (mentionsMe(msg, localIdentity)) {
            notifyMention(msg, () => setActiveChannelRef.current(msg.channel));
          }
        }
      } catch {
        // mensagem quebrada: ignora
      }
    });
    room.registerByteStreamHandler(FILE_TOPIC, async (reader) => {
      try {
        const fileId = reader.info.attributes?.fileId;
        if (!fileId || (reader.info.size ?? 0) > ATTACHMENT_MAX_BYTES) return;
        const chunks = await reader.readAll();
        const blob = new Blob(chunks as BlobPart[], { type: reader.info.mimeType || "application/octet-stream" });
        if (blob.size > ATTACHMENT_MAX_BYTES) return;
        storeAttachment(fileId, blob);
      } catch {
        // transferência quebrou: fica sem o arquivo
      }
    });
    room.registerTextStreamHandler(EDIT_TOPIC, async (reader, info) => {
      try {
        const ev = await readJson(reader);
        if (isEditEvent(ev)) setMessages((prev) => applyEdit(prev, ev, info.identity));
      } catch {
        // evento quebrado: ignora
      }
    });
    room.registerTextStreamHandler(HISTORY_TOPIC, async (reader) => {
      try {
        const list = await readJson(reader);
        if (Array.isArray(list)) receive(list.filter(isChatMessage), false);
      } catch {
        // histórico quebrado: ignora
      }
    });

    const onParticipantConnected = (p: Participant) => {
      bump();
      // Quem está há mais tempo na sala manda o histórico pro recém-chegado.
      const mine = room.localParticipant.joinedAt?.getTime() ?? Date.now();
      const iAmElder = [...room.remoteParticipants.values()]
        .filter((other) => other.identity !== p.identity)
        .every((other) => {
          const theirs = other.joinedAt?.getTime() ?? Infinity;
          return mine < theirs || (mine === theirs && localIdentity < other.identity);
        });
      if (!iAmElder) return;
      setMessages((current) => {
        const all = Object.values(current).flat();
        if (all.length > 0) {
          room.localParticipant
            .sendText(JSON.stringify(all), {
              topic: HISTORY_TOPIC,
              destinationIdentities: [p.identity],
            })
            .catch(() => {});
        }
        return current;
      });
    };

    room
      .on(RoomEvent.ParticipantConnected, onParticipantConnected)
      .on(RoomEvent.ParticipantDisconnected, bump)
      .on(RoomEvent.ParticipantAttributesChanged, bump)
      .on(RoomEvent.ParticipantNameChanged, bump)
      .on(RoomEvent.ConnectionStateChanged, (state) => {
        setConnected(state === ConnectionState.Connected);
        bump();
      })
      .on(RoomEvent.Disconnected, () => {
        if (cancelled || connecting) return;
        scheduleRetry();
      });

    /** Tenta de novo numa Room nova (a cleanup deste efeito desmonta a
     * antiga), com espera crescente: 3s, 6s, 12s... até 60s. */
    function scheduleRetry() {
      clearTimeout(retry);
      const wait = Math.min(3000 * 2 ** failuresRef.current, 60_000);
      failuresRef.current += 1;
      retry = setTimeout(() => {
        if (!cancelled) setRoom(newLobbyRoom());
      }, wait);
    }


    async function connect() {
      if (cancelled || connecting || room.state === ConnectionState.Connected) return;
      connecting = true;
      try {
        const res = await fetch("/api/livekit/token", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...passwordHeaders() },
          body: JSON.stringify({
            roomId: LOBBY_ROOM,
            name: loadDisplayName(),
            identity: localIdentity,
          }),
        });
        const data = await res.json().catch(() => ({}));
        handlePasswordRejection(res, data);
        if (!res.ok) throw new Error(data.error ?? "Não deu pra conectar");
        if (cancelled) return;
        // Timeouts do próprio SDK (em vez de Promise.race): assim uma tentativa
        // lenta é abortada e limpa de verdade, nunca fica rodando por trás.
        await room.connect(data.url, data.token, {
          autoSubscribe: false,
          websocketTimeout: 15_000,
          peerConnectionTimeout: 15_000,
        });
        if (cancelled) return;
        failuresRef.current = 0;
        setError(null);
        const presence = presenceRef.current;
        if (Object.keys(presence).length > 0) {
          await room.localParticipant
            .setAttributes(presence as Record<string, string>)
            .catch(() => {});
        }
        bump();
      } catch (e) {
        if (cancelled) return;
        const message = e instanceof Error ? e.message : "Não deu pra conectar";
        setError(message);
        await room.disconnect().catch(() => {});
        if (cancelled) return;
        // Se o navegador já esgotou as PeerConnections, só recarregar a página
        // libera. No máximo uma vez a cada 2 min, pra não entrar em loop.
        if (/so many PeerConnections/i.test(message) && reloadAllowed()) {
          window.location.reload();
          return;
        }
        scheduleRetry();
      } finally {
        connecting = false;
      }
    }

    void connect();

    return () => {
      cancelled = true;
      clearTimeout(retry);
      room.unregisterTextStreamHandler(CHAT_TOPIC);
      room.unregisterTextStreamHandler(HISTORY_TOPIC);
      room.unregisterTextStreamHandler(EDIT_TOPIC);
      room.unregisterByteStreamHandler(FILE_TOPIC);
      room.removeAllListeners();
      void room.disconnect();
    };
  }, [room, receive, bump, localIdentity]);

  const freshMembers = useMemo(() => {
    void version;
    if (room.state !== ConnectionState.Connected) return [];
    return [room.localParticipant, ...room.remoteParticipants.values()]
      .map(toMember)
      .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  }, [room, version]);
  // Mesmo conteúdo = mesma lista (bump sem mudança visível não acorda ninguém).
  const members = useStable(freshMembers, sameMembers);

  const setActiveChannel = useCallback((slug: string) => {
    activeChannelRef.current = slug;
    setActiveChannelState(slug);
    setUnread((prev) => (prev[slug] ? { ...prev, [slug]: 0 } : prev));
  }, []);
  useEffect(() => {
    setActiveChannelRef.current = setActiveChannel;
  }, [setActiveChannel]);

  const streamFile = useCallback(
    async (file: File, id: string, name: string, mime: string) => {
      // Bytes vão no lobby (não na conexão da call), em pedaços de 64 KB.
      const writer = await room.localParticipant.streamBytes({
        topic: FILE_TOPIC,
        name,
        mimeType: mime,
        totalSize: file.size,
        attributes: { fileId: id },
      });
      const data = new Uint8Array(await file.arrayBuffer());
      for (let i = 0; i < data.length; i += 64 * 1024) {
        await writer.write(data.subarray(i, i + 64 * 1024));
      }
      await writer.close();
    },
    [room],
  );

  const send = useCallback(
    async (channel: string, raw: string, extras: SendExtras = {}) => {
      const text = raw.trim().slice(0, MESSAGE_MAX);
      const files = (extras.files ?? []).filter((f) => f.size <= ATTACHMENT_MAX_BYTES);
      if (!text && files.length === 0) return;
      const r = extras.replyTo;
      const replyTo: ChatReply | undefined = r
        ? {
            id: r.id,
            name: r.name,
            from: r.from,
            text: (r.text || (r.file ? r.file.name : "")).slice(0, REPLY_SNIPPET),
          }
        : undefined;
      const name = room.localParticipant.name || loadDisplayName() || "Macaco";
      const now = Date.now();
      const base = { channel, from: localIdentity, name };
      const people = [...room.remoteParticipants.values()].map((p) => ({
        identity: p.identity,
        name: p.name || "",
      }));
      const found = text ? findMentions(text, people) : { mentions: [], mentionAll: false };
      const mentionFields = {
        ...(found.mentions.length > 0 ? { mentions: found.mentions } : {}),
        ...(found.mentionAll ? { mentionAll: true } : {}),
      };
      // Texto vai junto com o 1º anexo; os outros anexos vão em seguida.
      const out: { msg: ChatMessage; file?: File }[] =
        files.length === 0
          ? [{ msg: { ...base, id: crypto.randomUUID(), text, ts: now, replyTo, ...mentionFields } }]
          : files.map((file, i) => ({
              file,
              msg: {
                ...base,
                id: crypto.randomUUID(),
                text: i === 0 ? text : "",
                ts: now + i,
                replyTo: i === 0 ? replyTo : undefined,
                ...(i === 0 ? mentionFields : {}),
                file: {
                  id: crypto.randomUUID(),
                  name: (file.name || "print.png").slice(0, 200),
                  size: file.size,
                  mime: (file.type || "application/octet-stream").slice(0, 100),
                },
              },
            }));
      for (const { msg, file } of out) if (file && msg.file) storeAttachment(msg.file.id, file);
      receive(
        out.map((o) => o.msg),
        false,
      );
      if (room.state !== ConnectionState.Connected) return;
      let failed = false;
      for (const { msg, file } of out) {
        try {
          await room.localParticipant.sendText(JSON.stringify(msg), { topic: CHAT_TOPIC });
          if (file && msg.file) await streamFile(file, msg.file.id, msg.file.name, msg.file.mime);
        } catch {
          failed = true;
        }
      }
      if (failed) throw new Error("Não deu pra enviar tudo.");
    },
    [room, receive, localIdentity, streamFile],
  );

  const sendEdit = useCallback(
    (ev: EditEvent) => {
      setMessages((prev) => applyEdit(prev, ev, localIdentity));
      if (room.state === ConnectionState.Connected) {
        room.localParticipant.sendText(JSON.stringify(ev), { topic: EDIT_TOPIC }).catch(() => {});
      }
    },
    [room, localIdentity],
  );

  const editMessage = useCallback(
    (channel: string, id: string, raw: string) => {
      const text = raw.trim().slice(0, MESSAGE_MAX);
      sendEdit({ kind: "edit", channel, id, text, at: Date.now() });
    },
    [sendEdit],
  );

  const deleteMessage = useCallback(
    (channel: string, id: string) => sendEdit({ kind: "delete", channel, id }),
    [sendEdit],
  );

  const setPresence = useCallback(
    (presence: Partial<Presence>) => {
      const prev = presenceRef.current;
      const changed = Object.entries(presence).some(
        ([k, v]) => prev[k as keyof Presence] !== v,
      );
      if (!changed) return;
      presenceRef.current = { ...prev, ...presence };
      if (room.state === ConnectionState.Connected) {
        room.localParticipant
          .setAttributes(presence as Record<string, string>)
          .then(bump)
          .catch(() => {});
      }
    },
    [room, bump],
  );

  const rename = useCallback(
    (name: string) => {
      if (room.state === ConnectionState.Connected) {
        room.localParticipant.setName(name).then(bump).catch(() => {});
      }
    },
    [room, bump],
  );

  const freshSeeds = useMemo(() => {
    const seeds: Record<string, string> = { [localIdentity]: sessionAvatarSeed };
    for (const m of members) seeds[m.identity] = m.avatar;
    return seeds;
  }, [members, localIdentity]);
  const avatarSeeds = useStable(freshSeeds, sameRecord);

  const freshPings = useMemo(() => {
    const map: Record<string, number> = {};
    for (const m of members) if (m.voice && m.ping !== null) map[m.identity] = m.ping;
    return map;
  }, [members]);
  const pings = useStable(freshPings, sameRecord);

  const actions = useMemo<LobbyActions>(
    () => ({ localIdentity, setActiveChannel, send, editMessage, deleteMessage, setPresence, rename }),
    [localIdentity, setActiveChannel, send, editMessage, deleteMessage, setPresence, rename],
  );
  const people = useMemo<LobbyPeople>(
    () => ({ connected, error, members }),
    [connected, error, members],
  );
  const chat = useMemo<LobbyChat>(() => ({ messages, unread }), [messages, unread]);

  return (
    <ActionsContext.Provider value={actions}>
      <PeopleContext.Provider value={people}>
        <ChatContext.Provider value={chat}>
          <ActiveChannelContext.Provider value={activeChannel}>
            <SeedsContext.Provider value={avatarSeeds}>
              <PingsContext.Provider value={pings}>{children}</PingsContext.Provider>
            </SeedsContext.Provider>
          </ActiveChannelContext.Provider>
        </ChatContext.Provider>
      </PeopleContext.Provider>
    </ActionsContext.Provider>
  );
}
