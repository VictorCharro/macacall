"use client";

import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, ArrowLeft, Clapperboard, Loader2, Plus, Trash2, X } from "lucide-react";
import { CinemaCatalog } from "@/components/CinemaCatalog";
import { useCinema } from "@/components/CinemaProvider";
import { roomTime } from "@/hooks/useCinemaSync";
import {
  fmtTime,
  forgetWatch,
  streamFailed,
  useRecentWatches,
} from "@/lib/cinemaRecent";
import { youtubeIdFromStream } from "@/lib/youtube";
import {
  addAddon,
  getStreams,
  getSubtitles,
  isPlayable,
  langLabel,
  langRank,
  removeAddon,
  resetAddons,
  useAddons,
  type AddonReport,
  type StremioEpisode,
  type StremioItem,
  type StremioType,
  type StreamOption,
  type SubtitleOption,
} from "@/lib/stremio";

type Step =
  /** `detail`: volta pro catálogo já na tela desse título (voltar dos streams). */
  | { k: "browse"; detail?: StremioItem }
  /** `resumeAt`: oferece começar desse ponto (segundos). */
  | { k: "streams"; item: StremioItem; episode?: StremioEpisode; resumeAt?: number };

const MAX_SUBS = 12;

const recentItem = (r: { type: StremioType; imdbId: string; name: string; poster?: string }): StremioItem => ({
  id: r.imdbId,
  type: r.type,
  imdbId: r.imdbId,
  name: r.name,
  poster: r.poster,
});

const episodeOf = (imdbId: string, season: number, episode: number, id?: string): StremioEpisode => ({
  id: id || `${imdbId}:${season}:${episode}`,
  season,
  episode,
  title: "",
});

/**
 * Modal de escolha do cinema integrado: buscar, escolher stream/legendas, addons.
 * `initial="current"`: abre direto nos streams do que está passando (link não
 * pegou: troca sem buscar tudo de novo, e continua do mesmo ponto).
 */
export function CinemaPanel({ onClose, initial }: { onClose: () => void; initial?: "current" }) {
  const { state, canControl, start } = useCinema();
  const [tab, setTab] = useState<"watch" | "addons">("watch");
  const [step, setStep] = useState<Step>(() => {
    const s = state;
    if (initial !== "current" || !s?.active || !s.imdbId || youtubeIdFromStream(s.streamUrl)) return { k: "browse" };
    const item = recentItem({ type: s.mediaType, imdbId: s.imdbId, name: s.title, poster: s.poster });
    const episode =
      s.mediaType === "series" && s.season !== undefined && s.episode !== undefined
        ? episodeOf(s.imdbId, s.season, s.episode, s.episodeId)
        : undefined;
    return { k: "streams", item, episode, resumeAt: roomTime(s) };
  });
  const locked = Boolean(state?.active && !canControl);
  const recent = useRecentWatches();

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (typeof document === "undefined") return null;
  if (tab === "watch" && !locked && step.k === "browse") {
    return createPortal(
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
        <div className="absolute inset-0 bg-black/60" onClick={onClose} />
        <div className="relative h-[92vh] w-full max-w-[1280px] overflow-hidden rounded-2xl border border-border shadow-2xl">
          <CinemaCatalog
            recent={recent}
            onForgetRecent={forgetWatch}
            initialDetail={step.detail}
            onPlay={(item, episode, resumeAt) => setStep({ k: "streams", item, episode, resumeAt })}
            actions={
              <div className="flex items-center gap-1">
                <TabButton active onClick={() => setTab("watch")}>
                  Assistir
                </TabButton>
                <TabButton active={false} onClick={() => setTab("addons")}>
                  Addons
                </TabButton>
                <button type="button" onClick={onClose} aria-label="Fechar" className="ml-2 text-white/70 hover:text-white">
                  <X className="h-5 w-5" />
                </button>
              </div>
            }
          />
        </div>
      </div>,
      document.body,
    );
  }
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div className="relative flex max-h-[85vh] w-full max-w-3xl flex-col rounded-2xl border border-border bg-card shadow-2xl">
        <div className="flex items-center gap-3 border-b border-border-soft px-5 py-3">
          <Clapperboard className="h-5 w-5 text-secondary" />
          <p className="font-bold text-accent">Cinema</p>
          <div className="ml-4 flex gap-1 text-sm">
            {(["watch", "addons"] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTab(t)}
                className={`rounded-full px-3 py-1 font-semibold transition ${
                  tab === t ? "bg-card-2 text-accent" : "text-muted hover:text-accent"
                }`}
              >
                {t === "watch" ? "Assistir" : "Addons"}
              </button>
            ))}
          </div>
          <button type="button" onClick={onClose} aria-label="Fechar" className="ml-auto text-muted hover:text-accent">
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {tab === "addons" ? (
            <AddonsTab />
          ) : locked ? (
            <p className="text-sm text-muted">
              Só o host pode trocar o que está passando (ele não liberou o controle pra todos).
            </p>
          ) : step.k === "streams" ? (
            <Streams
              key={`${step.item.imdbId}|${step.episode?.id ?? ""}`}
              item={step.item}
              episode={step.episode}
              resumeAt={step.resumeAt}
              onBack={() => setStep({ k: "browse", detail: step.item })}
              onStart={(stream, subs, startAt) => {
                start({
                  mediaType: step.item.type,
                  imdbId: step.item.imdbId,
                  title: step.item.name,
                  poster: step.item.poster,
                  season: step.episode?.season,
                  episode: step.episode?.episode,
                  episodeId: step.episode?.id,
                  streamUrl: stream.url ?? "",
                  subtitles: subs.map((s) => ({ lang: s.lang, url: s.url })),
                }, startAt);
                onClose();
              }}
            />
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-full px-3 py-1 text-sm font-semibold transition ${
        active ? "bg-white/15 text-white" : "text-white/60 hover:text-white"
      }`}
    >
      {children}
    </button>
  );
}

function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="mb-3 flex items-center gap-1 text-sm font-semibold text-muted transition hover:text-accent"
    >
      <ArrowLeft className="h-4 w-4" /> Voltar
    </button>
  );
}

function Spinner({ label }: { label: string }) {
  return (
    <p className="flex items-center gap-2 py-6 text-sm text-muted">
      <Loader2 className="h-4 w-4 animate-spin" /> {label}
    </p>
  );
}

function Streams({
  item,
  episode,
  resumeAt,
  onBack,
  onStart,
}: {
  item: StremioItem;
  episode?: StremioEpisode;
  resumeAt?: number;
  onBack: () => void;
  onStart: (stream: StreamOption, subs: SubtitleOption[], startAt?: number) => void;
}) {
  const id = episode?.id ?? item.imdbId;
  const { state, failures } = useCinema();
  const canResumeHere = resumeAt !== undefined && resumeAt >= 30;
  const [resume, setResume] = useState(true);
  const startAt = canResumeHere && resume ? resumeAt : undefined;
  // O que está passando agora (é desse mesmo filme/episódio) e se não tocou pra alguém.
  const currentUrl =
    state?.active &&
    state.imdbId === item.imdbId &&
    state.season === episode?.season &&
    state.episode === episode?.episode
      ? state.streamUrl
      : undefined;
  const failedHere = (url?: string) => streamFailed(url) || (!!url && url === currentUrl && failures.length > 0);
  const [streams, setStreams] = useState<StreamOption[] | null>(null);
  const [subs, setSubs] = useState<SubtitleOption[] | null>(null);
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  const [error, setError] = useState(false);
  const [streamReport, setStreamReport] = useState<AddonReport[]>([]);
  const [streamsDone, setStreamsDone] = useState(false);
  const [subReport, setSubReport] = useState<AddonReport[]>([]);

  useEffect(() => {
    const ctl = new AbortController();
    getStreams(item.type, id, ctl.signal, (partial, report) => {
      setStreams(partial);
      setStreamReport(report);
    })
      .then((r) => {
        setStreams(r.streams);
        setStreamReport(r.report);
        setStreamsDone(true);
      })
      .catch(() => !ctl.signal.aborted && setError(true));
    // Não deixa um addon lento segurar a tela: depois de 20 s mostra o que já veio.
    const giveUp = setTimeout(() => setStreamsDone(true), 20_000);
    getSubtitles(item.type, id, ctl.signal)
      .then((r) => {
        setSubReport(r.report);
        const sorted = [...r.subtitles].sort((a, b) => langRank(a.lang) - langRank(b.lang));
        setSubs(sorted);
        // Padrão: até 2 por idioma, no máximo MAX_SUBS.
        const per = new Map<string, number>();
        const pick = sorted.filter((s) => {
          const n = per.get(s.lang) ?? 0;
          per.set(s.lang, n + 1);
          return n < 2;
        });
        setChosen(new Set(pick.slice(0, MAX_SUBS).map((s) => s.url)));
      })
      .catch(() => !ctl.signal.aborted && setSubs([]));
    return () => {
      clearTimeout(giveUp);
      ctl.abort();
    };
  }, [item.type, id]);

  const [showRisky, setShowRisky] = useState(false);
  const allPlayable = streams?.filter(isPlayable) ?? [];
  // Links que o próprio addon marca como "não web ready" (MKV/HEVC) quase nunca tocam: ficam atrás de um toggle.
  const good = allPlayable.filter((s) => s.webReady);
  const risky = allPlayable.filter((s) => !s.webReady);
  const playable = showRisky || good.length === 0 ? allPlayable : good;
  const torrents = streams?.filter((s) => !isPlayable(s)) ?? [];
  const httpsPage = typeof window !== "undefined" && window.location.protocol === "https:";
  const chosenSubs = (subs ?? []).filter((s) => chosen?.has(s.url));

  function toggle(url: string) {
    setChosen((cur) => {
      const next = new Set(cur);
      if (next.has(url)) next.delete(url);
      else if (next.size < MAX_SUBS) next.add(url);
      return next;
    });
  }

  return (
    <>
      <BackButton onClick={onBack} />
      <p className="mb-1 font-bold text-accent">
        {item.name}
        {episode && ` · T${episode.season} E${episode.episode}`}
      </p>
      <p className="mb-4 text-xs text-muted">Escolha um stream pra todo mundo da call assistir junto.</p>
      {canResumeHere && (
        <label className="mb-4 flex w-fit cursor-pointer items-center gap-2 rounded-full bg-card-3 px-3 py-1.5 text-xs font-semibold text-foreground">
          <input type="checkbox" checked={resume} onChange={(e) => setResume(e.target.checked)} className="accent-primary" />
          Continuar de {fmtTime(resumeAt ?? 0)}
        </label>
      )}

      {error ? (
        <p className="text-sm text-danger">Não deu pra buscar os streams.</p>
      ) : !streams || (playable.length === 0 && !streamsDone) ? (
        <>
          <Spinner label="Procurando streams nos seus addons..." />
          <Report report={streamReport} streams={streams ?? []} />
        </>
      ) : allPlayable.length === 0 ? (
        <div className="rounded-xl bg-card-3 p-4 text-sm text-muted">
          <p className="mb-1 font-semibold text-accent">Nenhum stream HTTP direto.</p>
          {torrents.length > 0
            ? `Só achei ${torrents.length} torrent(s) P2P, que o navegador não toca. Use "Compartilhar janela do Stremio" no botão de cinema, ou configure um Debrid (ex.: no Torrentio, escolha o serviço Debrid e use o link de manifest gerado).`
            : "Instale um addon de streams (ex.: Debrid) na aba Addons."}
          <Report report={streamReport} streams={streams ?? []} />
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          {playable.map((s, i) => {
            const blocked = httpsPage && !s.secure;
            return (
              <button
                key={`${s.url}-${i}`}
                type="button"
                disabled={blocked}
                onClick={() => onStart(s, chosenSubs, startAt)}
                className="flex flex-col rounded-lg bg-card-3 px-3 py-2 text-left transition hover:bg-card-2 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span className="flex items-center gap-2 text-sm font-semibold text-foreground">
                  <span className="truncate">{s.name}</span>
                  <span className="shrink-0 rounded bg-secondary/20 px-1.5 text-[10px] text-secondary">
                    {s.kind === "hls" ? "HLS" : "Direto"}
                  </span>
                  {!s.webReady && (
                    <span className="flex shrink-0 items-center gap-1 text-[10px] text-yellow-400" title="Formato que pode não tocar no navegador">
                      <AlertTriangle className="h-3 w-3" /> pode não tocar
                    </span>
                  )}
                  {blocked && <span className="shrink-0 text-[10px] text-danger">HTTP bloqueado pelo navegador</span>}
                  {failedHere(s.url) ? (
                    <span className="shrink-0 rounded bg-danger/20 px-1.5 text-[10px] text-danger">não tocou</span>
                  ) : (
                    s.url === currentUrl && (
                      <span className="shrink-0 rounded bg-primary/20 px-1.5 text-[10px] text-primary">tocando agora</span>
                    )
                  )}
                </span>
                {s.detail && <span className="mt-0.5 line-clamp-2 whitespace-pre-line text-[11px] text-muted">{s.detail}</span>}
                <span className="text-[10px] text-muted">{s.addon}</span>
              </button>
            );
          })}
          {risky.length > 0 && good.length > 0 && (
            <button
              type="button"
              onClick={() => setShowRisky((v) => !v)}
              className="mt-1 text-left text-[11px] font-semibold text-muted hover:text-accent"
            >
              {showRisky
                ? "Esconder links que provavelmente não tocam"
                : `Mostrar mais ${risky.length} link(s) que provavelmente não tocam no navegador (MKV/HEVC)`}
            </button>
          )}
          {!streamsDone && <Spinner label="Ainda procurando em outros addons..." />}
          {torrents.length > 0 && (
            <p className="mt-1 text-[11px] text-muted">
              + {torrents.length} torrent(s) P2P escondidos (só tocam no Stremio local).
            </p>
          )}
        </div>
      )}

      <div className="mt-5">
        <p className="mb-2 text-sm font-bold text-accent">Legendas</p>
        {!subs ? (
          <Spinner label="Procurando legendas..." />
        ) : subs.length === 0 ? (
          <div className="text-xs text-muted">
            Nenhuma legenda achada.
            <Report report={subReport} />
          </div>
        ) : (
          <>
            <p className="mb-2 text-[11px] text-muted">
              Cada pessoa escolhe a sua no player. Marcadas: {chosenSubs.length}/{MAX_SUBS}.
            </p>
            <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
              {subs.map((s, i) => (
                <label
                  key={s.url}
                  className={`cursor-pointer rounded-full px-2.5 py-1 text-xs font-semibold transition ${
                    chosen?.has(s.url) ? "bg-primary text-primary-foreground" : "bg-card-3 text-muted hover:text-accent"
                  }`}
                  title={s.addon}
                >
                  <input type="checkbox" className="hidden" checked={chosen?.has(s.url) ?? false} onChange={() => toggle(s.url)} />
                  {langLabel(s.lang)} {i + 1}
                </label>
              ))}
            </div>
          </>
        )}
      </div>
    </>
  );
}

/** Mostra o que cada addon respondeu, pra saber por que veio vazio. */
function Report({ report, streams }: { report: AddonReport[]; streams?: StreamOption[] }) {
  if (report.length === 0) return null;
  return (
    <ul className="mt-2 space-y-0.5 text-[11px]">
      {report.map((r, i) => (
        <li key={i} className={r.status === "error" ? "text-danger" : "text-muted"}>
          {r.addon}:{" "}
          {r.status === "error"
            ? `erro (${r.error})`
            : r.status === "skip"
              ? "não oferece isso"
              : r.status === "pending"
                ? "aguardando..."
              : streams
                ? `${streams.filter((x) => x.addon === r.addon && isPlayable(x)).length} tocável(is), ${
                    streams.filter((x) => x.addon === r.addon && !isPlayable(x)).length
                  } só torrent`
                : `${r.count} resultado(s)`}
        </li>
      ))}
    </ul>
  );
}

function AddonsTab() {
  const addons = useAddons();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function add() {
    if (!url.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await addAddon(url);
      setUrl("");
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Não deu pra ler esse addon.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <p className="mb-3 text-sm text-muted">
        Addons do Stremio ficam salvos só neste navegador. Cole o link do <code>manifest.json</code> (ou{" "}
        <code>stremio://...</code>) de addons de catálogo, streams (HTTP/Debrid) e legendas.
      </p>
      <div className="mb-2 flex gap-2">
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void add()}
          placeholder="https://.../manifest.json"
          className="min-w-0 flex-1 rounded-full bg-card-3 px-4 py-2 text-sm text-foreground outline-none placeholder:text-muted"
        />
        <button
          type="button"
          disabled={busy}
          onClick={() => void add()}
          className="flex items-center gap-1 rounded-full bg-primary px-4 py-2 text-sm font-bold text-primary-foreground disabled:opacity-60"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} Adicionar
        </button>
      </div>
      {error && <p className="mb-2 text-xs text-danger">{error}</p>}
      <div className="mt-3 flex flex-col gap-1.5">
        {addons.map((a) => (
          <div key={a.url} className="flex items-center gap-2 rounded-lg bg-card-3 px-3 py-2">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-foreground">{a.name}</p>
              <p className="truncate text-[11px] text-muted">{a.url}</p>
            </div>
            <button
              type="button"
              onClick={() => removeAddon(a.url)}
              title="Remover"
              aria-label="Remover"
              className="text-muted transition hover:text-danger"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        ))}
        {addons.length === 0 && <p className="text-sm text-muted">Nenhum addon instalado.</p>}
      </div>
      <button type="button" onClick={resetAddons} className="mt-3 text-xs font-semibold text-muted hover:text-accent">
        Restaurar addons padrão
      </button>
    </>
  );
}
