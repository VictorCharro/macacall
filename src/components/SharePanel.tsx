"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLocalParticipant, useTrackToggle } from "@livekit/components-react";
import { ParticipantEvent, Track, type LocalParticipant } from "livekit-client";
import {
  Check,
  ChevronRight,
  Monitor,
  MonitorOff,
  MonitorUp,
  Repeat,
  SquarePlus,
  Video,
  VideoOff,
} from "lucide-react";
import { GoLivePanel } from "@/components/GoLivePanel";
import { hasDesktopAudio } from "@/lib/desktopAudio";
import {
  SHARE_FPS,
  SHARE_PROFILES,
  SHARE_PROFILE_LABELS,
  SHARE_RESOLUTIONS,
  SHARE_RESOLUTION_LABELS,
  applyScreenShareLive,
  changeScreenSource,
  loadShareSettings,
  onScreenLabelsChange,
  primaryScreenPub,
  saveShareSettings,
  screenAudioState,
  screenLabel,
  secondScreenPub,
  setScreenAudio,
  startScreenShare,
  startSecondScreen,
  stopAllScreens,
  stopScreen,
  type ShareSettings,
} from "@/lib/screenShare";

/** Re-renderiza quando as faixas/rótulos da sua transmissão mudam. */
function useShareVersion(lp: LocalParticipant) {
  const [, setV] = useState(0);
  useEffect(() => {
    const bump = () => setV((v) => v + 1);
    const events = [
      ParticipantEvent.LocalTrackPublished,
      ParticipantEvent.LocalTrackUnpublished,
      ParticipantEvent.TrackMuted,
      ParticipantEvent.TrackUnmuted,
    ] as const;
    events.forEach((e) => lp.on(e, bump));
    const off = onScreenLabelsChange(bump);
    return () => {
      events.forEach((e) => lp.off(e, bump));
      off();
    };
  }, [lp]);
}

function shareErrorMessage(e: unknown) {
  const name = e instanceof Error ? e.name : "";
  // Fechou o seletor sem escolher: não é erro.
  if (name === "NotAllowedError" || name === "AbortError") return null;
  return name === "NotSupportedError" || name === "DeviceUnsupportedError"
    ? "Esse navegador não deixa compartilhar a tela."
    : "Não deu pra mexer na transmissão. Tenta de novo.";
}

/** Bloco das telas transmitidas, em cima do "Voz conectada". */
export function ShareStatus() {
  const { localParticipant: lp } = useLocalParticipant();
  useShareVersion(lp);
  const [busy, setBusy] = useState(false);
  const slots = ([1, 2] as const).filter((slot) =>
    slot === 1 ? primaryScreenPub(lp) : secondScreenPub(lp),
  );
  if (slots.length === 0) return null;

  return (
    <div className="border-t border-border-soft bg-card-3/60">
      {slots.map((slot) => {
        const label = screenLabel(slot);
        return (
          <div key={slot} className="flex items-center gap-2.5 px-3 py-2">
            {label.icon ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={label.icon} alt="" className="h-8 w-8 shrink-0 rounded" />
            ) : (
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded bg-primary/20">
                <Monitor className="h-4 w-4 text-primary" />
              </span>
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-accent" title={label.name}>
                {label.name}
              </p>
              <p className="text-[10px] font-black uppercase tracking-wide text-danger">
                Ao vivo{slots.length > 1 ? ` · tela ${slot}` : ""}
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                stopScreen(lp, slot, loadShareSettings())
                  .catch(() => {})
                  .finally(() => setBusy(false));
              }}
              title={slots.length > 1 ? `Parar a tela ${slot}` : "Parar de transmitir"}
              aria-label="Parar esta tela"
              className="rounded p-1.5 text-muted transition hover:bg-card-2 hover:text-danger disabled:opacity-50"
            >
              <MonitorOff className="h-4 w-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

/** Fileira de botões rápidos (câmera, transmitir) embaixo do "Voz conectada". */
export function CallQuickButtons() {
  const { localParticipant: lp } = useLocalParticipant();
  useShareVersion(lp);
  const cam = useTrackToggle({ source: Track.Source.Camera });
  const sharing = Boolean(primaryScreenPub(lp));
  const [menuOpen, setMenuOpen] = useState(false);
  const [goLiveOpen, setGoLiveOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const anchorRef = useRef<HTMLDivElement>(null);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setMenuOpen(false);
    try {
      await action();
      setGoLiveOpen(false);
    } catch (e) {
      setError(shareErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const btn =
    "flex h-9 items-center justify-center gap-1.5 rounded-md border text-xs font-semibold transition disabled:opacity-50";
  return (
    <div className="bg-card-3/60 px-2 pb-2">
      {error && <p className="px-1 pb-1.5 text-[11px] text-danger">{error}</p>}
      <div ref={anchorRef} className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => cam.toggle()}
          title={cam.enabled ? "Desligar câmera" : "Ligar câmera"}
          className={`${btn} ${
            cam.enabled
              ? "border-secondary/50 bg-secondary/15 text-secondary"
              : "border-border bg-card-2/60 text-muted hover:text-accent"
          }`}
        >
          {cam.enabled ? <Video className="h-4 w-4" /> : <VideoOff className="h-4 w-4" />}
          Câmera
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setError(null);
            if (sharing) setMenuOpen((v) => !v);
            else setGoLiveOpen((v) => !v);
          }}
          title={sharing ? "Opções da transmissão" : "Transmitir tela"}
          className={`${btn} ${
            sharing
              ? "border-secondary/50 bg-secondary/15 text-secondary"
              : "border-border bg-card-2/60 text-muted hover:text-accent"
          }`}
        >
          <MonitorUp className="h-4 w-4" />
          {busy ? "Aguarde..." : sharing ? "Ao vivo" : "Transmitir"}
        </button>
      </div>
      {goLiveOpen && !sharing && (
        <GoLivePanel
          floating
          sharing={false}
          busy={busy}
          error={error}
          onStart={(s) => void run(() => startScreenShare(lp, s))}
          onApply={() => {}}
          onClose={() => setGoLiveOpen(false)}
          anchorRef={anchorRef}
        />
      )}
      {menuOpen && sharing && (
        <ShareMenu
          lp={lp}
          anchorRef={anchorRef}
          onClose={() => setMenuOpen(false)}
          run={run}
        />
      )}
    </div>
  );
}

export function ShareMenu({
  lp,
  anchorRef,
  onClose,
  run,
  basic = false,
}: {
  lp: LocalParticipant;
  anchorRef: React.RefObject<HTMLDivElement | null>;
  /** Só parar / alterar / outra tela (menu do botão da barra da call). */
  basic?: boolean;
  onClose: () => void;
  run: (action: () => Promise<void>) => Promise<void>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);
  const qualityItemRef = useRef<HTMLButtonElement>(null);
  const [qualityOpen, setQualityOpen] = useState(false);
  const [settings, setSettings] = useState<ShareSettings>(() => loadShareSettings());
  const hasSecond = Boolean(secondScreenPub(lp));
  const audio = screenAudioState(lp);
  const canAddAudio = audio !== "none" || hasDesktopAudio();

  useLayoutEffect(() => {
    const el = ref.current;
    const r = anchorRef.current?.getBoundingClientRect();
    if (!el || !r) return;
    const m = 8;
    // Na barra da call: centralizado em cima do botão; no painel: alinhado.
    const want = basic ? r.left + r.width / 2 - el.offsetWidth / 2 : r.left;
    el.style.left = `${Math.max(m, Math.min(want, window.innerWidth - el.offsetWidth - m))}px`;
    el.style.top = `${Math.max(m, r.top - el.offsetHeight - 8)}px`;
    el.style.visibility = "visible";
  }, [anchorRef, hasSecond, basic]);

  useLayoutEffect(() => {
    if (!qualityOpen) return;
    const el = subRef.current;
    const menu = ref.current?.getBoundingClientRect();
    const item = qualityItemRef.current?.getBoundingClientRect();
    if (!el || !menu || !item) return;
    const m = 8;
    const right = menu.right + 4;
    const left = right + el.offsetWidth <= window.innerWidth - m ? right : menu.left - el.offsetWidth - 4;
    el.style.left = `${Math.max(m, left)}px`;
    el.style.top = `${Math.max(m, Math.min(item.top - 6, window.innerHeight - el.offsetHeight - m))}px`;
    el.style.visibility = "visible";
  }, [qualityOpen]);

  useEffect(() => {
    function onDown(e: PointerEvent) {
      const t = e.target as Node;
      if (ref.current?.contains(t) || subRef.current?.contains(t) || anchorRef.current?.contains(t)) return;
      onClose();
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose, anchorRef]);

  function updateQuality(patch: Partial<ShareSettings>) {
    const next = { ...settings, ...patch };
    setSettings(next);
    saveShareSettings(next);
    void run(() => applyScreenShareLive(lp, next));
  }

  const item =
    "flex w-full items-center gap-2.5 rounded px-2.5 py-2 text-left text-sm text-foreground transition hover:bg-card-2";
  const radio = (active: boolean) =>
    `flex w-full items-center justify-between rounded px-2.5 py-1.5 text-left text-sm transition hover:bg-card-2 ${
      active ? "text-accent" : "text-foreground"
    }`;

  return createPortal(
    <>
      <div
        ref={ref}
        style={{ left: 0, top: 0, visibility: "hidden" }}
        className="fixed z-[60] w-64 rounded-lg border border-border bg-card-3 p-1.5 shadow-2xl"
        onMouseLeave={(e) => {
          if (!subRef.current?.contains(e.relatedTarget as Node)) setQualityOpen(false);
        }}
      >
        <button
          type="button"
          className={`${item} !text-danger`}
          onMouseEnter={() => setQualityOpen(false)}
          onClick={() => void run(() => stopAllScreens(lp))}
        >
          <MonitorOff className="h-4 w-4" /> Parar de transmitir
        </button>
        {hasSecond ? (
          ([1, 2] as const).map((slot) => (
            <button
              key={slot}
              type="button"
              className={item}
              onMouseEnter={() => setQualityOpen(false)}
              onClick={() => void run(() => changeScreenSource(lp, slot, loadShareSettings()))}
            >
              <Repeat className="h-4 w-4" /> Alterar a tela {slot}
            </button>
          ))
        ) : (
          <button
            type="button"
            className={item}
            onMouseEnter={() => setQualityOpen(false)}
            onClick={() => void run(() => changeScreenSource(lp, 1, loadShareSettings()))}
          >
            <Repeat className="h-4 w-4" /> Alterar a transmissão
          </button>
        )}
        {!hasSecond && (
          <button
            type="button"
            className={item}
            onMouseEnter={() => setQualityOpen(false)}
            onClick={() => void run(() => startSecondScreen(lp, loadShareSettings()))}
          >
            <SquarePlus className="h-4 w-4" /> Transmitir outra tela junto
          </button>
        )}
        {!basic && <div className="my-1 border-t border-border" />}
        {!basic && (
        <button
          ref={qualityItemRef}
          type="button"
          className={`${item} justify-between ${qualityOpen ? "bg-card-2" : ""}`}
          onMouseEnter={() => setQualityOpen(true)}
          onClick={() => setQualityOpen((v) => !v)}
        >
          <span>Qualidade da transmissão</span>
          <ChevronRight className="h-4 w-4 text-muted" />
        </button>
        )}
        {!basic && (
        <button
          type="button"
          disabled={!canAddAudio}
          className={`${item} justify-between disabled:opacity-50`}
          onMouseEnter={() => setQualityOpen(false)}
          onClick={() => {
            const on = audio !== "on";
            saveShareSettings({ ...loadShareSettings(), audio: on });
            void run(() => setScreenAudio(lp, on, loadShareSettings()));
          }}
          title={canAddAudio ? undefined : "Só dá pra ligar o áudio na próxima transmissão"}
        >
          <span>Compartilhar áudio da transmissão</span>
          <span
            className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
              audio === "on" ? "border-primary bg-primary text-white" : "border-muted"
            }`}
          >
            {audio === "on" && <Check className="h-3 w-3" />}
          </span>
        </button>
        )}
      </div>
      {qualityOpen && (
        <div
          ref={subRef}
          style={{ left: 0, top: 0, visibility: "hidden" }}
          className="fixed z-[61] w-52 rounded-lg border border-border bg-card-3 p-1.5 shadow-2xl"
          onMouseLeave={(e) => {
            if (!ref.current?.contains(e.relatedTarget as Node)) setQualityOpen(false);
          }}
        >
          <p className="px-2.5 pb-1 pt-1 text-[11px] font-bold uppercase tracking-wide text-muted">
            Otimizar pra
          </p>
          {SHARE_PROFILES.map((p) => (
            <button
              key={p}
              type="button"
              className={radio(settings.profile === p)}
              title={SHARE_PROFILE_LABELS[p].hint}
              onClick={() => updateQuality({ profile: p })}
            >
              {SHARE_PROFILE_LABELS[p].title}
              {settings.profile === p && <Check className="h-4 w-4 text-primary" />}
            </button>
          ))}
          <p className="px-2.5 pb-1 pt-2 text-[11px] font-bold uppercase tracking-wide text-muted">
            Resolução
          </p>
          {SHARE_RESOLUTIONS.map((r) => (
            <button
              key={r}
              type="button"
              className={radio(settings.resolution === r)}
              onClick={() => updateQuality({ resolution: r })}
            >
              {SHARE_RESOLUTION_LABELS[r]}
              {settings.resolution === r && <Check className="h-4 w-4 text-primary" />}
            </button>
          ))}
          <p className="px-2.5 pb-1 pt-2 text-[11px] font-bold uppercase tracking-wide text-muted">
            Quadros por segundo
          </p>
          {SHARE_FPS.map((f) => (
            <button
              key={f}
              type="button"
              className={radio(settings.fps === f)}
              onClick={() => updateQuality({ fps: f })}
            >
              {f} fps
              {settings.fps === f && <Check className="h-4 w-4 text-primary" />}
            </button>
          ))}
        </div>
      )}
    </>,
    document.body,
  );
}
