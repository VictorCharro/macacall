"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { useLocalParticipant } from "@livekit/components-react";
import {
  Hash,
  Volume2,
  Mic,
  MicOff,
  Headphones,
  HeadphoneOff,
  Settings,
  PhoneOff,
  Monitor,
  Menu,
  Users,
  Pencil,
  Signal,
  Paperclip,
} from "lucide-react";
import { CallProvider, useCall } from "@/components/CallProvider";
import {
  LobbyProvider,
  useLobby,
  MESSAGE_MAX,
  type ChatMessage,
  type Member,
} from "@/components/LobbyProvider";
import { CallHeaderInfo, CallInterface, ScreensOnlyButton } from "@/components/CallStage";
import { SettingsModal } from "@/components/SettingsModal";
import { ShortcutHandler } from "@/components/ShortcutHandler";
import { MuteSounds } from "@/components/MuteSounds";
import { useMemberVolumeMenu } from "@/components/MemberVolumeMenu";
import { ChatAttachment } from "@/components/ChatAttachment";
import { ATTACHMENT_MAX_BYTES } from "@/lib/attachments";
import { Modal } from "@/components/Modal";
import { PingIndicator, SignalBars } from "@/components/PingIndicator";
import { avatarUrl } from "@/lib/avatar";
import { loadDisplayName, saveDisplayName } from "@/lib/identity";
import {
  NAME_MAX,
  TEXT_CHANNELS,
  VOICE_CHANNELS,
  cleanDisplayName,
} from "@/lib/rooms";

/**
 * O app inteiro: um servidor só, estilo Discord, sem conta e sem banco.
 * Ordem dos providers importa: CallProvider troca a árvore dos filhos ao
 * entrar/sair da call (remonta), então tudo que precisa sobreviver a isso
 * (conexão do lobby, canal selecionado, chat) fica no LobbyProvider, acima.
 */
export function MacaCallApp() {
  // Só roda no navegador (AppEntry carrega com ssr:false), então dá pra ler
  // o localStorage direto no estado inicial.
  const [name, setName] = useState(() => loadDisplayName());

  if (!name) return <NameGate onDone={setName} />;

  return (
    <LobbyProvider>
      <CallProvider>
        <AppShell />
      </CallProvider>
    </LobbyProvider>
  );
}

function NameGate({ onDone }: { onDone: (name: string) => void }) {
  const [value, setValue] = useState("");
  const clean = cleanDisplayName(value);
  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-6 px-6 py-10 text-center">
      <Image
        src="/brand.png"
        alt=""
        width={96}
        height={96}
        className="rounded-3xl"
        priority
      />
      <h1 className="text-4xl font-bold text-accent sm:text-5xl">MacaCall</h1>
      <p className="max-w-md text-lg text-muted">
        Voz, chat e tela compartilhada em alta qualidade pro bando. Sem conta:
        só o nome.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!clean) return;
          saveDisplayName(clean);
          onDone(clean);
        }}
        className="flex w-full max-w-sm flex-col gap-3 rounded-2xl border border-border bg-card p-6 text-left shadow-sm"
      >
        <label className="flex flex-col gap-1 text-sm font-medium text-accent">
          Como quer ser chamado?
          <input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            maxLength={NAME_MAX}
            autoFocus
            placeholder="MacacoVoador123"
            className="rounded-lg border border-border bg-background px-3 py-2 text-foreground outline-none focus:border-primary"
          />
        </label>
        <button
          type="submit"
          disabled={!clean}
          className="rounded-full bg-primary px-4 py-2 font-semibold text-primary-foreground transition hover:brightness-95 disabled:opacity-50"
        >
          Entrar
        </button>
      </form>
    </main>
  );
}

function voiceName(slug: string | null) {
  return VOICE_CHANNELS.find((c) => c.slug === slug)?.name ?? null;
}

function isVoice(slug: string) {
  return VOICE_CHANNELS.some((c) => c.slug === slug);
}

function AppShell() {
  const { activeChannel, setActiveChannel } = useLobby();
  const { connected, activeCall } = useCall();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [membersOpen, setMembersOpen] = useState(true);

  // Link direto: /?canal=call abre aquele canal.
  useEffect(() => {
    const canal = new URLSearchParams(window.location.search).get("canal");
    if (
      canal &&
      (isVoice(canal) || TEXT_CHANNELS.some((c) => c.slug === canal))
    ) {
      setActiveChannel(canal);
    }
  }, [setActiveChannel]);

  const textDef = TEXT_CHANNELS.find((c) => c.slug === activeChannel);
  const voiceDef = VOICE_CHANNELS.find((c) => c.slug === activeChannel);
  // Vendo o canal de voz em que está conectado: as infos da call vão pra esta
  // mesma barra (antes eram duas barras empilhadas).
  const inThisCall = Boolean(voiceDef && connected && activeCall?.roomId === activeChannel);

  return (
    <div className="fixed inset-0 flex overflow-hidden bg-background">
      <PresenceSync />
      <ShortcutHandler />
      <MuteSounds />
      {connected && <SharePresenceSync />}

      {/* Lista de canais: fixa no desktop, gaveta no celular. */}
      <div
        className={`fixed inset-y-0 left-0 z-40 w-64 shrink-0 transition-transform md:static md:translate-x-0 ${
          drawerOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <ChannelSidebar onPick={() => setDrawerOpen(false)} />
      </div>
      {drawerOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/50 md:hidden"
          onClick={() => setDrawerOpen(false)}
        />
      )}

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border-soft px-3 shadow-sm">
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-label="Canais"
            className="rounded p-1 text-muted hover:text-accent md:hidden"
          >
            <Menu className="h-5 w-5" />
          </button>
          {voiceDef ? (
            <Volume2 className="h-5 w-5 shrink-0 text-muted" />
          ) : (
            <Hash className="h-5 w-5 shrink-0 text-muted" />
          )}
          <h1 className="truncate font-bold text-accent">
            {voiceDef?.name ?? textDef?.name}
          </h1>
          {inThisCall && <CallHeaderInfo />}
          <div className="ml-auto flex items-center gap-1">
            {inThisCall && <ScreensOnlyButton />}
            <button
              type="button"
              onClick={() => setMembersOpen((v) => !v)}
              title={membersOpen ? "Esconder membros" : "Mostrar membros"}
              aria-label="Membros"
              className={`hidden rounded p-1.5 transition lg:block ${
                membersOpen ? "text-accent" : "text-muted hover:text-accent"
              }`}
            >
              <Users className="h-5 w-5" />
            </button>
          </div>
        </header>

        {voiceDef ? (
          <VoiceChannelView slug={voiceDef.slug} name={voiceDef.name} />
        ) : (
          <TextChannel
            slug={textDef?.slug ?? "geral"}
            name={textDef?.name ?? "geral"}
          />
        )}
      </main>

      {membersOpen && (
        <aside className="hidden w-60 shrink-0 bg-card lg:block">
          <MemberList />
        </aside>
      )}
    </div>
  );
}

/** Conta pros outros (atributos no lobby) em que canal de voz você está. */
function PresenceSync() {
  const { activeCall, connected, micEnabled, deafened } = useCall();
  const { setPresence } = useLobby();
  useEffect(() => {
    setPresence({
      voice: connected && activeCall ? activeCall.roomId : "",
      mic: micEnabled ? "1" : "0",
      deaf: deafened ? "1" : "0",
      ...(connected ? {} : { sharing: "0" }),
    });
  }, [activeCall, connected, micEnabled, deafened, setPresence]);
  return null;
}

/** Só existe dentro da call (precisa do contexto do LiveKit). */
function SharePresenceSync() {
  const { isScreenShareEnabled } = useLocalParticipant();
  const { setPresence } = useLobby();
  useEffect(() => {
    setPresence({ sharing: isScreenShareEnabled ? "1" : "0" });
  }, [isScreenShareEnabled, setPresence]);
  return null;
}

function Avatar({ identity, size = 32 }: { identity: string; size?: number }) {
  const { avatarSeeds } = useLobby();
  return (
    <Image
      src={avatarUrl(avatarSeeds[identity] ?? identity)}
      alt=""
      width={size}
      height={size}
      unoptimized
      className="shrink-0 rounded-full bg-card-3"
      style={{ width: size, height: size }}
    />
  );
}

function ChannelSidebar({ onPick }: { onPick: () => void }) {
  const { activeChannel, setActiveChannel, unread, members } = useLobby();
  const { activeCall, joinCall } = useCall();

  function openVoice(slug: string, name: string) {
    setActiveChannel(slug);
    onPick();
    // Clique simples num canal de voz já entra, igual ao Discord.
    if (activeCall?.roomId !== slug) joinCall(slug, name, `/?canal=${slug}`);
  }

  return (
    <nav className="flex h-full flex-col bg-card">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border-soft px-4 font-bold text-accent shadow-sm">
        <Image
          src="/brand.png"
          alt=""
          width={22}
          height={22}
          className="rounded-md"
        />{" "}
        MacaCall
      </div>

      <div className="scroll-hover min-h-0 flex-1 overflow-y-auto px-2 py-3">
        <SectionTitle>Canais de texto</SectionTitle>
        {TEXT_CHANNELS.map((c) => {
          const active = c.slug === activeChannel;
          const count = unread[c.slug] ?? 0;
          return (
            <button
              key={c.slug}
              type="button"
              onClick={() => {
                setActiveChannel(c.slug);
                onPick();
              }}
              className={`mb-0.5 flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-sm transition ${
                active
                  ? "bg-card-2 font-semibold text-accent"
                  : count > 0
                    ? "font-semibold text-accent hover:bg-card-2/60"
                    : "text-muted hover:bg-card-2/60 hover:text-foreground"
              }`}
            >
              <Hash className="h-4 w-4 shrink-0 opacity-70" />
              <span className="truncate">{c.name}</span>
              {count > 0 && !active && (
                <span className="ml-auto rounded-full bg-danger px-1.5 text-[10px] font-black text-white">
                  {count > 99 ? "99+" : count}
                </span>
              )}
            </button>
          );
        })}

        <SectionTitle className="mt-4">Canais de voz</SectionTitle>
        {VOICE_CHANNELS.map((c) => {
          const inside = members.filter((m) => m.voice === c.slug);
          const active = c.slug === activeChannel;
          const mine = activeCall?.roomId === c.slug;
          return (
            <div key={c.slug} className="mb-0.5">
              <button
                type="button"
                onClick={() => openVoice(c.slug, c.name)}
                className={`flex w-full items-center gap-1.5 rounded px-2 py-1.5 text-left text-sm transition ${
                  active
                    ? "bg-card-2 font-semibold text-accent"
                    : mine
                      ? "font-semibold text-secondary hover:bg-card-2/60"
                      : "text-muted hover:bg-card-2/60 hover:text-foreground"
                }`}
              >
                <Volume2 className="h-4 w-4 shrink-0 opacity-70" />
                <span className="truncate">{c.name}</span>
              </button>
              {inside.length > 0 && (
                <ul className="mb-1 ml-6 mt-0.5 flex flex-col gap-0.5">
                  {inside.map((m) => (
                    <VoiceMemberItem key={m.identity} member={m} />
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>

      <VoiceConnectedBar />
      <UserPanel />
    </nav>
  );
}

function VoiceMemberItem({ member: m }: { member: Member }) {
  const { onContextMenu, menu } = useMemberVolumeMenu(m);
  return (
    <li
      onContextMenu={onContextMenu}
      className="flex items-center gap-2 rounded px-1.5 py-1 text-xs text-muted hover:bg-card-2/60"
    >
      <Avatar identity={m.identity} size={20} />
      <span className="truncate">{m.name}</span>
      <span className="ml-auto flex shrink-0 items-center gap-1">
        {m.sharing && (
          <span className="rounded bg-danger px-1 text-[9px] font-black uppercase text-white">
            Ao vivo
          </span>
        )}
        {m.micMuted && <MicOff className="h-3 w-3" />}
        {m.deafened && <HeadphoneOff className="h-3 w-3" />}
        {m.ping !== null && <SignalBars ms={m.ping} size={12} tooltipSide="left" />}
      </span>
      {menu}
    </li>
  );
}

function SectionTitle({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <p
      className={`mb-1 px-2 text-[11px] font-bold uppercase tracking-wide text-muted ${className}`}
    >
      {children}
    </p>
  );
}

function VoiceConnectedBar() {
  const { activeCall, connected, error, leaveCall, reconnecting } = useCall();
  const { setActiveChannel } = useLobby();
  if (!activeCall && !error) return null;
  return (
    <div className="flex items-center gap-2 border-t border-border-soft bg-card-3/60 px-3 py-2">
      <button
        type="button"
        onClick={() => activeCall && setActiveChannel(activeCall.roomId)}
        className="min-w-0 flex-1 text-left"
      >
        <p
          className={`flex items-center gap-1 text-xs font-bold ${error ? "text-danger" : "text-secondary"}`}
        >
          <Signal className="h-3.5 w-3.5" />
          {error
            ? "Falha na voz"
            : connected
              ? "Voz conectada"
              : reconnecting
                ? "Reconectando..."
                : "Conectando..."}
        </p>
        <p className="truncate text-xs text-muted">
          {error ?? voiceName(activeCall?.roomId ?? null)}
        </p>
      </button>
      {connected && <PingIndicator />}
      {activeCall && (
        <button
          type="button"
          onClick={leaveCall}
          title="Desconectar"
          aria-label="Desconectar"
          className="rounded p-1.5 text-muted transition hover:bg-card-2 hover:text-danger"
        >
          <PhoneOff className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}

function UserPanel() {
  const {
    localIdentity,
    rename,
    connected: lobbyConnected,
    error: lobbyError,
  } = useLobby();
  const { micEnabled, deafened, toggleMic, toggleDeafen } = useCall();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(() => loadDisplayName());

  return (
    <div className="flex items-center gap-2 bg-card-3 px-2 py-2">
      <button
        type="button"
        onClick={() => setEditing(true)}
        title="Trocar nome"
        className="group flex min-w-0 flex-1 items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-card-2"
      >
        <div className="relative shrink-0">
          <Avatar identity={localIdentity} size={32} />
          <span
            className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-card-3 ${
              lobbyConnected ? "bg-secondary" : "bg-muted"
            }`}
          />
        </div>
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-accent">{name}</p>
          <p className="flex items-center gap-1 text-[11px] text-muted">
            <span
              className={`truncate ${lobbyError && !lobbyConnected ? "text-danger" : ""}`}
            >
              {lobbyConnected
                ? "Online"
                : lobbyError
                  ? `Sem conexão: ${lobbyError}`
                  : "Conectando..."}
            </span>
            <Pencil className="h-3 w-3 opacity-0 group-hover:opacity-100" />
          </p>
        </div>
      </button>
      <IconButton
        onClick={toggleMic}
        label={micEnabled ? "Silenciar" : "Ativar microfone"}
        off={!micEnabled}
      >
        {micEnabled ? (
          <Mic className="h-4 w-4" />
        ) : (
          <MicOff className="h-4 w-4" />
        )}
      </IconButton>
      <IconButton
        onClick={toggleDeafen}
        label={deafened ? "Voltar a ouvir" : "Ensurdecer"}
        off={deafened}
      >
        {deafened ? (
          <HeadphoneOff className="h-4 w-4" />
        ) : (
          <Headphones className="h-4 w-4" />
        )}
      </IconButton>
      <IconButton onClick={() => setSettingsOpen(true)} label="Configurações">
        <Settings className="h-4 w-4" />
      </IconButton>

      {settingsOpen && <SettingsModal onClose={() => setSettingsOpen(false)} />}
      {editing && (
        <RenameModal
          current={name}
          onClose={() => setEditing(false)}
          onSave={(next) => {
            saveDisplayName(next);
            setName(next);
            rename(next);
            setEditing(false);
          }}
        />
      )}
    </div>
  );
}

function RenameModal({
  current,
  onClose,
  onSave,
}: {
  current: string;
  onClose: () => void;
  onSave: (name: string) => void;
}) {
  const [value, setValue] = useState(current);
  const clean = cleanDisplayName(value);
  return (
    <Modal onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (clean) onSave(clean);
        }}
        className="flex flex-col gap-3"
      >
        <h3 className="text-lg font-bold text-accent">Trocar nome</h3>
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          maxLength={NAME_MAX}
          autoFocus
          className="rounded-lg border border-border bg-background px-3 py-2 text-foreground outline-none focus:border-primary"
        />
        <p className="text-xs text-muted">
          Na call, o nome novo aparece na próxima vez que você entrar.
        </p>
        <button
          type="submit"
          disabled={!clean}
          className="rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50"
        >
          Salvar
        </button>
      </form>
    </Modal>
  );
}

function IconButton({
  onClick,
  label,
  off = false,
  children,
}: {
  onClick: () => void;
  label: string;
  off?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className={`rounded p-1.5 transition hover:bg-card-2 ${off ? "text-danger" : "text-muted hover:text-accent"}`}
    >
      {children}
    </button>
  );
}

function MemberList() {
  const { members, error } = useLobby();
  const inCall = members.filter((m) => m.voice);
  const idle = members.filter((m) => !m.voice);
  return (
    <div className="scroll-hover h-full overflow-y-auto px-2 py-3">
      {inCall.length > 0 && (
        <MemberGroup title={`Em call — ${inCall.length}`} list={inCall} />
      )}
      <MemberGroup title={`Online — ${idle.length}`} list={idle} />
      {members.length === 0 && (
        <p className="px-2 text-xs text-muted">
          {error
            ? `Sem conexão com o servidor (${error}). Tentando de novo...`
            : "Conectando..."}
        </p>
      )}
    </div>
  );
}

function MemberGroup({ title, list }: { title: string; list: Member[] }) {
  if (list.length === 0) return null;
  return (
    <div className="mb-4">
      <SectionTitle>{title}</SectionTitle>
      {list.map((m) => (
        <MemberRow key={m.identity} member={m} />
      ))}
    </div>
  );
}

function MemberRow({ member: m }: { member: Member }) {
  const { onContextMenu, menu } = useMemberVolumeMenu(m);
  return (
    <div
      onContextMenu={onContextMenu}
      title={m.isLocal ? undefined : "Botão direito: volume"}
      className="flex items-center gap-2 rounded px-2 py-1.5 hover:bg-card-2/60"
    >
      <div className="relative shrink-0">
        <Avatar identity={m.identity} size={32} />
        <span className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-card bg-secondary" />
      </div>
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-foreground">
          {m.name}
          {m.isLocal && <span className="text-muted"> (você)</span>}
        </p>
        {m.voice && (
          <p className="flex items-center gap-1 truncate text-[11px] text-muted">
            {m.sharing ? (
              <>
                <Monitor className="h-3 w-3 text-danger" /> Ao vivo em{" "}
                {voiceName(m.voice)}
              </>
            ) : (
              <>
                <Volume2 className="h-3 w-3" /> {voiceName(m.voice)}
              </>
            )}
          </p>
        )}
      </div>
      {menu}
    </div>
  );
}

function VoiceChannelView({ slug, name }: { slug: string; name: string }) {
  const { activeCall, connected, error, joinCall, reconnecting } = useCall();
  const { members } = useLobby();
  const here = activeCall?.roomId === slug;
  const inside = members.filter((m) => m.voice === slug);

  if (here && connected) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <CallInterface channelName={name} />
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 bg-stage p-6 text-center">
      <Volume2 className="h-12 w-12 text-muted" />
      <h2 className="text-2xl font-bold text-accent">{name}</h2>
      <p className="text-sm text-muted">
        {inside.length === 0
          ? "Ninguém aqui ainda."
          : `${inside.map((m) => m.name).join(", ")} ${inside.length === 1 ? "está" : "estão"} aqui.`}
      </p>
      {here && !error ? (
        <p className="text-sm text-muted">
          {reconnecting ? "A conexão caiu, voltando pra call..." : "Conectando..."}
        </p>
      ) : (
        <button
          type="button"
          onClick={() => joinCall(slug, name, `/?canal=${slug}`)}
          className="rounded-full bg-secondary px-6 py-2.5 font-semibold text-secondary-foreground transition hover:brightness-95"
        >
          Entrar na call
        </button>
      )}
      {here && error && <p className="text-sm text-danger">{error}</p>}
    </div>
  );
}

const URL_RE = /(https?:\/\/[^\s<]+)/g;

function MessageText({ text }: { text: string }) {
  const parts = text.split(URL_RE);
  return (
    <p className="whitespace-pre-wrap break-words text-[15px] text-foreground">
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <a
            key={i}
            href={part}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary hover:underline"
          >
            {part}
          </a>
        ) : (
          part
        ),
      )}
    </p>
  );
}

function formatTime(ts: number) {
  const d = new Date(ts);
  const time = d.toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
  });
  const today = new Date().toDateString() === d.toDateString();
  return today ? `Hoje às ${time}` : `${d.toLocaleDateString("pt-BR")} ${time}`;
}

function TextChannel({ slug, name }: { slug: string; name: string }) {
  const { messages, send, sendFile, connected } = useLobby();
  const list = messages[slug] ?? [];
  const [draft, setDraft] = useState("");
  const [dragging, setDragging] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Anexar (botão), arrastar e soltar, ou colar print com Ctrl+V.
  function sendFiles(files: FileList | File[]) {
    setFileError(null);
    for (const f of Array.from(files)) {
      if (f.size > ATTACHMENT_MAX_BYTES) {
        setFileError(`"${f.name}" passa de 10 MB.`);
        continue;
      }
      sendFile(slug, f).catch(() => setFileError(`Não deu pra enviar "${f.name}".`));
    }
  }

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [list.length, slug]);

  function submit() {
    if (!draft.trim()) return;
    send(slug, draft);
    setDraft("");
  }

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragging(false);
        sendFiles(e.dataTransfer.files);
      }}
    >
      {dragging && (
        <div className="pointer-events-none absolute inset-2 z-30 flex items-center justify-center rounded-xl border-2 border-dashed border-primary bg-primary/10 text-lg font-bold text-accent">
          Solte pra enviar em #{name}
        </div>
      )}
      <div className="scroll-hover min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {list.length === 0 ? (
          <div className="flex h-full flex-col justify-end pb-4">
            <div className="mb-2 flex h-16 w-16 items-center justify-center rounded-full bg-card-2">
              <Hash className="h-9 w-9 text-accent" />
            </div>
            <h2 className="text-2xl font-bold text-accent">
              Bem-vindo a #{name}
            </h2>
            <p className="text-sm text-muted">
              O chat fica só com quem está online. Não tem banco: quando todo
              mundo sai, ele some.
            </p>
          </div>
        ) : (
          list.map((m, i) => (
            <MessageRow key={m.id} msg={m} prev={list[i - 1]} />
          ))
        )}
        <div ref={endRef} />
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="shrink-0 px-4 pb-5"
      >
        {fileError && <p className="mb-1.5 text-xs text-danger">{fileError}</p>}
        <div className="flex items-start gap-2 rounded-lg bg-card-2 pl-2">
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          title="Enviar arquivo ou imagem (até 10 MB)"
          aria-label="Enviar arquivo"
          className="mt-2 rounded-full p-1.5 text-muted transition hover:bg-card-3 hover:text-accent"
        >
          <Paperclip className="h-5 w-5" />
        </button>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files?.length) sendFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <textarea
          onPaste={(e) => {
            const files = Array.from(e.clipboardData.files);
            if (files.length > 0) {
              e.preventDefault();
              sendFiles(files);
            }
          }}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          maxLength={MESSAGE_MAX}
          rows={1}
          placeholder={connected ? `Conversar em #${name}` : "Conectando..."}
          className="max-h-40 w-full resize-none bg-transparent py-3 pr-4 text-[15px] text-foreground outline-none placeholder:text-muted"
        />
        </div>
      </form>
    </div>
  );
}

function MessageRow({ msg, prev }: { msg: ChatMessage; prev?: ChatMessage }) {
  const grouped =
    prev && prev.from === msg.from && msg.ts - prev.ts < 5 * 60 * 1000;
  if (grouped) {
    return (
      <div className="pl-14 hover:bg-card-3/20">
        {msg.text && <MessageText text={msg.text} />}
        {msg.file && <ChatAttachment file={msg.file} />}
      </div>
    );
  }
  return (
    <div className="mt-4 flex gap-4 hover:bg-card-3/20">
      <Avatar identity={msg.from} size={40} />
      <div className="min-w-0">
        <p className="flex items-baseline gap-2">
          <span className="font-semibold text-accent">{msg.name}</span>
          <span className="text-xs text-muted">{formatTime(msg.ts)}</span>
        </p>
        {msg.text && <MessageText text={msg.text} />}
        {msg.file && <ChatAttachment file={msg.file} />}
      </div>
    </div>
  );
}
