"use client";

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, ArrowLeft, Clapperboard, Loader2, Plus, Search, Trash2, X } from "lucide-react";
import { useCinema } from "@/components/CinemaProvider";
import {
  addAddon,
  getMeta,
  getStreams,
  getSubtitles,
  isPlayable,
  langLabel,
  langRank,
  removeAddon,
  resetAddons,
  searchCatalog,
  useAddons,
  type AddonReport,
  type CatalogProgress,
  type StremioEpisode,
  type StremioItem,
  type StremioType,
  type StreamOption,
  type SubtitleOption,
} from "@/lib/stremio";

type Step =
  | { k: "browse" }
  | { k: "episodes"; item: StremioItem; episodes: StremioEpisode[] | null }
  | { k: "streams"; item: StremioItem; episode?: StremioEpisode };

const MAX_SUBS = 12;

/** Modal de escolha do cinema integrado: buscar, escolher stream/legendas, addons. */
export function CinemaPanel({ onClose }: { onClose: () => void }) {
  const { state, canControl, start } = useCinema();
  const [tab, setTab] = useState<"watch" | "addons">("watch");
  const [step, setStep] = useState<Step>({ k: "browse" });
  const locked = Boolean(state?.active && !canControl);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (typeof document === "undefined") return null;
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
          ) : step.k === "browse" ? (
            <Browse onPick={(item) => {
              if (item.type === "movie") setStep({ k: "streams", item });
              else setStep({ k: "episodes", item, episodes: null });
            }} />
          ) : step.k === "episodes" ? (
            <Episodes
              step={step}
              onLoaded={(episodes) => setStep({ ...step, episodes })}
              onBack={() => setStep({ k: "browse" })}
              onPick={(episode) => setStep({ k: "streams", item: step.item, episode })}
            />
          ) : (
            <Streams
              item={step.item}
              episode={step.episode}
              onBack={() =>
                setStep(
                  step.episode
                    ? { k: "episodes", item: step.item, episodes: [] }
                    : { k: "browse" },
                )
              }
              onStart={(stream, subs) => {
                start({
                  mediaType: step.item.type,
                  imdbId: step.item.imdbId,
                  title: step.item.name,
                  poster: step.item.poster,
                  season: step.episode?.season,
                  episode: step.episode?.episode,
                  streamUrl: stream.url ?? "",
                  subtitles: subs.map((s) => ({ lang: s.lang, url: s.url })),
                });
                onClose();
              }}
            />
          )}
        </div>
      </div>
    </div>,
    document.body,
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

function Browse({ onPick }: { onPick: (item: StremioItem) => void }) {
  const addons = useAddons();
  const [type, setType] = useState<StremioType>("movie");
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [res, setRes] = useState<{ key: string; p: CatalogProgress | null; error: boolean }>({
    key: "",
    p: null,
    error: false,
  });
  const key = `${type}|${debounced}|${addons.map((a) => a.url).join(",")}`;
  const current = res.key === key ? res : null;
  const progress = current?.p ?? null;
  const items = progress?.items ?? [];
  const searching = !current || (progress?.pending ?? 1) > 0;
  const error = Boolean(current?.error) && items.length === 0;

  useEffect(() => {
    const id = setTimeout(() => setDebounced(query), 300);
    return () => clearTimeout(id);
  }, [query]);

  useEffect(() => {
    const ctl = new AbortController();
    const update = (p: CatalogProgress) => setRes({ key, p, error: false });
    searchCatalog(type, debounced, ctl.signal, update)
      .then((p) => {
        // Todos os addons com catálogo falharam: mostra o erro em vez de "Nada encontrado".
        const anyOk = p.items.length > 0 || p.failed.length === 0;
        setRes({ key, p, error: !anyOk });
      })
      .catch(() => {
        if (!ctl.signal.aborted) setRes({ key, p: null, error: true });
      });
    return () => ctl.abort();
  }, [type, debounced, key]);

  return (
    <>
      <div className="mb-4 flex items-center gap-2">
        <div className="flex rounded-full bg-card-3 p-0.5 text-sm">
          {(["movie", "series"] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setType(t)}
              className={`rounded-full px-3 py-1 font-semibold transition ${
                type === t ? "bg-primary text-primary-foreground" : "text-muted hover:text-accent"
              }`}
            >
              {t === "movie" ? "Filmes" : "Séries"}
            </button>
          ))}
        </div>
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={type === "movie" ? "Buscar filme..." : "Buscar série..."}
            className="w-full rounded-full bg-card-3 py-2 pl-9 pr-3 text-sm text-foreground outline-none placeholder:text-muted"
          />
        </div>
      </div>
      {error ? (
        <p className="text-sm text-danger">Não deu pra buscar. Confira os addons e tente de novo.</p>
      ) : items.length === 0 ? (
        searching ? (
          <Spinner label="Buscando..." />
        ) : (
          <p className="text-sm text-muted">Nada encontrado.</p>
        )
      ) : (
        <>
          <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-5">
            {items.map((i) => (
              <button
                key={i.imdbId}
                type="button"
                onClick={() => onPick(i)}
                className="group text-left"
                title={i.name}
              >
                <div className="aspect-[2/3] overflow-hidden rounded-lg bg-card-3 ring-primary transition group-hover:ring-2">
                  {i.poster && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={i.poster} alt="" loading="lazy" className="h-full w-full object-cover" />
                  )}
                </div>
                <p className="mt-1 truncate text-xs font-semibold text-foreground">{i.name}</p>
                {i.year && <p className="text-[11px] text-muted">{i.year}</p>}
              </button>
            ))}
          </div>
          {searching ? (
            <p className="mt-3 flex items-center gap-2 text-xs text-muted">
              <Loader2 className="h-3 w-3 animate-spin" /> Buscando em mais addons...
            </p>
          ) : (
            progress && progress.failed.length > 0 && (
              <p className="mt-3 text-xs text-muted">Sem resposta de: {progress.failed.join(", ")}.</p>
            )
          )}
        </>
      )}
    </>
  );
}

function Episodes({
  step,
  onLoaded,
  onBack,
  onPick,
}: {
  step: Extract<Step, { k: "episodes" }>;
  onLoaded: (e: StremioEpisode[]) => void;
  onBack: () => void;
  onPick: (e: StremioEpisode) => void;
}) {
  const [season, setSeason] = useState<number | null>(null);
  const { episodes, item } = step;

  useEffect(() => {
    if (episodes && episodes.length > 0) return;
    const ctl = new AbortController();
    getMeta("series", item.imdbId, ctl.signal)
      .then((m) => onLoaded(m.episodes))
      .catch(() => {
        if (!ctl.signal.aborted) onLoaded([]);
      });
    return () => ctl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.imdbId]);

  const seasons = useMemo(() => [...new Set((episodes ?? []).map((e) => e.season))], [episodes]);
  const active = season ?? seasons.find((s) => s > 0) ?? seasons[0] ?? 1;

  return (
    <>
      <BackButton onClick={onBack} />
      <p className="mb-3 font-bold text-accent">{item.name}</p>
      {!episodes ? (
        <Spinner label="Carregando episódios..." />
      ) : episodes.length === 0 ? (
        <p className="text-sm text-muted">Nenhum episódio encontrado.</p>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap gap-1">
            {seasons.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setSeason(s)}
                className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                  s === active ? "bg-primary text-primary-foreground" : "bg-card-3 text-muted hover:text-accent"
                }`}
              >
                {s === 0 ? "Especiais" : `Temporada ${s}`}
              </button>
            ))}
          </div>
          <div className="flex flex-col gap-1">
            {episodes
              .filter((e) => e.season === active)
              .map((e) => (
                <button
                  key={e.id}
                  type="button"
                  onClick={() => onPick(e)}
                  className="flex items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition hover:bg-card-2"
                >
                  <span className="w-8 shrink-0 text-muted">{e.episode}</span>
                  <span className="truncate text-foreground">{e.title}</span>
                </button>
              ))}
          </div>
        </>
      )}
    </>
  );
}

function Streams({
  item,
  episode,
  onBack,
  onStart,
}: {
  item: StremioItem;
  episode?: StremioEpisode;
  onBack: () => void;
  onStart: (stream: StreamOption, subs: SubtitleOption[]) => void;
}) {
  const id = episode?.id ?? item.imdbId;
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
                onClick={() => onStart(s, chosenSubs)}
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
