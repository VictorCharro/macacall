"use client";

import { useEffect, useRef, useState } from "react";
import { useLocalParticipant, useParticipants } from "@livekit/components-react";
import { ParticipantEvent, Track } from "livekit-client";
import { Clapperboard, MonitorPlay, X } from "lucide-react";
import dynamic from "next/dynamic";
import { CinemaSlotProvider, useCinemas } from "@/components/CinemaProvider";
import { isCinemaName, primaryScreenPub, startCinema, stopAllScreens } from "@/lib/screenShare";
import { PUBLICATION_EVENTS } from "@/lib/participantEvents";

// Só carregam quando o menu/painel abre (code splitting).
const CinemaPanel = dynamic(() => import("@/components/CinemaPanel").then((m) => m.CinemaPanel), { ssr: false });
const YouTubeLinkForm = dynamic(() => import("@/components/YouTubeLink").then((m) => m.YouTubeLinkForm), {
  ssr: false,
});

/**
 * Botão "Cine" na barra da call. Principal: Cinema integrado (escolhe
 * filme/série pelos addons do Stremio e todo mundo assiste sincronizado,
 * CinemaPlayer). Fallback: transmitir a janela do Stremio (torrent P2P
 * local); aí só quem criou controla, pelo próprio Stremio.
 *
 * Cabem 2 Cinemas integrados na mesma call (Cinema 1 e Cinema 2), cada um
 * uma tela separada e independente. O menu abre no primeiro livre; as abas
 * em cima escolhem qual Cinema começar ou trocar.
 */
export function CinemaButton() {
  const { localParticipant: lp } = useLocalParticipant();
  const participants = useParticipants({ updateOnlyOn: PUBLICATION_EVENTS });
  const cinemas = useCinemas();
  // Qual Cinema o menu está mexendo (escolhido ao abrir: o primeiro livre).
  const [slot, setSlot] = useState(0);
  const cinema = cinemas[slot] ?? cinemas[0];
  const [open, setOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [, setV] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const bump = () => setV((v) => v + 1);
    lp.on(ParticipantEvent.LocalTrackPublished, bump);
    lp.on(ParticipantEvent.LocalTrackUnpublished, bump);
    return () => {
      lp.off(ParticipantEvent.LocalTrackPublished, bump);
      lp.off(ParticipantEvent.LocalTrackUnpublished, bump);
    };
  }, [lp]);

  useEffect(() => {
    if (!open) return;
    function onDown(e: PointerEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const mine = isCinemaName(primaryScreenPub(lp)?.trackName);
  const sharingOther = Boolean(primaryScreenPub(lp)) && !mine;
  const host = participants.find(
    (p) =>
      !p.isLocal &&
      [...p.trackPublications.values()].some(
        (pub) => pub.source === Track.Source.ScreenShare && isCinemaName(pub.trackName),
      ),
  );

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      setOpen(false);
    } catch (e) {
      const name = e instanceof Error ? e.name : "";
      if (name !== "NotAllowedError" && name !== "AbortError") {
        setError("Não deu pra começar o cinema. Tenta de novo.");
      }
    } finally {
      setBusy(false);
    }
  }

  const integrated = Boolean(cinema.state?.active);
  const anyIntegrated = cinemas.some((c) => c.state?.active);
  const playing = cinemas.flatMap((c) => (c.state?.active ? [c.state.title] : []));
  const title = mine
    ? "Cinema: você está passando o filme"
    : playing.length
      ? `Cinema: ${playing.join(" / ")}`
      : host
      ? `${host.name || "Alguém"} está passando um filme`
      : "Cinema: ver filme juntos";

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => {
          setError(null);
          if (!open) {
            const free = cinemas.findIndex((c) => !c.state?.active);
            setSlot(free === -1 ? 0 : free);
          }
          setOpen((v) => !v);
        }}
        disabled={Boolean(host) || busy}
        title={title}
        aria-label={title}
        className={`flex h-12 w-12 items-center justify-center rounded-full font-bold shadow-lg transition active:scale-95 disabled:cursor-not-allowed disabled:opacity-60 ${
          mine || anyIntegrated
            ? "bg-secondary text-secondary-foreground hover:brightness-110"
            : "bg-card-2 text-foreground hover:brightness-125"
        }`}
      >
        <Clapperboard className="h-5 w-5" />
      </button>
      {open && (
        <div className="absolute bottom-16 left-1/2 z-40 w-80 -translate-x-1/2 rounded-2xl border border-border bg-card p-4 text-left shadow-2xl">
          <div className="mb-2 flex items-center justify-between">
            <p className="flex items-center gap-2 text-sm font-bold text-accent">
              <Clapperboard className="h-4 w-4 text-secondary" />
              Cinema
            </p>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Fechar"
              className="rounded-md p-1 text-muted transition hover:text-accent"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {mine ? (
            <>
              <p className="mb-3 text-sm text-muted">
                Você está passando o filme. Pausar, pular e legenda você controla no seu Stremio.
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(() => stopAllScreens(lp))}
                className="w-full rounded-full bg-danger px-4 py-2 text-sm font-bold text-white transition hover:brightness-95 disabled:opacity-60"
              >
                Encerrar cinema
              </button>
            </>
          ) : (
            <CinemaSlotProvider index={slot}>
              {cinemas.length > 1 && (
                <div className="mb-3 grid grid-cols-2 gap-1 rounded-xl bg-card-2 p-1">
                  {cinemas.map((c, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => setSlot(i)}
                      className={`min-w-0 rounded-lg px-2 py-1 text-left transition ${
                        slot === i ? "bg-card text-accent shadow" : "text-muted hover:text-accent"
                      }`}
                    >
                      <span className="block text-xs font-bold">Cinema {i + 1}</span>
                      <span className="block truncate text-[10px]">
                        {c.state?.active ? c.state.title : "Livre"}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setPanelOpen(true);
                }}
                className="mb-1 w-full rounded-full bg-secondary px-4 py-2 text-sm font-bold text-secondary-foreground transition hover:brightness-110"
              >
                {integrated ? "Trocar filme/série" : "Escolher filme ou série"}
              </button>
              <p className="mb-4 text-[11px] text-muted">
                Todo mundo assiste junto, sincronizado, com legenda e áudio à sua escolha. Usa os addons
                do Stremio (aba Addons).
              </p>
              <p className="mb-2 flex items-center gap-2 text-xs font-bold text-accent">
                <MonitorPlay className="h-4 w-4 text-danger" />
                YouTube
              </p>
              <p className="mb-2 text-[11px] text-muted">
                Cole o link: cada um assiste no próprio PC, sincronizado.
              </p>
              <div className="mb-4">
                <YouTubeLinkForm onDone={() => setOpen(false)} />
              </div>
              <p className="mb-2 flex items-center gap-2 text-xs font-bold text-accent">
                <MonitorPlay className="h-4 w-4 text-muted" />
                Compartilhar janela do Stremio
              </p>
              <p className="mb-2 text-[11px] text-muted">
                Pra torrents P2P locais: abra o filme no Stremio e escolha a janela dele. Você controla
                pelo seu Stremio. No seletor, deixe marcado só o Stremio no som.
                {sharingOther && " Sua transmissão atual vai parar."}
              </p>
              {error && (
                <p className="mb-3 rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">{error}</p>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(() => startCinema(lp))}
                className="w-full rounded-full bg-card-2 px-4 py-2 text-sm font-bold text-foreground transition hover:brightness-125 disabled:opacity-60"
              >
                {busy ? "Aguarde..." : "Escolher a janela"}
              </button>
            </CinemaSlotProvider>
          )}
        </div>
      )}
      {panelOpen && (
        <CinemaSlotProvider index={slot}>
          <CinemaPanel onClose={() => setPanelOpen(false)} />
        </CinemaSlotProvider>
      )}
    </div>
  );
}
