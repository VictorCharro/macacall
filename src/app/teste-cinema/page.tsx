"use client";

// TESTE TEMPORÁRIO (só na branch, nunca na master): o CinemaPanel de verdade
// fora da call, com um Cinema falso que só mostra o que seria iniciado.
import { useEffect, useState } from "react";
import { CinemaPanel } from "@/components/CinemaPanel";
import { CinemaCtxForTest } from "@/components/CinemaProvider";
import type { CinemaSync } from "@/hooks/useCinemaSync";
import { rememberWatch } from "@/lib/cinemaRecent";
import { PerfHud } from "./PerfHud";

export default function TesteCinema() {
  const [log, setLog] = useState<string>("");
  const [open, setOpen] = useState(true);
  useEffect(() => {
    rememberWatch(
      { type: "series", imdbId: "tt0903747", name: "Breaking Bad", season: 2, episode: 4, episodeId: "tt0903747:2:4", time: 750 },
      false,
    );
  }, []);
  const fake: CinemaSync = {
    state: null,
    isHost: true,
    canControl: true,
    start: (init, at) => setLog(JSON.stringify({ ...init, subtitles: init.subtitles?.length, startAt: at })),
    update: () => {},
    stop: () => {},
    setPlayer: () => {},
    failures: [],
    reportPlayback: () => {},
    syncError: null,
  };
  return (
    <CinemaCtxForTest.Provider value={[fake]}>
      <main className="p-4 text-sm">
        <button type="button" onClick={() => setOpen(true)} className="rounded bg-primary px-3 py-1 text-white">
          Abrir painel
        </button>
        <pre id="start-log" className="mt-3 whitespace-pre-wrap text-xs">{log || "nada iniciado"}</pre>
        {open && <CinemaPanel onClose={() => setOpen(false)} />}
        <PerfHud />
      </main>
    </CinemaCtxForTest.Provider>
  );
}
