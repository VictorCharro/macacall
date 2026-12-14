"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { MonitorPlay, X } from "lucide-react";
import { useCinema } from "@/components/CinemaProvider";
import {
  youtubeIdFrom,
  youtubeStartFrom,
  youtubeThumb,
  youtubeTitle,
  youtubeWatchUrl,
} from "@/lib/youtube";

/** Campo "cole o link do YouTube" que começa (ou troca) o vídeo do cinema. */
export function YouTubeLinkForm({ onDone }: { onDone: () => void }) {
  const cinema = useCinema();
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    const id = youtubeIdFrom(link);
    if (!id) {
      setError("Não reconheci esse link do YouTube.");
      return;
    }
    setBusy(true);
    setError(null);
    const title = (await youtubeTitle(id)) ?? "Vídeo do YouTube";
    cinema.start({
      mediaType: "movie",
      imdbId: "",
      title,
      poster: youtubeThumb(id),
      streamUrl: youtubeWatchUrl(id),
      subtitles: [],
    });
    const at = youtubeStartFrom(link);
    if (at > 0) setTimeout(() => cinema.update({ currentTime: at }), 300);
    setBusy(false);
    setLink("");
    onDone();
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <input
        value={link}
        onChange={(e) => setLink(e.target.value)}
        placeholder="Cole o link do YouTube"
        className="mb-2 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none placeholder:text-muted focus:border-primary"
      />
      {error && <p className="mb-2 text-xs text-danger">{error}</p>}
      <button
        type="submit"
        disabled={busy || !link.trim()}
        className="flex w-full items-center justify-center gap-2 rounded-full bg-danger px-4 py-2 text-sm font-bold text-white transition hover:brightness-110 disabled:opacity-60"
      >
        <MonitorPlay className="h-4 w-4" />
        {busy ? "Abrindo..." : "Assistir junto"}
      </button>
    </form>
  );
}

/** Janela pra trocar o vídeo do YouTube durante o cinema. */
export function YouTubeLinkModal({ onClose }: { onClose: () => void }) {
  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm rounded-2xl border border-border bg-card p-4 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <p className="flex items-center gap-2 text-sm font-bold text-accent">
            <MonitorPlay className="h-4 w-4 text-danger" /> Trocar vídeo do YouTube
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
        <YouTubeLinkForm onDone={onClose} />
      </div>
    </div>,
    document.body,
  );
}
