"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { CinemaCatalog } from "@/components/CinemaCatalog";
import { metahub } from "@/lib/cinemaCatalog";
import { useRecentWatches, type RecentWatch } from "@/lib/cinemaRecent";

/**
 * PRÉVIA (só na branch): o catálogo novo do Cinema fora da call, pra aprovar o
 * visual. Some quando o catálogo for ligado no painel de verdade.
 */
const DEMO_RECENT: RecentWatch[] = [
  {
    type: "series",
    imdbId: "tt0903747",
    name: "Breaking Bad",
    poster: metahub.poster("tt0903747"),
    season: 2,
    episode: 4,
    time: 750,
    at: 0,
  },
  { type: "movie", imdbId: "tt1375666", name: "A Origem", poster: metahub.poster("tt1375666"), time: 2280, at: 0 },
  { type: "series", imdbId: "tt2861424", name: "Rick and Morty", poster: metahub.poster("tt2861424"), season: 1, episode: 3, time: 400, at: 0 },
];

export default function CinemaPreviewPage() {
  const real = useRecentWatches();
  const [toast, setToast] = useState<string | null>(null);
  const recent = real.length ? real : DEMO_RECENT;

  return (
    <main className="fixed inset-0 flex items-center justify-center bg-stage p-4">
      <div className="absolute inset-0 bg-black/60" />
      <div className="relative h-[92vh] w-full max-w-[1280px] overflow-hidden rounded-2xl border border-border shadow-2xl">
        <CinemaCatalog
          recent={recent}
          onPlay={(item, ep, at) =>
            setToast(
              `Aqui abre a escolha de stream: ${item.name}${ep ? ` T${ep.season} E${ep.episode}` : ""}${
                at ? " (continuando de onde parou)" : ""
              }`,
            )
          }
          actions={
            <div className="flex items-center gap-2">
              <span className="rounded-full bg-white/15 px-3 py-1 text-sm font-semibold text-white">Assistir</span>
              <span className="rounded-full px-3 py-1 text-sm font-semibold text-white/60">Addons</span>
              <span className="ml-1 text-white/70">
                <X className="h-5 w-5" />
              </span>
            </div>
          }
        />
      </div>
      {toast && (
        <button
          type="button"
          onClick={() => setToast(null)}
          className="fixed bottom-6 left-1/2 z-[80] -translate-x-1/2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white shadow-xl"
        >
          {toast}
        </button>
      )}
    </main>
  );
}
