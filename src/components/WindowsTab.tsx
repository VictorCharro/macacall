"use client";

import { useEffect, useState } from "react";
import {
  desktopJoinToast,
  saveJoinToastEnabled,
  useJoinToastEnabled,
} from "@/components/JoinNotifier";

type AutostartState = { openAtLogin: boolean; startMinimized: boolean };
type DesktopAutostart = {
  get: () => Promise<AutostartState | null>;
  set: (patch: Partial<AutostartState>) => Promise<AutostartState | null>;
};

/** API de "abrir com o Windows" do app desktop (versões antigas não têm). */
export function desktopAutostart(): DesktopAutostart | null {
  if (typeof window === "undefined") return null;
  const api = (window as unknown as { macacallDesktop?: { autostart?: DesktopAutostart } })
    .macacallDesktop;
  return api?.autostart ?? null;
}

export function WindowsTab() {
  const api = desktopAutostart();
  const [state, setState] = useState<AutostartState | null>(null);
  const joinToast = useJoinToastEnabled();
  const hasJoinToast = Boolean(desktopJoinToast());

  useEffect(() => {
    api
      ?.get()
      .then(setState)
      .catch(() => {});
  }, [api]);

  function update(patch: Partial<AutostartState>) {
    if (!api) return;
    setState((prev) => (prev ? { ...prev, ...patch } : prev));
    api
      .set(patch)
      .then((next) => next && setState(next))
      .catch(() => {});
  }

  if (!api) {
    return (
      <p className="text-sm text-muted">
        Atualize o app do MacaCall pra ver essa opção.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <Toggle
        label="Abrir o MacaCall quando o Windows iniciar"
        on={Boolean(state?.openAtLogin)}
        disabled={!state}
        onClick={() => update({ openAtLogin: !state?.openAtLogin })}
      />
      <div className={state?.openAtLogin ? "" : "pointer-events-none opacity-50"}>
        <Toggle
          label="Começar minimizado na bandeja"
          on={Boolean(state?.startMinimized)}
          disabled={!state}
          onClick={() => update({ startMinimized: !state?.startMinimized })}
        />
        <p className="mt-1.5 text-xs text-muted">
          Abre escondido perto do relógio, sem janela na frente. Clique no macaco da bandeja pra
          abrir.
        </p>
      </div>
      {hasJoinToast && (
        <div>
          <Toggle
            label="Avisar quando alguém entrar numa call"
            on={joinToast}
            onClick={() => saveJoinToastEnabled(!joinToast)}
          />
          <p className="mt-1.5 text-xs text-muted">
            Aparece no canto da tela quando o MacaCall não está na frente, com o botão Entrar na
            call.
          </p>
        </div>
      )}
    </div>
  );
}

function Toggle({
  label,
  on,
  disabled,
  onClick,
}: {
  label: string;
  on: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex w-full items-center justify-between rounded-lg border border-border bg-background px-3 py-2.5 text-left text-sm text-foreground transition hover:border-secondary/60 disabled:opacity-60"
    >
      {label}
      <span
        className={`relative h-5 w-9 shrink-0 rounded-full transition ${on ? "bg-secondary" : "bg-card-3"}`}
      >
        <span
          className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${
            on ? "left-[18px]" : "left-0.5"
          }`}
        />
      </span>
    </button>
  );
}
