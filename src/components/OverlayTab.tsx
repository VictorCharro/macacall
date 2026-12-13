"use client";

import { useState } from "react";
import { saveShowGame, useShowGame } from "@/lib/activity";
import {
  OVERLAY_CORNERS,
  loadOverlaySettings,
  saveOverlaySettings,
  type OverlaySettings,
} from "@/lib/overlay";

export function OverlayTab() {
  const [settings, setSettings] = useState<OverlaySettings>(() => loadOverlaySettings());

  function update(patch: Partial<OverlaySettings>) {
    const next = { ...settings, ...patch };
    setSettings(next);
    saveOverlaySettings(next);
  }

  const showGame = useShowGame();

  return (
    <div className="flex flex-col gap-4">
      <div>
        <button
          type="button"
          onClick={() => saveShowGame(!showGame)}
          className="flex w-full items-center justify-between rounded-lg border border-border bg-background px-3 py-2.5 text-left text-sm text-foreground transition hover:border-secondary/60"
        >
          Mostrar o jogo que estou jogando
          <span
            className={`relative h-5 w-9 shrink-0 rounded-full transition ${
              showGame ? "bg-secondary" : "bg-card-3"
            }`}
          >
            <span
              className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${
                showGame ? "left-[18px]" : "left-0.5"
              }`}
            />
          </span>
        </button>
        <p className="mt-1.5 text-xs text-muted">
          Aparece &quot;Jogando ...&quot; embaixo do seu nome pra todo mundo, quando um jogo em tela
          cheia ou sem borda fica na frente.
        </p>
      </div>

      <p className="text-sm text-muted">
        Mostra quem está na call no cantinho da tela, por cima do jogo, com o anel verde em quem
        está falando. Aparece quando você está numa call e sai da janela do MacaCall. O clique
        passa direto, então não atrapalha o jogo.
      </p>

      <button
        type="button"
        onClick={() => update({ enabled: !settings.enabled })}
        className="flex items-center justify-between rounded-lg border border-border bg-background px-3 py-2.5 text-left text-sm text-foreground transition hover:border-secondary/60"
      >
        Mostrar overlay
        <span
          className={`relative h-5 w-9 shrink-0 rounded-full transition ${
            settings.enabled ? "bg-secondary" : "bg-card-3"
          }`}
        >
          <span
            className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${
              settings.enabled ? "left-[18px]" : "left-0.5"
            }`}
          />
        </span>
      </button>

      <div className={settings.enabled ? "" : "pointer-events-none opacity-50"}>
        <p className="mb-2 text-xs font-bold uppercase tracking-wide text-muted">Canto da tela</p>
        <div className="grid grid-cols-2 gap-2">
          {OVERLAY_CORNERS.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => update({ corner: c.id })}
              className={`rounded-lg border px-3 py-2 text-sm font-semibold transition ${
                settings.corner === c.id
                  ? "border-primary bg-primary/15 text-primary"
                  : "border-border bg-background text-foreground hover:border-secondary/60"
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>

      <p className="text-[11px] text-muted">
        Funciona com jogo em modo janela ou &ldquo;tela cheia sem borda&rdquo; (borderless). Em tela
        cheia exclusiva o Windows desenha o jogo por cima de tudo e o overlay não aparece. Aparece no
        monitor principal.
      </p>
    </div>
  );
}
