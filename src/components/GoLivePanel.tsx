"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Monitor, Volume2, VolumeX, X } from "lucide-react";
import {
  SHARE_FPS,
  SHARE_PROFILES,
  SHARE_PROFILE_LABELS,
  SHARE_RESOLUTIONS,
  SHARE_RESOLUTION_LABELS,
  loadShareSettings,
  saveShareSettings,
  shareMaxMbps,
  type ShareSettings,
} from "@/lib/screenShare";

/**
 * Painel "Go Live" que abre em cima do botão de compartilhar tela: escolhe
 * resolução, fps, perfil de conteúdo e áudio do PC antes de transmitir --
 * ou, com a transmissão já rolando, troca a qualidade na hora.
 */
export function GoLivePanel({
  sharing,
  busy,
  error,
  onStart,
  onApply,
  onClose,
  anchorRef,
  floating = false,
}: {
  /** Abre por cima do botão, solto na tela (painel do canto esquerdo). */
  floating?: boolean;
  /** Element around panel + its trigger button: pointerdown inside it doesn't
   * count as "clicked outside" (otherwise clicking the button to close would
   * close-then-reopen). */
  anchorRef?: React.RefObject<HTMLElement | null>;
  sharing: boolean;
  busy: boolean;
  error: string | null;
  onStart: (settings: ShareSettings) => void;
  onApply: (settings: ShareSettings) => void;
  onClose: () => void;
}) {
  const [settings, setSettings] = useState<ShareSettings>(() => loadShareSettings());
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    function onPointer(e: PointerEvent) {
      const t = e.target as Node;
      if (panelRef.current?.contains(t) || anchorRef?.current?.contains(t)) return;
      onClose();
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [onClose, anchorRef]);

  function update(patch: Partial<ShareSettings>) {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveShareSettings(next);
      return next;
    });
  }

  // Modo solto: posiciona em cima do botão, sem sair da tela.
  useLayoutEffect(() => {
    if (!floating) return;
    const el = panelRef.current;
    const r = anchorRef?.current?.getBoundingClientRect();
    if (!el || !r) return;
    const m = 8;
    el.style.left = `${Math.max(m, Math.min(r.left, window.innerWidth - el.offsetWidth - m))}px`;
    el.style.top = `${Math.max(m, r.top - el.offsetHeight - 8)}px`;
    el.style.visibility = "visible";
  }, [floating, anchorRef]);

  const panel = (
    <div
      ref={panelRef}
      onClick={(e) => e.stopPropagation()}
      style={floating ? { left: 0, top: 0, visibility: "hidden" } : undefined}
      className={`${
        floating ? "fixed z-[60]" : "absolute bottom-16 left-1/2 z-40 -translate-x-1/2"
      } w-80 rounded-2xl border border-border bg-card p-4 text-left shadow-2xl`}
    >
      <div className="mb-3 flex items-center justify-between">
        <p className="flex items-center gap-2 text-sm font-bold text-accent">
          <Monitor className="h-4 w-4 text-primary" />
          {sharing ? "Qualidade da transmissão" : "Transmitir tela"}
        </p>
        <button
          type="button"
          onClick={onClose}
          aria-label="Fechar"
          className="rounded-md p-1 text-muted transition hover:text-accent"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <Label>Otimizar pra</Label>
      <div className="mb-3 grid grid-cols-3 gap-1.5">
        {SHARE_PROFILES.map((p) => (
          <Choice
            key={p}
            active={settings.profile === p}
            onClick={() => update({ profile: p })}
            title={SHARE_PROFILE_LABELS[p].hint}
          >
            {SHARE_PROFILE_LABELS[p].title}
          </Choice>
        ))}
      </div>
      <p className="-mt-1.5 mb-3 text-[11px] text-muted">
        {SHARE_PROFILE_LABELS[settings.profile].hint}
      </p>

      <Label>Resolução</Label>
      <div className="mb-3 grid grid-cols-4 gap-1.5">
        {SHARE_RESOLUTIONS.map((r) => (
          <Choice key={r} active={settings.resolution === r} onClick={() => update({ resolution: r })}>
            {SHARE_RESOLUTION_LABELS[r]}
          </Choice>
        ))}
      </div>

      <Label>Quadros por segundo</Label>
      <div className="mb-3 grid grid-cols-3 gap-1.5">
        {SHARE_FPS.map((f) => (
          <Choice key={f} active={settings.fps === f} onClick={() => update({ fps: f })}>
            {f} fps
          </Choice>
        ))}
      </div>

      <button
        type="button"
        onClick={() => update({ audio: !settings.audio })}
        disabled={sharing}
        className="mb-3 flex w-full items-center justify-between rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground transition hover:border-secondary/60 disabled:opacity-60"
      >
        <span className="flex items-center gap-2">
          {settings.audio ? (
            <Volume2 className="h-4 w-4 text-secondary" />
          ) : (
            <VolumeX className="h-4 w-4 text-muted" />
          )}
          Áudio do PC/aba
        </span>
        <span className={`text-xs font-bold ${settings.audio ? "text-secondary" : "text-muted"}`}>
          {settings.audio ? "Ligado" : "Desligado"}
        </span>
      </button>

      <p className="mb-3 text-[11px] text-muted">
        Usa até ~{shareMaxMbps(settings).toLocaleString("pt-BR")} Mbps de upload. Se a sua internet
        não aguentar, a qualidade desce sozinha.
        {sharing && " O áudio só muda na próxima transmissão."}
      </p>

      {error && (
        <p className="mb-3 rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">{error}</p>
      )}

      <button
        type="button"
        disabled={busy}
        onClick={() => (sharing ? onApply(settings) : onStart(settings))}
        className="w-full rounded-full bg-primary px-4 py-2 text-sm font-bold text-primary-foreground transition hover:brightness-95 disabled:opacity-60"
      >
        {busy ? "Aguarde..." : sharing ? "Aplicar" : "Transmitir"}
      </button>
    </div>
  );
  return floating ? createPortal(panel, document.body) : panel;
}

function Label({ children }: { children: React.ReactNode }) {
  return <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wide text-muted">{children}</p>;
}

function Choice({
  active,
  onClick,
  title,
  children,
}: {
  active: boolean;
  onClick: () => void;
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className={`rounded-lg border px-2 py-1.5 text-xs font-semibold transition ${
        active
          ? "border-primary bg-primary/15 text-primary"
          : "border-border bg-background text-foreground hover:border-secondary/60"
      }`}
    >
      {children}
    </button>
  );
}
