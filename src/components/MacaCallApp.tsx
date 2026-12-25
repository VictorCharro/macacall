"use client";

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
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
  MoreHorizontal,
  Reply,
  Trash2,
  X,
  FileText,
  Gamepad2,
  Clapperboard,
  PanelLeft,
} from "lucide-react";
import { CallProvider, useCall } from "@/components/CallProvider";
import {
  LobbyProvider,
  useActiveChannel,
  useAvatarSeeds,
  useLobby,
  useLobbyActions,
  useLobbyPeople,
  MESSAGE_MAX,
  type ChatMessage,
  type ChatReply,
  type Member,
} from "@/components/LobbyProvider";
import { CallHeaderInfo, CallInterface, ScreensOnlyButton } from "@/components/CallStage";
import dynamic from "next/dynamic";
import { ShortcutHandler } from "@/components/ShortcutHandler";
import { MuteSounds } from "@/components/MuteSounds";
import { useMemberVolumeMenu } from "@/components/MemberVolumeMenu";
import { ChatAttachment } from "@/components/ChatAttachment";
import { ActivitySync } from "@/components/ActivitySync";
import { JoinNotifier } from "@/components/JoinNotifier";
import { CallQuickButtons, ShareStatus } from "@/components/SharePanel";
import { isCinemaName, primaryScreenPub } from "@/lib/screenShare";
import { ATTACHMENT_MAX_BYTES, formatSize } from "@/lib/attachments";
import { Modal } from "@/components/Modal";
import { PingIndicator, SignalBars } from "@/components/PingIndicator";
import { avatarUrl } from "@/lib/avatar";
import { startIdleAnimationPause } from "@/lib/idleAnimations";
import {
  BrandLogo,
  NewYearFireworks,
  SeasonBadge,
  SeasonGreeting,
  SeasonLights,
  Snowfall,
  useSeason,
} from "@/components/Seasonal";
import { useIsSpeakingId } from "@/lib/speaking";
import {
  MENTION_ALL,
  askNotificationPermissionOnce,
  mentionRegex,
  mentionsMe,
} from "@/lib/mentions";
import { loadDisplayName, saveDisplayName } from "@/lib/identity";
import {
  PASSWORD_EVENT,
  loadServerPassword,
  passwordHeaders,
  saveServerPassword,
  type PasswordProblem,
} from "@/lib/serverPassword";
import {
  NAME_MAX,
  TEXT_CHANNELS,
  VOICE_CHANNELS,
  cleanDisplayName,
} from "@/lib/rooms";

// Configurações só carregam quando abrem (code splitting).
const SettingsModal = dynamic(() => import("@/components/SettingsModal").then((m) => m.SettingsModal), {
  ssr: false,
});

/**
 * O app inteiro: um servidor só, estilo Discord, sem conta e sem banco.
 * Ordem dos providers importa: CallProvider troca a árvore dos filhos ao
 * entrar/sair da call (remonta), então tudo que precisa sobreviver a isso
 * (conexão do lobby, canal selecionado, chat) fica no LobbyProvider, acima.
 */
export function MacaCallApp() {
  useEffect(() => startIdleAnimationPause(), []);
  // Só roda no navegador (AppEntry carrega com ssr:false), então dá pra ler
  // o localStorage direto no estado inicial.
  const [name, setName] = useState(() => loadDisplayName());
  // Senha do servidor: com uma salva, entra direto (o servidor confere em cada
  // token); se ele recusar, o PASSWORD_EVENT volta pra tela de senha.
  const [hasPassword, setHasPassword] = useState(() => Boolean(loadServerPassword()));
  const [passwordProblem, setPasswordProblem] = useState<PasswordProblem | null>(null);

  useEffect(() => {
    const onRequired = (e: Event) => {
      setPasswordProblem((e as CustomEvent<PasswordProblem>).detail ?? "password");
      setHasPassword(false);
    };
    window.addEventListener(PASSWORD_EVENT, onRequired);
    return () => window.removeEventListener(PASSWORD_EVENT, onRequired);
  }, []);

  if (!hasPassword) {
    return (
      <PasswordGate
        problem={passwordProblem}
        onDone={() => {
          setPasswordProblem(null);
          setHasPassword(true);
        }}
      />
    );
  }
  if (!name) return <NameGate onDone={setName} />;

  return (
    <LobbyProvider>
      <CallProvider>
        <AppShell />
      </CallProvider>
    </LobbyProvider>
  );
}

/** Tela da senha do servidor (antes do nome). Salva no aparelho ao acertar. */
function PasswordGate({
  problem,
  onDone,
}: {
  problem: PasswordProblem | null;
  onDone: () => void;
}) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(() =>
    problem === "no-password"
      ? "O servidor ainda não tem senha configurada. Avisa o dono."
      : problem === "password"
        ? "A senha do servidor mudou. Digita a nova."
        : null,
  );
  const clean = value.trim();

  return (
    <>
      <Snowfall />
      <main className="relative z-10 flex flex-1 flex-col items-center justify-center gap-6 px-6 py-10 text-center">
        <BrandLogo size={96} className="rounded-3xl" priority />
        <SeasonGreeting />
        <h1 className="text-4xl font-bold text-accent sm:text-5xl">MacaCall</h1>
        <p className="max-w-md text-lg text-muted">
          Servidor fechado do bando. Digita a senha pra entrar (é só uma vez
          neste aparelho).
        </p>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!clean || busy) return;
            setBusy(true);
            setError(null);
            try {
              const res = await fetch("/api/auth", {
                method: "POST",
                headers: passwordHeaders(clean),
              });
              const data = (await res.json().catch(() => ({}))) as { error?: string };
              if (res.ok) {
                saveServerPassword(clean);
                onDone();
                return;
              }
              setError(data.error ?? "Não deu pra conferir a senha");
            } catch {
              setError("Sem conexão com o servidor. Tenta de novo.");
            } finally {
              setBusy(false);
            }
          }}
          className="flex w-full max-w-sm flex-col gap-3 rounded-2xl border border-border bg-card p-6 text-left shadow-sm"
        >
          <label className="flex flex-col gap-1 text-sm font-medium text-accent">
            Senha do servidor
            <input
              type="password"
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                setError(null);
              }}
              autoFocus
              autoComplete="current-password"
              maxLength={200}
              className="rounded-lg border border-border bg-background px-3 py-2 text-foreground outline-none focus:border-primary"
            />
          </label>
          {error && (
            <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={!clean || busy}
            className="rounded-full bg-primary px-4 py-2 font-semibold text-primary-foreground transition hover:brightness-95 disabled:opacity-50"
          >
            {busy ? "Conferindo..." : "Entrar"}
          </button>
        </form>
      </main>
    </>
  );
}

function NameGate({ onDone }: { onDone: (name: string) => void }) {
  const [value, setValue] = useState("");
  const clean = cleanDisplayName(value);
  return (
    <>
      <Snowfall />
      <main className="relative z-10 flex flex-1 flex-col items-center justify-center gap-6 px-6 py-10 text-center">
        <BrandLogo size={96} className="rounded-3xl" priority />
        <SeasonGreeting />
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
    </>
  );
}

function voiceName(slug: string | null) {
  return VOICE_CHANNELS.find((c) => c.slug === slug)?.name ?? null;
}

function isVoice(slug: string) {
  return VOICE_CHANNELS.some((c) => c.slug === slug);
}

function AppShell() {
  const activeChannel = useActiveChannel();
  const { setActiveChannel } = useLobbyActions();
  const { connected, activeCall } = useCall();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [membersOpen, setMembersOpen] = useState(true);
  const [sidebarOpen, setSidebarOpen] = useSidebarOpen();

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
      <ActivitySync />
      <JoinNotifier />
      <ShortcutHandler />
      <MuteSounds />
      <NewYearFireworks />
      {connected && <SharePresenceSync />}

      {/* Lista de canais: fixa no desktop, gaveta no celular. */}
      <div
        className={`fixed inset-y-0 left-0 z-40 w-64 shrink-0 transition-transform md:static md:translate-x-0 ${
          drawerOpen ? "translate-x-0" : "-translate-x-full"
        } ${sidebarOpen ? "" : "md:hidden"}`}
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
          <button
            type="button"
            onClick={() => setSidebarOpen(!sidebarOpen)}
            title={sidebarOpen ? "Esconder canais" : "Mostrar canais"}
            aria-label="Canais"
            className={`hidden rounded p-1.5 transition md:block ${
              sidebarOpen ? "text-accent" : "text-muted hover:text-accent"
            }`}
          >
            <PanelLeft className="h-5 w-5" />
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

const SIDEBAR_KEY = "macacall-sidebar-open";

/** Lateral esquerda (canais) aberta ou recolhida no PC; salvo por pessoa. */
function useSidebarOpen(): [boolean, (value: boolean) => void] {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(SIDEBAR_KEY) !== "0";
    } catch {
      return true;
    }
  });
  return [
    open,
    (next: boolean) => {
      setOpen(next);
      try {
        localStorage.setItem(SIDEBAR_KEY, next ? "1" : "0");
      } catch {
        // sem localStorage: vale só nesta sessão
      }
    },
  ];
}

/** Conta pros outros (atributos no lobby) em que canal de voz você está. */
function PresenceSync() {
  const { activeCall, connected, micEnabled, deafened } = useCall();
  const { setPresence } = useLobbyActions();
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
  const { isScreenShareEnabled, localParticipant } = useLocalParticipant();
  const { setPresence } = useLobbyActions();
  // "2" = cinema (filme), "1" = tela comum.
  const cinema = isScreenShareEnabled && isCinemaName(primaryScreenPub(localParticipant)?.trackName);
  useEffect(() => {
    setPresence({ sharing: cinema ? "2" : isScreenShareEnabled ? "1" : "0" });
  }, [isScreenShareEnabled, cinema, setPresence]);
  return null;
}

function Avatar({
  identity,
  size = 32,
  ring = false,
}: {
  identity: string;
  size?: number;
  /** Acende o anel verde quando a pessoa fala (só quem está na mesma call). */
  ring?: boolean;
}) {
  const avatarSeeds = useAvatarSeeds();
  const speaking = useIsSpeakingId(identity);
  useSeason(); // redesenha com/sem gorro quando o tema liga ou desliga
  return (
    <Image
      src={avatarUrl(avatarSeeds[identity] ?? identity)}
      alt=""
      width={size}
      height={size}
      unoptimized
      className={`shrink-0 rounded-full bg-card-3 transition-shadow duration-75 ${
        ring && speaking ? "shadow-[0_0_0_2px_var(--color-secondary)]" : ""
      }`}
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
      <div className="relative flex h-12 shrink-0 items-center gap-2 border-b border-border-soft px-4 font-bold text-accent shadow-sm">
        <BrandLogo size={22} className="rounded-md" /> MacaCall
        <SeasonBadge />
        <SeasonLights />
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
      <Avatar identity={m.identity} size={20} ring />
      <span className="truncate">{m.name}</span>
      <span className="ml-auto flex shrink-0 items-center gap-1">
        {m.game && (
          <span title={`Jogando ${m.game}`}>
            <Gamepad2 className="h-3.5 w-3.5" />
          </span>
        )}
        {m.sharing && (
          <span
            className={`rounded px-1 text-[9px] font-black uppercase text-white ${
              m.cinema ? "bg-secondary" : "bg-danger"
            }`}
          >
            {m.cinema ? "Cinema" : "Ao vivo"}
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
  const { setActiveChannel } = useLobbyActions();
  if (!activeCall && !error) return null;
  return (
    <>
      {connected && <ShareStatus />}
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
      {connected && <CallQuickButtons />}
    </>
  );
}

function UserPanel() {
  const { localIdentity, rename } = useLobbyActions();
  const { connected: lobbyConnected, error: lobbyError, members } = useLobbyPeople();
  const myGame = members.find((m) => m.isLocal)?.game ?? null;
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
          <Avatar identity={localIdentity} size={32} ring />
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
                ? myGame
                  ? `Jogando ${myGame}`
                  : "Online"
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
  const { members, error } = useLobbyPeople();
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
        {m.game && (
          <p className="truncate text-[11px] text-muted" title={`Jogando ${m.game}`}>
            Jogando <span className="font-semibold text-foreground/90">{m.game}</span>
          </p>
        )}
        {m.voice && (
          <p className="flex items-center gap-1 truncate text-[11px] text-muted">
            {m.cinema ? (
              <>
                <Clapperboard className="h-3 w-3 text-secondary" /> Cinema em{" "}
                {voiceName(m.voice)}
              </>
            ) : m.sharing ? (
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
  const { activeCall, connected } = useCall();
  const here = activeCall?.roomId === slug;

  // Dentro da call não lê os membros do lobby: senão cada ping/mute de
  // alguém re-renderizava a grade inteira.
  if (here && connected) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <CallInterface channelName={name} />
      </div>
    );
  }
  return <VoiceChannelIdle slug={slug} name={name} />;
}

function VoiceChannelIdle({ slug, name }: { slug: string; name: string }) {
  const { activeCall, error, joinCall, reconnecting } = useCall();
  const { members } = useLobbyPeople();
  const here = activeCall?.roomId === slug;
  const inside = members.filter((m) => m.voice === slug);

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

function withMentions(text: string, re: RegExp | null | undefined, key: number) {
  if (!re) return text;
  const bits = text.split(re);
  return bits.map((b, j) =>
    j % 2 === 1 ? (
      <span
        key={`${key}-${j}`}
        className="rounded bg-primary/25 px-0.5 font-medium text-[#c9cdfb]"
      >
        {b}
      </span>
    ) : (
      b
    ),
  );
}

function MessageText({
  text,
  editedAt,
  mentionRe,
}: {
  text: string;
  editedAt?: number;
  mentionRe?: RegExp | null;
}) {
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
          withMentions(part, mentionRe, i)
        ),
      )}
      {editedAt && (
        <span
          className="ml-1 select-none text-[11px] text-muted"
          title={`Editada: ${new Date(editedAt).toLocaleString("pt-BR")}`}
        >
          (editado)
        </span>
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

type PendingFile = { key: string; file: File; url: string | null };

const MAX_PENDING = 10;

function TextChannel({ slug, name }: { slug: string; name: string }) {
  const { messages, send, editMessage, deleteMessage, connected, localIdentity, members } =
    useLobby();
  const all = messages[slug];
  const list = useMemo(() => (all ?? []).filter((m) => !m.deleted), [all]);
  const byId = useMemo(() => new Map((all ?? []).map((m) => [m.id, m])), [all]);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<PendingFile[]>([]);
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<ChatMessage | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  // Autocompletar do @: onde começa o "@" e o que foi digitado depois.
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [mentionIdx, setMentionIdx] = useState(0);
  const mentionOptions = useMemo(() => {
    if (!mention) return [];
    const q = mention.query.toLowerCase();
    const people = members
      .filter((m) => !m.isLocal)
      .map((m) => ({ id: m.identity, name: m.name, all: false }));
    const all = [...people, { id: MENTION_ALL, name: MENTION_ALL, all: true }];
    return all
      .filter((o) => o.name.toLowerCase().includes(q))
      .sort(
        (a, b) =>
          Number(b.name.toLowerCase().startsWith(q)) - Number(a.name.toLowerCase().startsWith(q)),
      )
      .slice(0, 8);
  }, [mention, members]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  // "Grudado no fim": rola sozinho quando chega coisa nova (como no Discord).
  const stickRef = useRef(true);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const pendingRef = useRef(pending);
  useEffect(() => {
    pendingRef.current = pending;
  }, [pending]);

  // Libera as prévias quando sai do canal.
  useEffect(
    () => () => {
      for (const p of pendingRef.current) if (p.url) URL.revokeObjectURL(p.url);
    },
    [],
  );

  // Anexar (botão), arrastar e soltar, ou Ctrl+V: vira prévia, só vai no Enter.
  function addFiles(files: FileList | File[]) {
    setFileError(null);
    const ok: PendingFile[] = [];
    for (const f of Array.from(files)) {
      if (f.size > ATTACHMENT_MAX_BYTES) {
        setFileError(`"${f.name || "print"}" passa de 10 MB.`);
        continue;
      }
      ok.push({
        key: crypto.randomUUID(),
        file: f,
        url: f.type.startsWith("image/") ? URL.createObjectURL(f) : null,
      });
    }
    setPending((prev) => {
      const next = [...prev, ...ok];
      for (const p of next.slice(MAX_PENDING)) if (p.url) URL.revokeObjectURL(p.url);
      if (next.length > MAX_PENDING) setFileError(`Até ${MAX_PENDING} anexos por vez.`);
      return next.slice(0, MAX_PENDING);
    });
    inputRef.current?.focus();
  }

  function removePending(key: string) {
    setPending((prev) => {
      const gone = prev.find((p) => p.key === key);
      if (gone?.url) URL.revokeObjectURL(gone.url);
      return prev.filter((p) => p.key !== key);
    });
  }

  function scrollToEnd() {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }

  // Mensagem nova: desce se você já estava no fim ou se foi você que mandou.
  const lastFrom = list[list.length - 1]?.from;
  useLayoutEffect(() => {
    if (stickRef.current || lastFrom === localIdentity) {
      stickRef.current = true;
      scrollToEnd();
    }
  }, [list.length, lastFrom, localIdentity, slug]);

  // Imagem/anexo carregou depois e a lista cresceu: continua no fim.
  useEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const ro = new ResizeObserver(() => {
      if (stickRef.current) scrollToEnd();
    });
    ro.observe(content);
    return () => ro.disconnect();
  }, []);

  function submit() {
    if (!draft.trim() && pending.length === 0) return;
    const files = pending.map((p) => p.file);
    // As prévias já foram pra mensagem (guardadas à parte), pode liberar.
    for (const p of pending) if (p.url) URL.revokeObjectURL(p.url);
    setPending([]);
    setFileError(null);
    send(slug, draft, { files, replyTo }).catch(() =>
      setFileError("Não deu pra enviar tudo. Confere a conexão."),
    );
    setDraft("");
    setReplyTo(null);
    setMention(null);
  }

  function updateMention(el: HTMLTextAreaElement) {
    const pos = el.selectionStart ?? el.value.length;
    const match = /(?:^|\s)@([^\s@]{0,32})$/.exec(el.value.slice(0, pos));
    if (!match) {
      setMention(null);
      return;
    }
    const next = { start: pos - match[1].length - 1, query: match[1] };
    setMention((prev) => {
      if (prev && prev.start === next.start && prev.query === next.query) return prev;
      setMentionIdx(0);
      return next;
    });
  }

  function pickMention(name: string) {
    const el = inputRef.current;
    if (!el || !mention) return;
    const caret = el.selectionStart ?? draft.length;
    const insert = `@${name} `;
    const next = draft.slice(0, mention.start) + insert + draft.slice(caret);
    setDraft(next);
    setMention(null);
    const at = mention.start + insert.length;
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(at, at);
    });
  }

  function startReply(m: ChatMessage) {
    setEditingId(null);
    setReplyTo(m);
    inputRef.current?.focus();
  }

  function jumpTo(id: string) {
    const el = document.getElementById(`msg-${id}`);
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    setHighlight(id);
    setTimeout(() => setHighlight((h) => (h === id ? null : h)), 1600);
  }

  function saveEdit(m: ChatMessage, text: string) {
    setEditingId(null);
    if (!text.trim() && !m.file) {
      setToDelete(m);
      return;
    }
    if (text.trim() !== m.text) editMessage(slug, m.id, text);
  }

  // A lista de mensagens é memoizada (MessageList): digitar na caixa mexe no
  // `draft` a cada tecla e antes re-renderizava as até 150 mensagens junto.
  // As ações chegam por um objeto estável que chama a versão mais recente.
  const latestActions = useRef({ startReply, jumpTo, saveEdit, slug, deleteMessage });
  useLayoutEffect(() => {
    latestActions.current = { startReply, jumpTo, saveEdit, slug, deleteMessage };
  });
  const rowActions = useMemo<RowActions>(
    () => ({
      reply: (m) => latestActions.current.startReply(m),
      edit: (m) => setEditingId(m.id),
      remove: (m, skipConfirm) => {
        const a = latestActions.current;
        if (skipConfirm) a.deleteMessage(a.slug, m.id);
        else setToDelete(m);
      },
      saveEdit: (m, text) => latestActions.current.saveEdit(m, text),
      cancelEdit: () => setEditingId(null),
      jump: (id) => latestActions.current.jumpTo(id),
    }),
    [],
  );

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
        addFiles(e.dataTransfer.files);
      }}
    >
      {dragging && (
        <div className="pointer-events-none absolute inset-2 z-30 flex items-center justify-center rounded-xl border-2 border-dashed border-primary bg-primary/10 text-lg font-bold text-accent">
          Solte pra anexar em #{name}
        </div>
      )}
      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
        className="scroll-hover min-h-0 flex-1 overflow-y-auto px-4 py-4"
      >
        <div ref={contentRef} className="flex min-h-full flex-col">
        {list.length === 0 ? (
          <div className="flex flex-1 flex-col justify-end pb-4">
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
          <MessageList
            list={list}
            byId={byId}
            localIdentity={localIdentity}
            editingId={editingId}
            highlight={highlight}
            actions={rowActions}
          />
        )}
        </div>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="relative shrink-0 px-4 pb-5"
      >
        {mention && mentionOptions.length > 0 && (
          <div className="absolute bottom-full left-4 right-4 z-30 mb-1 rounded-lg border border-border bg-card-3 p-1.5 shadow-xl">
            <p className="px-2 pb-1 pt-0.5 text-[11px] font-bold uppercase tracking-wide text-muted">
              Marcar alguém
            </p>
            {mentionOptions.map((o, i) => (
              <button
                key={o.id}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  pickMention(o.name);
                }}
                onMouseEnter={() => setMentionIdx(i)}
                className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm ${
                  i === mentionIdx ? "bg-card-2 text-accent" : "text-foreground"
                }`}
              >
                {o.all ? (
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-primary text-xs font-bold text-white">
                    @
                  </span>
                ) : (
                  <Avatar identity={o.id} size={24} />
                )}
                <span className="truncate font-medium">{o.all ? "@todos" : o.name}</span>
                {o.all && (
                  <span className="ml-auto text-xs text-muted">avisa todo mundo online</span>
                )}
              </button>
            ))}
          </div>
        )}
        {fileError && <p className="mb-1.5 text-xs text-danger">{fileError}</p>}
        <div className="rounded-lg bg-card-2">
          {replyTo && (
            <div className="flex items-center gap-2 rounded-t-lg bg-card-3/50 px-4 py-2 text-sm text-muted">
              <span className="min-w-0 flex-1 truncate">
                Respondendo a <span className="font-semibold text-accent">{replyTo.name}</span>
              </span>
              <button
                type="button"
                onClick={() => setReplyTo(null)}
                aria-label="Cancelar resposta"
                title="Cancelar resposta (Esc)"
                className="rounded-full p-0.5 text-muted transition hover:text-accent"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}
          {pending.length > 0 && (
            <div className="flex gap-3 overflow-x-auto border-b border-border/60 px-3 pb-3 pt-4">
              {pending.map((p) => (
                <div key={p.key} className="relative w-40 shrink-0 rounded-lg bg-card-3 p-2">
                  {p.url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={p.url} alt={p.file.name} className="h-28 w-full rounded object-cover" />
                  ) : (
                    <div className="flex h-28 items-center justify-center rounded bg-card-2">
                      <FileText className="h-12 w-12 text-primary" />
                    </div>
                  )}
                  <p className="mt-1.5 truncate text-xs text-foreground" title={p.file.name}>
                    {p.file.name || "print.png"}
                  </p>
                  <p className="text-[11px] text-muted">{formatSize(p.file.size)}</p>
                  <button
                    type="button"
                    onClick={() => removePending(p.key)}
                    aria-label="Remover anexo"
                    title="Remover anexo"
                    className="absolute -right-2 -top-2 rounded-full border border-border bg-card p-1 text-muted shadow transition hover:text-danger"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="flex items-start gap-2 pl-2">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title="Anexar arquivo ou imagem (até 10 MB)"
              aria-label="Anexar arquivo"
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
                if (e.target.files?.length) addFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <textarea
              ref={inputRef}
              onPaste={(e) => {
                const files = Array.from(e.clipboardData.files);
                if (files.length > 0) {
                  e.preventDefault();
                  addFiles(files);
                }
              }}
              value={draft}
              onFocus={askNotificationPermissionOnce}
              onChange={(e) => {
                setDraft(e.target.value);
                updateMention(e.target);
              }}
              onClick={(e) => updateMention(e.currentTarget)}
              onKeyUp={(e) => {
                if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home" || e.key === "End") {
                  updateMention(e.currentTarget);
                }
              }}
              onBlur={() => setTimeout(() => setMention(null), 150)}
              onKeyDown={(e) => {
                if (mention && mentionOptions.length > 0) {
                  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault();
                    const d = e.key === "ArrowDown" ? 1 : -1;
                    setMentionIdx((i) => (i + d + mentionOptions.length) % mentionOptions.length);
                    return;
                  }
                  if (e.key === "Enter" || e.key === "Tab") {
                    e.preventDefault();
                    pickMention(mentionOptions[Math.min(mentionIdx, mentionOptions.length - 1)].name);
                    return;
                  }
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setMention(null);
                    return;
                  }
                }
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  submit();
                } else if (e.key === "Escape" && replyTo) {
                  e.preventDefault();
                  setReplyTo(null);
                } else if (e.key === "ArrowUp" && !draft && pending.length === 0) {
                  // Seta pra cima com a caixa vazia edita sua última mensagem.
                  const last = [...list].reverse().find((m) => m.from === localIdentity);
                  if (last) {
                    e.preventDefault();
                    setEditingId(last.id);
                  }
                }
              }}
              maxLength={MESSAGE_MAX}
              rows={1}
              placeholder={connected ? `Conversar em #${name}` : "Conectando..."}
              className="max-h-40 w-full resize-none bg-transparent py-3 pr-4 text-[15px] text-foreground outline-none placeholder:text-muted"
            />
          </div>
        </div>
      </form>
      {toDelete && (
        <DeleteMessageDialog
          msg={toDelete}
          onCancel={() => setToDelete(null)}
          onConfirm={() => {
            deleteMessage(slug, toDelete.id);
            setToDelete(null);
          }}
        />
      )}
    </div>
  );
}

function DeleteMessageDialog({
  msg,
  onCancel,
  onConfirm,
}: {
  msg: ChatMessage;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return createPortal(
    <Modal onClose={onCancel}>
      <h2 className="text-lg font-bold text-accent">Apagar mensagem</h2>
      <p className="mt-1 text-sm text-muted">
        Ela some pra todo mundo que está online.
      </p>
      <div className="mt-3 max-h-40 overflow-hidden rounded-lg bg-card-3 p-3 text-sm text-foreground">
        <span className="font-semibold text-accent">{msg.name}</span>
        <p className="line-clamp-4 whitespace-pre-wrap break-words">
          {msg.text || msg.file?.name}
        </p>
      </div>
      <p className="mt-2 text-xs text-muted">
        Dica: segure Shift ao clicar em Apagar pra pular esta confirmação.
      </p>
      <div className="mt-4 flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg px-4 py-2 text-sm font-semibold text-foreground hover:underline"
        >
          Cancelar
        </button>
        <button
          type="button"
          autoFocus
          onClick={onConfirm}
          className="rounded-lg bg-danger px-4 py-2 text-sm font-semibold text-white transition hover:brightness-110"
        >
          Apagar
        </button>
      </div>
    </Modal>,
    document.body,
  );
}

type RowActions = {
  reply: (m: ChatMessage) => void;
  edit: (m: ChatMessage) => void;
  remove: (m: ChatMessage, skipConfirm: boolean) => void;
  saveEdit: (m: ChatMessage, text: string) => void;
  cancelEdit: () => void;
  jump: (id: string) => void;
};

const MessageList = memo(function MessageList({
  list,
  byId,
  localIdentity,
  editingId,
  highlight,
  actions,
}: {
  list: ChatMessage[];
  byId: Map<string, ChatMessage>;
  localIdentity: string;
  editingId: string | null;
  highlight: string | null;
  actions: RowActions;
}) {
  return list.map((m, i) => (
    <MessageRow
      key={m.id}
      msg={m}
      prev={list[i - 1]}
      own={m.from === localIdentity}
      original={m.replyTo ? byId.get(m.replyTo.id) : undefined}
      editing={editingId === m.id}
      highlighted={highlight === m.id}
      mentioned={mentionsMe(m, localIdentity)}
      onReply={() => actions.reply(m)}
      onEdit={() => actions.edit(m)}
      onDelete={(skipConfirm) => actions.remove(m, skipConfirm)}
      onSaveEdit={(text) => actions.saveEdit(m, text)}
      onCancelEdit={actions.cancelEdit}
      onJump={actions.jump}
    />
  ));
});

function MessageRow({
  msg,
  prev,
  own,
  original,
  editing,
  highlighted,
  mentioned,
  onReply,
  onEdit,
  onDelete,
  onSaveEdit,
  onCancelEdit,
  onJump,
}: {
  msg: ChatMessage;
  prev?: ChatMessage;
  own: boolean;
  original?: ChatMessage;
  editing: boolean;
  highlighted: boolean;
  mentioned: boolean;
  onReply: () => void;
  onEdit: () => void;
  onDelete: (skipConfirm: boolean) => void;
  onSaveEdit: (text: string) => void;
  onCancelEdit: () => void;
  onJump: (id: string) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const grouped =
    !msg.replyTo && prev && prev.from === msg.from && msg.ts - prev.ts < 5 * 60 * 1000;
  return (
    <div
      id={`msg-${msg.id}`}
      onContextMenu={(e) => {
        // Botão direito abre o mesmo menu dos 3 pontinhos, no lugar do mouse.
        // Em link, imagem, texto selecionado ou na edição fica o menu normal.
        const t = e.target as HTMLElement;
        if (editing || t.closest("a, img, textarea") || window.getSelection()?.toString()) return;
        e.preventDefault();
        setMenuAt({ x: e.clientX, y: e.clientY });
        setMenuOpen(true);
      }}
      className={`group relative -mx-4 px-4 py-0.5 transition-colors ${
        highlighted
          ? "bg-primary/15"
          : mentioned
            ? "border-l-2 border-[#f0b232] bg-[#f0b232]/10 hover:bg-[#f0b232]/15"
            : editing || menuOpen
              ? "bg-card-3/30"
              : "hover:bg-card-3/20"
      } ${grouped ? "" : "mt-4"}`}
    >
      {msg.replyTo && <ReplyPreview reply={msg.replyTo} original={original} onJump={onJump} />}
      <div className="flex gap-4">
        {grouped ? (
          <span className="w-10 shrink-0 pt-1 text-right text-[10px] text-muted opacity-0 group-hover:opacity-100">
            {new Date(msg.ts).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
          </span>
        ) : (
          <Avatar identity={msg.from} size={40} />
        )}
        <div className="min-w-0 flex-1">
          {!grouped && (
            <p className="flex items-baseline gap-2">
              <span className="font-semibold text-accent">{msg.name}</span>
              <span className="text-xs text-muted">{formatTime(msg.ts)}</span>
            </p>
          )}
          {editing ? (
            <EditBox initial={msg.text} onSave={onSaveEdit} onCancel={onCancelEdit} />
          ) : (
            msg.text && (
              <MessageText text={msg.text} editedAt={msg.editedAt} mentionRe={mentionRegex(msg)} />
            )
          )}
          {msg.file && <ChatAttachment file={msg.file} />}
        </div>
      </div>
      {!editing && (
        <MessageMenu
          own={own}
          open={menuOpen}
          at={menuAt}
          setOpen={(v) => {
            setMenuOpen(v);
            if (!v) setMenuAt(null);
          }}
          onReply={onReply}
          onEdit={onEdit}
          onDelete={onDelete}
        />
      )}
    </div>
  );
}

function ReplyPreview({
  reply,
  original,
  onJump,
}: {
  reply: ChatReply;
  original?: ChatMessage;
  onJump: (id: string) => void;
}) {
  const gone = original?.deleted;
  const text = original && !gone ? original.text || original.file?.name || "" : reply.text;
  return (
    <div className="relative mb-0.5 ml-14 flex items-center gap-1.5 text-sm text-muted">
      <span
        aria-hidden
        className="absolute -left-9 top-2.5 h-2.5 w-8 rounded-tl-md border-l-2 border-t-2 border-muted/40"
      />
      {gone ? (
        <span className="italic">A mensagem original foi apagada</span>
      ) : (
        <button
          type="button"
          onClick={() => onJump(reply.id)}
          className="flex min-w-0 items-center gap-1.5 hover:text-foreground"
          title="Ir pra mensagem"
        >
          <Avatar identity={reply.from} size={16} />
          <span className="shrink-0 font-semibold text-accent/90">{reply.name}</span>
          <span className="truncate">{text || "Anexo"}</span>
        </button>
      )}
    </div>
  );
}

function EditBox({
  initial,
  onSave,
  onCancel,
}: {
  initial: string;
  onSave: (text: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(initial);
  return (
    <div className="mt-1">
      <textarea
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        onFocus={(e) => {
          const len = e.target.value.length;
          e.target.setSelectionRange(len, len);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            onSave(text);
          } else if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          }
        }}
        maxLength={MESSAGE_MAX}
        rows={Math.min(8, Math.max(1, text.split("\n").length))}
        className="w-full resize-none rounded-lg bg-card-2 px-3 py-2 text-[15px] text-foreground outline-none"
      />
      <p className="text-xs text-muted">
        Esc pra{" "}
        <button type="button" onClick={onCancel} className="text-primary hover:underline">
          cancelar
        </button>{" "}
        · Enter pra{" "}
        <button type="button" onClick={() => onSave(text)} className="text-primary hover:underline">
          salvar
        </button>
      </p>
    </div>
  );
}

function MessageMenu({
  own,
  open,
  at,
  setOpen,
  onReply,
  onEdit,
  onDelete,
}: {
  own: boolean;
  open: boolean;
  /** Aberto pelo botão direito: posição do mouse na tela. */
  at: { x: number; y: number } | null;
  setOpen: (v: boolean) => void;
  onReply: () => void;
  onEdit: () => void;
  onDelete: (skipConfirm: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const floatRef = useRef<HTMLDivElement>(null);

  // Posiciona o menu na tela: embaixo do botão (ou do mouse), e se não
  // couber embaixo abre pra cima; nunca sai pelas bordas.
  useLayoutEffect(() => {
    const menu = open ? floatRef.current : null;
    if (!menu) return;
    const w = menu.offsetWidth;
    const h = menu.offsetHeight;
    const margin = 8;
    let left: number;
    let below: number;
    let above: number;
    if (at) {
      left = at.x;
      below = at.y;
      above = at.y - h;
    } else {
      const r = btnRef.current?.getBoundingClientRect();
      if (!r) return;
      left = r.right - w;
      below = r.bottom + 4;
      above = r.top - h - 4;
    }
    const top = below + h <= window.innerHeight - margin ? below : Math.max(margin, above);
    left = Math.max(margin, Math.min(left, window.innerWidth - w - margin));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    menu.style.visibility = "visible";
  }, [open, at]);

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !floatRef.current?.contains(t)) setOpen(false);
    }
    function onScroll() {
      setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("wheel", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("wheel", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [open, at, setOpen]);

  const item =
    "flex w-full items-center gap-2.5 rounded px-2.5 py-1.5 text-left text-sm transition";
  const items = (
    <>
            <button
              type="button"
              className={`${item} text-foreground hover:bg-primary hover:text-white`}
              onClick={() => {
                setOpen(false);
                onReply();
              }}
            >
              <Reply className="h-4 w-4" /> Responder
            </button>
            {own && (
              <button
                type="button"
                className={`${item} text-foreground hover:bg-primary hover:text-white`}
                onClick={() => {
                  setOpen(false);
                  onEdit();
                }}
              >
                <Pencil className="h-4 w-4" /> Editar
              </button>
            )}
            {own && (
              <button
                type="button"
                className={`${item} text-danger hover:bg-danger hover:text-white`}
                onClick={(e) => {
                  setOpen(false);
                  onDelete(e.shiftKey);
                }}
              >
                <Trash2 className="h-4 w-4" /> Apagar
              </button>
            )}
          </>
    );
    return (
      <div
        ref={ref}
        className={`absolute right-3 -top-3 z-20 ${open ? "" : "opacity-0 group-hover:opacity-100"}`}
      >
        <button
          ref={btnRef}
          type="button"
          onClick={() => setOpen(!open)}
          aria-label="Mais opções"
          title="Mais opções"
          className="rounded-md border border-border bg-card p-1 text-muted shadow transition hover:text-accent"
        >
          <MoreHorizontal className="h-5 w-5" />
        </button>
        {open &&
          createPortal(
            <div
              ref={floatRef}
              style={{ left: 0, top: 0, visibility: "hidden" }}
              className="fixed z-[60] w-44 rounded-lg border border-border bg-card-3 p-1.5 shadow-xl"
            >
              {items}
            </div>,
            document.body,
          )}
      </div>
    );
  }
