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
};

export type Member = {
  identity: string;
  name: string;
  isLocal: boolean;
  voice: string | null;
  sharing: boolean;
  micMuted: boolean;
  deafened: boolean;
  /** Semente do macaco desta sessão da pessoa (ou o id, se não mandou). */
  avatar: string;
  /** Ping (ms) da pessoa na call, se ela estiver numa. */
  ping: number | null;
};

export type Presence = {
  voice: string;
  sharing: string;
  mic: string;
  deaf: string;
  av: string;
  ping: string;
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
  send: (channel: string, text: string) => void;
  /** Manda um arquivo/print (até 10 MB) pro canal. Lança erro se passar. */
  sendFile: (channel: string, file: File) => Promise<void>;
  setPresence: (presence: Partial<Presence>) => void;
  rename: (name: string) => void;
  /** Semente do avatar de cada pessoa online (identity → semente). */
  avatarSeeds: Record<string, string>;
  /** Ping (ms) de quem está em call (identity → ms). */
  pings: Record<string, number>;
};

const LobbyContext = createContext<LobbyValue | null>(null);

export function useLobby() {
  const ctx = useContext(LobbyContext);
  if (!ctx) throw new Error("useLobby must be used inside LobbyProvider");
  return ctx;
}

const CHAT_TOPIC = "mc-chat";
const HISTORY_TOPIC = "mc-history";
const FILE_TOPIC = "mc-file";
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
    (x.file === undefined || isChatFile(x.file))
  );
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
    if (list.some((m) => m.id === msg.id)) continue;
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
    sharing: a.sharing === "1",
    micMuted: a.mic === "0",
    deafened: a.deaf === "1",
    avatar: p.isLocal ? sessionAvatarSeed : a.av || p.identity,
    ping: a.ping && Number.isFinite(Number(a.ping)) ? Number(a.ping) : null,
  };
}

export function LobbyProvider({ children }: { children: React.ReactNode }) {
  const [room] = useState(() => new Room({ adaptiveStream: false, dynacast: false }));
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [messages, setMessages] = useState<Record<string, ChatMessage[]>>(loadStoredMessages);
  const [unread, setUnread] = useState<Record<string, number>>({});
  const [activeChannel, setActiveChannelState] = useState("geral");
  const [localIdentity] = useState(() => getIdentity());
  const activeChannelRef = useRef(activeChannel);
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
        if (cancelled) return;
        clearTimeout(retry);
        retry = setTimeout(connect, 3000);
      });

    let connecting = false;

    async function connect() {
      if (cancelled || connecting || room.state === ConnectionState.Connected) return;
      connecting = true;
      try {
        const res = await fetch("/api/livekit/token", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            roomId: LOBBY_ROOM,
            name: loadDisplayName(),
            identity: localIdentity,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error ?? "Não deu pra conectar");
        if (cancelled) return;
        await Promise.race([
          room.connect(data.url, data.token, { autoSubscribe: false }),
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error("o servidor de voz não respondeu")), 15000),
          ),
        ]);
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
        setError(e instanceof Error ? e.message : "Não deu pra conectar");
        await room.disconnect().catch(() => {});
        clearTimeout(retry);
        retry = setTimeout(connect, 5000);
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
      room.unregisterByteStreamHandler(FILE_TOPIC);
      room.removeAllListeners();
      void room.disconnect();
    };
  }, [room, receive, bump, localIdentity]);

  const members = useMemo(() => {
    void version;
    if (room.state !== ConnectionState.Connected) return [];
    return [room.localParticipant, ...room.remoteParticipants.values()]
      .map(toMember)
      .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  }, [room, version]);

  const setActiveChannel = useCallback((slug: string) => {
    activeChannelRef.current = slug;
    setActiveChannelState(slug);
    setUnread((prev) => (prev[slug] ? { ...prev, [slug]: 0 } : prev));
  }, []);

  const send = useCallback(
    (channel: string, raw: string) => {
      const text = raw.trim().slice(0, MESSAGE_MAX);
      if (!text) return;
      const msg: ChatMessage = {
        id: crypto.randomUUID(),
        channel,
        text,
        ts: Date.now(),
        from: localIdentity,
        name: room.localParticipant.name || loadDisplayName() || "Macaco",
      };
      receive([msg], false);
      if (room.state === ConnectionState.Connected) {
        room.localParticipant.sendText(JSON.stringify(msg), { topic: CHAT_TOPIC }).catch(() => {});
      }
    },
    [room, receive, localIdentity],
  );

  const sendFile = useCallback(
    async (channel: string, file: File) => {
      if (file.size > ATTACHMENT_MAX_BYTES) throw new Error("Arquivo maior que 10 MB.");
      const id = crypto.randomUUID();
      const mime = file.type || "application/octet-stream";
      const msg: ChatMessage = {
        id: crypto.randomUUID(),
        channel,
        text: "",
        ts: Date.now(),
        from: localIdentity,
        name: room.localParticipant.name || loadDisplayName() || "Macaco",
        file: { id, name: (file.name || "print.png").slice(0, 200), size: file.size, mime },
      };
      storeAttachment(id, file);
      receive([msg], false);
      if (room.state !== ConnectionState.Connected) return;
      await room.localParticipant.sendText(JSON.stringify(msg), { topic: CHAT_TOPIC }).catch(() => {});
      // Bytes vão no lobby (não na conexão da call), em pedaços de 64 KB.
      const writer = await room.localParticipant.streamBytes({
        topic: FILE_TOPIC,
        name: msg.file!.name,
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
    [room, receive, localIdentity],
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

  const avatarSeeds = useMemo(() => {
    const seeds: Record<string, string> = { [localIdentity]: sessionAvatarSeed };
    for (const m of members) seeds[m.identity] = m.avatar;
    return seeds;
  }, [members, localIdentity]);

  const pings = useMemo(() => {
    const map: Record<string, number> = {};
    for (const m of members) if (m.voice && m.ping !== null) map[m.identity] = m.ping;
    return map;
  }, [members]);

  const value = useMemo<LobbyValue>(
    () => ({
      connected,
      error,
      localIdentity,
      members,
      messages,
      unread,
      activeChannel,
      setActiveChannel,
      send,
      sendFile,
      setPresence,
      rename,
      avatarSeeds,
      pings,
    }),
    [
      avatarSeeds,
      pings,
      connected,
      error,
      localIdentity,
      members,
      messages,
      unread,
      activeChannel,
      setActiveChannel,
      send,
      sendFile,
      setPresence,
      rename,
    ],
  );

  return <LobbyContext.Provider value={value}>{children}</LobbyContext.Provider>;
}
