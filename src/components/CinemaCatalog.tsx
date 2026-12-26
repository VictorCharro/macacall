"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Info,
  Loader2,
  Play,
  Search,
  Star,
  Volume2,
  VolumeX,
  X,
  Film,
  LayoutGrid,
} from "lucide-react";
import { canResume, fmtTime, type RecentWatch } from "@/lib/cinemaRecent";
import { searchCatalog, type StremioEpisode, type StremioItem } from "@/lib/stremio";
import {
  findPortuguese,
  getDetails,
  imgSrc,
  loadCategories,
  loadCategoryPage,
  loadRows,
  localize,
  metahub,
  type CatalogEpisode,
  type CatalogMeta,
  type CatalogRow,
  type Category,
} from "@/lib/cinemaCatalog";
import { loadYouTubeApi, YT_STATE, type YTPlayer } from "@/lib/youtube";

/**
 * Catálogo do Cinema no estilo das plataformas de streaming (visual do
 * MacaCall): destaque com fundo e trailer, fileiras rolando pro lado, prévia
 * ao passar o mouse e tela do título com sinopse, elenco, trailer e episódios.
 * Escolher o que assistir chama `onPlay`; os streams continuam vindo dos addons.
 */
export type CinemaCatalogProps = {
  onPlay: (item: StremioItem, episode?: StremioEpisode, resumeAt?: number) => void;
  recent: RecentWatch[];
  onForgetRecent?: (imdbId: string) => void;
  /** Botões do canto direito do topo (abas, fechar). */
  actions?: ReactNode;
  /** Abre já na tela desse título (voltar dos streams). */
  initialDetail?: StremioItem;
};

const HOVER_DELAY_MS = 450;

/** Minúsculo, sem acento e sem pontuação, pra comparar título com a busca. */
function norm(s: string) {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** 0 = título igual à busca, 1 = começa com ela, 2 = tem todas as palavras, 3 = resto. */
function matchRank(name: string, q: string) {
  const n = norm(name);
  if (n === q) return 0;
  if (n.startsWith(q)) return 1;
  const words = q.split(" ");
  return words.every((w) => n.includes(w)) ? 2 : 3;
}

/**
 * Filmes e séries juntos, do mais parecido com a busca pro menos: os dois
 * tipos entram intercalados (pra série não ficar depois de 20 filmes que só
 * têm uma palavra parecida, ex.: Death Note) e o mais parecido sobe.
 */
function rankResults(query: string, movies: StremioItem[], series: StremioItem[]): StremioItem[] {
  const q = norm(query);
  const mixed: StremioItem[] = [];
  for (let i = 0; i < Math.max(movies.length, series.length); i++) {
    if (series[i]) mixed.push(series[i]);
    if (movies[i]) mixed.push(movies[i]);
  }
  return mixed
    .map((item, i) => ({ item, i, r: Math.min(matchRank(item.name, q), matchRank(localize(item as CatalogMeta).name, q)) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.item);
}

type ResultKind = "all" | "movie" | "series";
const TRAILER_DELAY_MS = 3000;



/** Nome/sinopse em português quando algum addon tem, e fundo do metahub se faltar. */
function show(m: CatalogMeta) {
  const l = localize(m);
  return { ...l, background: l.background ?? metahub.background(m.imdbId) };
}

const asMeta = (r: RecentWatch): CatalogMeta => ({
  id: r.imdbId,
  type: r.type,
  imdbId: r.imdbId,
  name: r.name,
  poster: r.poster,
  background: metahub.background(r.imdbId),
});

function MetaLine({ m, className = "" }: { m: CatalogMeta; className?: string }) {
  const parts: ReactNode[] = [];
  if (m.rating) {
    parts.push(
      <span key="r" className="inline-flex items-center gap-1 font-bold text-secondary">
        <Star className="h-3.5 w-3.5 fill-current" />
        {m.rating}
      </span>,
    );
  }
  if (m.year) parts.push(<span key="y">{m.year}</span>);
  if (m.runtime) parts.push(<span key="t">{m.runtime}</span>);
  parts.push(
    <span key="k" className="rounded border border-white/25 px-1.5 text-[11px] font-semibold uppercase tracking-wide">
      {m.type === "series" ? "Série" : "Filme"}
    </span>,
  );
  return <div className={`flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm text-white/80 ${className}`}>{parts}</div>;
}

/* ----------------------------------- raiz ---------------------------------- */

export function CinemaCatalog({ onPlay, recent, onForgetRecent, actions, initialDetail }: CinemaCatalogProps) {
  const [rows, setRows] = useState<CatalogRow[] | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<CatalogMeta[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [detail, setDetail] = useState<CatalogMeta | null>(initialDetail ?? null);
  const [hover, setHover] = useState<{ item: CatalogMeta; rect: DOMRect; bounds: DOMRect } | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [category, setCategory] = useState<Category | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const hoverTimer = useRef<number | undefined>(undefined);
  const hideTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const ac = new AbortController();
    loadRows(ac.signal, setRows).catch(() => {});
    let alive = true;
    loadCategories()
      .then((c) => alive && setCategories(c))
      .catch(() => {});
    return () => {
      alive = false;
      ac.abort();
    };
  }, []);

  // Escolher categoria limpa a busca e vice-versa (um filtro por vez).
  const onQuery = useCallback((q: string) => {
    setQuery(q);
    if (q.trim()) setCategory(null);
  }, []);
  const pickCategory = useCallback((c: Category | null) => {
    setQuery("");
    setCategory(c);
    scrollRef.current?.scrollTo({ top: 0 });
  }, []);
  const pickGenre = useCallback(
    (genre: string) => {
      const c = categories.find((x) => x.sources.some((s) => s.value === genre));
      if (c) pickCategory(c);
    },
    [categories, pickCategory],
  );

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults(null);
      setSearching(false);
      return;
    }
    const ac = new AbortController();
    setSearching(true);
    const t = window.setTimeout(() => {
      const lists: Record<string, StremioItem[]> = { movie: [], series: [] };
      const show = () => setResults(rankResults(q, lists.movie, lists.series));
      Promise.all(
        (["movie", "series"] as const).map((type) =>
          searchCatalog(type, q, ac.signal, (p) => {
            lists[type] = p.items;
            show();
          }),
        ),
      )
        .catch(() => {})
        .finally(() => {
          if (!ac.signal.aborted) setSearching(false);
        });
    }, 300);
    return () => {
      clearTimeout(t);
      ac.abort();
    };
  }, [query]);

  const cancelHover = useCallback(() => {
    clearTimeout(hoverTimer.current);
    clearTimeout(hideTimer.current);
    setHover(null);
  }, []);

  const onCardEnter = useCallback((item: CatalogMeta, el: HTMLElement) => {
    clearTimeout(hoverTimer.current);
    clearTimeout(hideTimer.current);
    hoverTimer.current = window.setTimeout(() => {
      const bounds = rootRef.current?.getBoundingClientRect();
      if (bounds) setHover({ item, rect: el.getBoundingClientRect(), bounds });
    }, HOVER_DELAY_MS);
  }, []);

  const onCardLeave = useCallback(() => {
    clearTimeout(hoverTimer.current);
    hideTimer.current = window.setTimeout(() => setHover(null), 150);
  }, []);

  const openDetail = useCallback(
    (item: CatalogMeta) => {
      cancelHover();
      setDetail(item);
    },
    [cancelHover],
  );

  const play = useCallback(
    (item: CatalogMeta) => {
      cancelHover();
      if (item.type === "movie") {
        const r = recent.find((x) => x.imdbId === item.imdbId);
        onPlay(item, undefined, canResume(r) ? r!.time : undefined);
      } else {
        // Série: escolher o episódio na tela do título.
        setDetail(item);
      }
    },
    [cancelHover, onPlay, recent],
  );

  useEffect(() => () => {
    clearTimeout(hoverTimer.current);
    clearTimeout(hideTimer.current);
  }, []);

  // Destaque: 5 títulos sorteados entre os 20 primeiros da 1ª fileira (muda a cada abertura).
  const [seed] = useState(() => Math.random());
  const first = rows?.[0]?.items;
  const featured = useMemo(() => {
    const pool = (first ?? []).slice(0, 20);
    if (pool.length <= 5) return pool;
    const start = Math.floor(seed * pool.length);
    return Array.from({ length: 5 }, (_, i) => pool[(start + i * 3) % pool.length]).filter(
      (m, i, a) => a.findIndex((x) => x.imdbId === m.imdbId) === i,
    );
  }, [first, seed]);

  return (
    <div ref={rootRef} className="relative flex h-full min-h-0 flex-col bg-card">
      <div
        ref={scrollRef}
        onScroll={hover ? cancelHover : undefined}
        className="scroll-hover min-h-0 flex-1 overflow-y-auto overflow-x-hidden"
      >
        <TopBar
          query={query}
          onQuery={onQuery}
          actions={actions}
          overHero={!results && !category}
          categories={categories}
          category={category}
          onCategory={pickCategory}
        />
        {results ? (
          <ResultsGrid
            results={results}
            loading={searching}
            loadingText="Buscando..."
            onEnter={onCardEnter}
            onLeave={onCardLeave}
            onOpen={openDetail}
          />
        ) : category ? (
          <CategoryView
            key={category.key}
            category={category}
            categories={categories}
            onCategory={pickCategory}
            onEnter={onCardEnter}
            onLeave={onCardLeave}
            onOpen={openDetail}
          />
        ) : (
          <>
            <Hero items={featured} paused={Boolean(detail)} onPlay={play} onInfo={openDetail} />
            <div className="relative z-10 -mt-16 space-y-7 pb-8">
              {recent.length > 0 && (
                <ContinueRow recent={recent} onPick={(r) => openDetail(asMeta(r))} onForget={onForgetRecent} />
              )}
              {categories.length > 0 && (
                <section className="px-6">
                  <h3 className="mb-2 text-lg font-bold text-white">Categorias</h3>
                  <CategoryChips categories={categories} active={null} onPick={pickCategory} />
                </section>
              )}
              {rows === null || rows.length === 0 ? (
                <RowSkeleton />
              ) : (
                rows.map((r) => (
                  <PosterRow
                    key={r.key}
                    row={r}
                    onMore={r.genre && categories.length ? pickGenre : undefined}
                    onEnter={onCardEnter}
                    onLeave={onCardLeave}
                    onOpen={openDetail}
                  />
                ))
              )}
            </div>
          </>
        )}
      </div>

      {hover && !detail && (
        <HoverCard
          item={hover.item}
          rect={hover.rect}
          bounds={hover.bounds}
          onKeep={() => clearTimeout(hideTimer.current)}
          onLeave={() => setHover(null)}
          onPlay={() => play(hover.item)}
          onInfo={() => openDetail(hover.item)}
        />
      )}

      {detail && (
        <Detail
          item={detail}
          recent={recent.find((r) => r.imdbId === detail.imdbId)}
          onClose={() => setDetail(null)}
          onPlay={onPlay}
        />
      )}
    </div>
  );
}

/* ---------------------------------- topo ----------------------------------- */

const TopBar = memo(function TopBar({
  query,
  onQuery,
  actions,
  overHero,
  categories,
  category,
  onCategory,
}: {
  query: string;
  onQuery: (q: string) => void;
  actions?: ReactNode;
  overHero: boolean;
  categories: Category[];
  category: Category | null;
  onCategory: (c: Category | null) => void;
}) {
  return (
    <div
      className={`sticky top-0 z-30 flex items-center gap-3 px-6 py-3 ${
        overHero ? "-mb-[60px] bg-gradient-to-b from-black/80 to-transparent" : "bg-card"
      }`}
    >
      <Clapperboard className="h-5 w-5 text-secondary" />
      <p className="font-bold text-white">Cinema</p>
      <div className="ml-auto flex items-center gap-3">
        {categories.length > 0 && <CategoryMenu categories={categories} active={category} onPick={onCategory} />}
        <label className="flex w-64 items-center gap-2 rounded-full border border-white/15 bg-black/55 px-3 py-1.5 text-sm focus-within:border-white/40">
          <Search className="h-4 w-4 text-white/60" />
          <input
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            placeholder="Filmes, séries..."
            className="min-w-0 flex-1 bg-transparent text-white outline-none placeholder:text-white/50"
          />
          {query && (
            <button type="button" onClick={() => onQuery("")} aria-label="Limpar" className="text-white/60 hover:text-white">
              <X className="h-4 w-4" />
            </button>
          )}
        </label>
        {actions}
      </div>
    </div>
  );
});

/* --------------------------------- destaque -------------------------------- */

const Hero = memo(function Hero({
  items,
  paused,
  onPlay,
  onInfo,
}: {
  items: CatalogMeta[];
  paused: boolean;
  onPlay: (m: CatalogMeta) => void;
  onInfo: (m: CatalogMeta) => void;
}) {
  const [idx, setIdx] = useState(0);
  const [full, setFull] = useState<CatalogMeta | null>(null);
  const [trailerOn, setTrailerOn] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const [muted, setMuted] = useState(true);
  // Rolou pras fileiras: o trailer pausa (vídeo tocando escondido gasta placa
  // de vídeo e processador à toa) e volta de onde parou ao subir.
  const [inView, setInView] = useState(true);
  const boxRef = useRef<HTMLDivElement>(null);
  const base = items[idx];

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setInView(e.intersectionRatio > 0.35), { threshold: [0, 0.35, 1] });
    io.observe(el);
    return () => io.disconnect();
  }, [base]);

  useEffect(() => {
    setFull(null);
    setTrailerOn(false);
    setPlaying(false);
    setFailed(false);
    setMuted(true);
    if (!base) return;
    let alive = true;
    getDetails(base.type, base.imdbId)
      .then((d) => {
        if (alive && d.meta) setFull({ ...d.meta, ...stripEmpty(base) });
      })
      .catch(() => {});
    const t = window.setTimeout(() => setTrailerOn(true), TRAILER_DELAY_MS);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [base]);

  const onTrailer = useCallback((st: "playing" | "error") => {
    if (st === "playing") setPlaying(true);
    else setFailed(true);
  }, []);

  if (!base) {
    return <div className="h-[58vh] min-h-[340px] animate-pulse bg-card-2" />;
  }
  const item = show(full ?? base);
  const trailer = trailerOn && !failed ? item.trailer : undefined;
  const active = !paused && inView;
  const visible = Boolean(trailer && playing);
  const trailerIds = item.trailers ?? (item.trailer ? [item.trailer] : []);

  return (
    <div ref={boxRef} className="relative h-[58vh] min-h-[340px] overflow-hidden bg-black">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        {...imgSrc(item.background, "backdrop")}
        sizes="min(100vw, 1280px)"
        alt=""
        decoding="async"
        className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-1000 ${
          visible ? "opacity-0" : "opacity-100"
        }`}
      />
      {trailer && (
        <TrailerBg key={trailer} ids={trailerIds} muted={muted} visible={visible} active={active} onState={onTrailer} />
      )}
      <div className="absolute inset-0 bg-gradient-to-r from-card via-card/60 to-transparent" />
      <div className="absolute inset-x-0 bottom-0 h-40 bg-gradient-to-t from-card to-transparent" />

      <div className="absolute bottom-24 left-6 max-w-[46%] space-y-3">
        <Title m={item} className="max-h-28 max-w-[340px]" textClass="text-4xl" />
        <MetaLine m={item} />
        {item.genres && <p className="text-sm text-white/70">{item.genres.slice(0, 3).join(" • ")}</p>}
        {item.description && <p className="line-clamp-3 text-[15px] leading-relaxed text-white/90">{item.description}</p>}
        <div className="flex gap-2 pt-1">
          <button
            type="button"
            onClick={() => onPlay(item)}
            className="flex items-center gap-2 rounded-lg bg-white px-5 py-2 font-bold text-black transition hover:bg-white/80"
          >
            <Play className="h-5 w-5 fill-current" />
            Assistir
          </button>
          <button
            type="button"
            onClick={() => onInfo(item)}
            className="flex items-center gap-2 rounded-lg bg-white/25 px-5 py-2 font-bold text-white transition-colors hover:bg-white/35"
          >
            <Info className="h-5 w-5" />
            Mais informações
          </button>
        </div>
      </div>

      <div className="absolute bottom-24 right-6 flex items-center gap-3">
        {visible && (
          <button
            type="button"
            onClick={() => setMuted(!muted)}
            aria-label={muted ? "Ligar som do trailer" : "Tirar som do trailer"}
            className="rounded-full border border-white/40 p-2 text-white hover:bg-white/10"
          >
            {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
          </button>
        )}
        <div className="flex gap-1.5">
          {items.map((m, i) => (
            <button
              key={m.imdbId}
              type="button"
              aria-label={m.name}
              onClick={() => setIdx(i)}
              className={`h-1.5 rounded-full transition-all ${i === idx ? "w-6 bg-white" : "w-3 bg-white/35 hover:bg-white/60"}`}
            />
          ))}
        </div>
      </div>
    </div>
  );
});

/**
 * Trailer de fundo (sem som, sem controles) pelo player do YouTube: só aparece
 * quando começa a tocar; se o vídeo não puder tocar (bloqueado no país, sem
 * embed), fica o fundo parado.
 */
function TrailerBg({
  ids,
  muted,
  visible,
  active,
  onState,
}: {
  ids: string[];
  muted: boolean;
  visible: boolean;
  /** false: pausa (fora da tela ou tela do título aberta). */
  active: boolean;
  onState: (s: "playing" | "error") => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const player = useRef<YTPlayer | null>(null);
  const cb = useRef(onState);
  const activeRef = useRef(active);
  useEffect(() => {
    cb.current = onState;
    activeRef.current = active;
  });

  const [n, setN] = useState(0);
  const id = ids[n];

  useEffect(() => {
    if (!id) {
      cb.current("error");
      return;
    }
    let alive = true;
    const el = document.createElement("div");
    host.current?.appendChild(el);
    loadYouTubeApi()
      .then((YT) => {
        if (!alive) return;
        player.current = new YT.Player(el, {
          videoId: id,
          width: "100%",
          height: "100%",
          playerVars: {
            autoplay: activeRef.current ? 1 : 0,
            mute: 1,
            controls: 0,
            loop: 1,
            playlist: id,
            rel: 0,
            playsinline: 1,
            iv_load_policy: 3,
            disablekb: 1,
            fs: 0,
          },
          events: {
            onReady: () => {
              player.current?.mute();
              if (activeRef.current) player.current?.playVideo();
              else player.current?.pauseVideo();
            },
            onStateChange: (e) => {
              if (e.data === YT_STATE.PLAYING) cb.current("playing");
            },
            // Esse não toca (bloqueado, sem embed): tenta o próximo trailer.
            onError: () => setN((x) => x + 1),
          },
        });
      })
      .catch(() => cb.current("error"));
    return () => {
      alive = false;
      player.current?.destroy();
      player.current = null;
      el.remove();
    };
  }, [id]);

  useEffect(() => {
    const p = player.current;
    if (!p) return;
    if (muted) p.mute();
    else p.unMute();
  }, [muted]);

  useEffect(() => {
    const p = player.current;
    if (!p) return;
    try {
      if (active) p.playVideo();
      else p.pauseVideo();
    } catch {
      // player ainda não pronto: o onReady olha `activeRef`.
    }
  }, [active]);

  return (
    <div
      ref={host}
      className={`pointer-events-none absolute left-1/2 top-1/2 aspect-video w-[135%] -translate-x-1/2 -translate-y-1/2 transition-opacity duration-1000 [&>iframe]:h-full [&>iframe]:w-full ${
        visible ? "opacity-100" : "opacity-0"
      }`}
    />
  );
}

function Title({
  m,
  className = "",
  textClass = "text-2xl",
}: {
  m: CatalogMeta & { ptName?: boolean };
  className?: string;
  textClass?: string;
}) {
  const [broken, setBroken] = useState(false);
  // Logo do Cinemeta tem o nome em inglês: quando há nome em português, vai o texto.
  if (m.logo && !broken && !m.ptName) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={m.logo}
        alt={m.name}
        onError={() => setBroken(true)}
        className={`object-contain object-left drop-shadow-[0_2px_8px_rgba(0,0,0,0.6)] ${className}`}
      />
    );
  }
  return <h2 className={`font-black leading-tight text-white drop-shadow ${textClass}`}>{m.name}</h2>;
}

/* --------------------------------- fileiras -------------------------------- */

type CardHandlers = {
  onEnter: (m: CatalogMeta, el: HTMLElement) => void;
  onLeave: () => void;
  onOpen: (m: CatalogMeta) => void;
};

function Scroller({ title, children, onMore }: { title: string; children: ReactNode; onMore?: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const by = (dir: number) => ref.current?.scrollBy({ left: dir * ref.current.clientWidth * 0.85, behavior: "smooth" });
  return (
    // Fileira fora da tela não é desenhada (content-visibility); o tamanho
    // reservado evita a barra de rolagem pular.
    <section className="group/row [contain-intrinsic-block-size:auto_265px] [content-visibility:auto]">
      <div className="mb-2 flex items-baseline gap-3 px-6">
        <h3 className="text-lg font-bold text-white">{title}</h3>
        {onMore && (
          <button
            type="button"
            onClick={onMore}
            className="flex items-center text-sm font-semibold text-secondary hover:underline"
          >
            Ver tudo
            <ChevronRight className="h-4 w-4" />
          </button>
        )}
      </div>
      <div className="relative">
        <div ref={ref} className="no-scrollbar flex gap-2 overflow-x-auto scroll-smooth px-6 pb-1">
          {children}
        </div>
        <button
          type="button"
          aria-label="Voltar"
          onClick={() => by(-1)}
          className="absolute inset-y-0 left-0 hidden w-10 items-center justify-center bg-gradient-to-r from-card to-transparent text-white group-hover/row:flex"
        >
          <ChevronLeft className="h-7 w-7" />
        </button>
        <button
          type="button"
          aria-label="Avançar"
          onClick={() => by(1)}
          className="absolute inset-y-0 right-0 hidden w-10 items-center justify-center bg-gradient-to-l from-card to-transparent text-white group-hover/row:flex"
        >
          <ChevronRight className="h-7 w-7" />
        </button>
      </div>
    </section>
  );
}

const PosterRow = memo(function PosterRow({
  row,
  onMore,
  ...h
}: { row: CatalogRow; onMore?: (genre: string) => void } & CardHandlers) {
  const genre = row.genre;
  return (
    <Scroller title={row.title} onMore={onMore && genre ? () => onMore(genre) : undefined}>
      {row.items.map((m) => (
        <PosterCard key={m.imdbId} m={m} {...h} />
      ))}
    </Scroller>
  );
});

const PosterCard = memo(function PosterCard({ m, onEnter, onLeave, onOpen, wide = false }: { m: CatalogMeta; wide?: boolean } & CardHandlers) {
  const [broken, setBroken] = useState(false);
  return (
    <button
      type="button"
      onMouseEnter={(e) => onEnter(m, e.currentTarget)}
      onMouseLeave={onLeave}
      onClick={() => onOpen(m)}
      className={`relative shrink-0 overflow-hidden rounded-md bg-card-2 transition-shadow hover:ring-2 hover:ring-white/70 ${
        wide ? "aspect-[2/3] w-full" : "aspect-[2/3] w-[150px]"
      }`}
    >
      {m.poster && !broken ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          {...imgSrc(m.poster, "poster")}
          sizes={wide ? "200px" : "150px"}
          alt={m.name}
          loading="lazy"
          decoding="async"
          onError={() => setBroken(true)}
          className="h-full w-full object-cover"
        />
      ) : (
        <span className="flex h-full items-center justify-center p-2 text-center text-sm font-semibold text-muted">{m.name}</span>
      )}
    </button>
  );
});

function ContinueRow({
  recent,
  onPick,
  onForget,
}: {
  recent: RecentWatch[];
  onPick: (r: RecentWatch) => void;
  onForget?: (imdbId: string) => void;
}) {
  return (
    <Scroller title="Continuar assistindo">
      {recent.map((r) => (
        <div key={r.imdbId} className="group/card relative w-[260px] shrink-0">
          <button
            type="button"
            onClick={() => onPick(r)}
            className="relative block aspect-video w-full overflow-hidden rounded-md bg-card-2 transition-shadow hover:ring-2 hover:ring-white/70"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={metahub.background(r.imdbId)}
              alt=""
              loading="lazy"
              decoding="async"
              onError={(e) => {
                if (r.poster && e.currentTarget.src !== r.poster) e.currentTarget.src = r.poster;
              }}
              className="h-full w-full object-cover"
            />
            <span className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/10 to-transparent" />
            <span className="absolute inset-0 flex items-center justify-center opacity-0 transition group-hover/card:opacity-100">
              <span className="rounded-full border-2 border-white bg-black/50 p-2.5">
                <Play className="h-6 w-6 fill-white text-white" />
              </span>
            </span>
            <span className="absolute inset-x-3 bottom-2 text-left">
              <span className="block truncate text-sm font-bold text-white">{r.name}</span>
              <span className="block text-xs text-white/75">
                {r.type === "series" && r.season !== undefined ? `T${r.season} E${r.episode} • ` : ""}
                {r.ended ? "terminou" : `parou em ${fmtTime(r.time)}`}
              </span>
            </span>
          </button>
          {onForget && (
            <button
              type="button"
              onClick={() => onForget(r.imdbId)}
              aria-label="Tirar da lista"
              className="absolute right-1.5 top-1.5 hidden rounded-full bg-black/70 p-1 text-white group-hover/card:block"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      ))}
    </Scroller>
  );
}

function RowSkeleton() {
  return (
    <div className="space-y-7">
      {[0, 1, 2].map((i) => (
        <div key={i} className="px-6">
          <div className="mb-2 h-5 w-40 rounded bg-card-2" />
          <div className="flex gap-2 overflow-hidden">
            {Array.from({ length: 8 }, (_, j) => (
              <div key={j} className="aspect-[2/3] w-[150px] shrink-0 animate-pulse rounded-md bg-card-2" />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function ResultsGrid({
  results,
  loading,
  loadingText,
  hasMore = false,
  onMore,
  ...h
}: {
  results: CatalogMeta[];
  loading: boolean;
  loadingText: string;
  /** Categoria: ainda tem página pra carregar (carrega sozinho ao chegar no fim). */
  hasMore?: boolean;
  onMore?: () => void;
} & CardHandlers) {
  const [kind, setKind] = useState<ResultKind>("all");
  const sentinel = useRef<HTMLDivElement>(null);
  const count = (k: ResultKind) => (k === "all" ? results.length : results.filter((m) => m.type === k).length);
  const shown = kind === "all" ? results : results.filter((m) => m.type === kind);
  const kinds: [ResultKind, string][] = [
    ["all", "Tudo"],
    ["movie", "Filmes"],
    ["series", "Séries e animes"],
  ];
  const canMore = Boolean(onMore && hasMore && !loading && results.length);

  useEffect(() => {
    const el = sentinel.current;
    if (!el || !canMore) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && onMore?.(), { rootMargin: "600px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [canMore, onMore, shown.length]);

  return (
    <div className="px-6 pb-8 pt-2">
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm text-muted">
        {results.length > 0 &&
          kinds.map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setKind(k)}
              className={`rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
                kind === k ? "bg-primary text-primary-foreground" : "bg-white/5 text-muted hover:text-accent"
              }`}
            >
              {label} ({count(k)}{hasMore ? "+" : ""})
            </button>
          ))}
        {loading && <Loader2 className="h-4 w-4 animate-spin" />}
        {results.length ? null : loading ? loadingText : "Nada encontrado"}
      </div>
      {results.length > 0 && shown.length === 0 && !loading && !hasMore && (
        <p className="text-sm text-muted">Nada nessa aba.</p>
      )}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3">
        {shown.map((m) => (
          <PosterCard key={`${m.type}-${m.imdbId}`} m={m} wide {...h} />
        ))}
      </div>
      {onMore && results.length > 0 && (hasMore || loading) && (
        <div ref={sentinel} className="flex justify-center pt-5">
          {loading ? (
            <span className="flex items-center gap-2 text-sm text-muted">
              <Loader2 className="h-4 w-4 animate-spin" />
              Carregando mais...
            </span>
          ) : (
            <button
              type="button"
              onClick={onMore}
              className="rounded-full bg-white/10 px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-white/20"
            >
              Carregar mais
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/* -------------------------------- categorias ------------------------------- */

/** Todas as categorias como botões (escolhida fica destacada; clicar nela de novo tira o filtro). */
function CategoryChips({
  categories,
  active,
  onPick,
}: {
  categories: Category[];
  active: Category | null;
  onPick: (c: Category | null) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {categories.map((c) => {
        const on = active?.key === c.key;
        return (
          <button
            key={c.key}
            type="button"
            onClick={() => onPick(on ? null : c)}
            className={`rounded-full px-3.5 py-1.5 text-sm font-semibold transition-colors ${
              on ? "bg-white text-black" : "bg-white/10 text-white/85 hover:bg-white/20 hover:text-white"
            }`}
          >
            {c.label}
          </button>
        );
      })}
    </div>
  );
}

/** Botão "Categorias" do topo: abre a lista de gêneros (fecha ao escolher ou clicar fora). */
function CategoryMenu({
  categories,
  active,
  onPick,
}: {
  categories: Category[];
  active: Category | null;
  onPick: (c: Category | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-semibold transition-colors ${
          active ? "border-white bg-white text-black" : "border-white/15 bg-black/55 text-white hover:border-white/40"
        }`}
      >
        <LayoutGrid className="h-4 w-4" />
        {active ? active.label : "Categorias"}
        <ChevronDown className={`h-4 w-4 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div className="absolute right-0 top-full z-40 mt-2 w-[440px] rounded-xl border border-white/10 bg-card-2 p-3 shadow-2xl">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Escolha uma categoria</p>
          <CategoryChips
            categories={categories}
            active={active}
            onPick={(c) => {
              setOpen(false);
              onPick(c);
            }}
          />
        </div>
      )}
    </div>
  );
}

/**
 * Tela de uma categoria: filmes e séries daquele gênero intercalados (mais
 * populares primeiro), com as mesmas abas da busca, e mais páginas ao rolar.
 */
function CategoryView({
  category,
  categories,
  onCategory,
  ...h
}: {
  category: Category;
  categories: Category[];
  onCategory: (c: Category | null) => void;
} & CardHandlers) {
  const n = category.sources.length;
  const lists = useRef<CatalogMeta[][]>(Array.from({ length: n }, () => []));
  const skips = useRef<number[]>(Array(n).fill(0));
  const done = useRef<boolean[]>(Array(n).fill(false));
  const busy = useRef(false);
  const ac = useRef<AbortController | null>(null);
  // Cópia pra tela (as refs são do carregamento, que roda fora do render).
  const [view, setView] = useState<{ lists: CatalogMeta[][]; done: boolean[] }>(() => ({
    lists: Array.from({ length: n }, () => []),
    done: Array(n).fill(false),
  }));
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const more = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setLoading(true);
    setFailed(false);
    const signal = (ac.current ??= new AbortController()).signal;
    let ok = false;
    await Promise.all(
      category.sources.map(async (src, i) => {
        if (done.current[i]) return;
        try {
          const page = await loadCategoryPage(src, skips.current[i], signal);
          if (signal.aborted) return;
          ok = true;
          skips.current[i] += page.length;
          const seen = new Set(lists.current[i].map((m) => m.imdbId));
          const fresh = page.filter((m) => !seen.has(m.imdbId));
          if (!fresh.length) done.current[i] = true;
          lists.current = lists.current.map((l, j) => (j === i ? [...l, ...fresh] : l));
          setView({ lists: lists.current, done: [...done.current] });
        } catch {
          // Fonte que falha nesta página: tenta de novo no próximo "Carregar mais".
        }
      }),
    );
    if (signal.aborted) return;
    busy.current = false;
    setLoading(false);
    if (!ok) setFailed(true);
  }, [category]);

  useEffect(() => {
    more();
    return () => {
      ac.current?.abort();
      ac.current = null;
      busy.current = false;
    };
  }, [more]);

  const results = useMemo(() => {
    const byType = (t: string) => {
      const seen = new Set<string>();
      return category.sources
        .flatMap((s, i) => (s.type === t ? view.lists[i] : []))
        .filter((m) => !seen.has(m.imdbId) && Boolean(seen.add(m.imdbId)));
    };
    const movies = byType("movie");
    const series = byType("series");
    const mixed: CatalogMeta[] = [];
    for (let i = 0; i < Math.max(movies.length, series.length); i++) {
      if (series[i]) mixed.push(series[i]);
      if (movies[i]) mixed.push(movies[i]);
    }
    return mixed;
  }, [category, view]);

  const hasMore = view.done.some((d) => !d);

  return (
    <div>
      <div className="space-y-3 px-6 pb-2 pt-3">
        <div className="flex items-center gap-3">
          <h2 className="text-2xl font-bold text-white">{category.label}</h2>
          <button
            type="button"
            onClick={() => onCategory(null)}
            className="flex items-center gap-1 rounded-full bg-white/10 px-3 py-1 text-xs font-semibold text-white/85 hover:bg-white/20"
          >
            <X className="h-3.5 w-3.5" />
            Tirar filtro
          </button>
        </div>
        <CategoryChips categories={categories} active={category} onPick={onCategory} />
      </div>
      {failed && results.length === 0 ? (
        <div className="px-6 py-6 text-sm text-muted">
          Não deu pra carregar essa categoria agora.{" "}
          <button type="button" onClick={more} className="font-semibold text-secondary hover:underline">
            Tentar de novo
          </button>
        </div>
      ) : (
        <ResultsGrid
          results={results}
          loading={loading}
          loadingText="Carregando..."
          hasMore={hasMore}
          onMore={more}
          {...h}
        />
      )}
    </div>
  );
}

/* --------------------------- prévia ao passar o mouse ---------------------- */

function HoverCard({
  item,
  rect,
  bounds,
  onKeep,
  onLeave,
  onPlay,
  onInfo,
}: {
  item: CatalogMeta;
  rect: DOMRect;
  /** Área do catálogo: a prévia não passa dela. */
  bounds: DOMRect;
  onKeep: () => void;
  onLeave: () => void;
  onPlay: () => void;
  onInfo: () => void;
}) {
  const [full, setFull] = useState<CatalogMeta | null>(null);
  useEffect(() => {
    let alive = true;
    // Fundo, nota, duração e trailer vêm dos detalhes (cache: o 2º hover é na hora).
    getDetails(item.type, item.imdbId)
      .then((d) => {
        if (alive && d.meta) setFull({ ...d.meta, ...stripEmpty(item) });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [item]);
  const m = show(full ?? item);

  const w = Math.max(320, rect.width * 2.2);
  const left = Math.min(Math.max(bounds.left + 8, rect.left + rect.width / 2 - w / 2), bounds.right - w - 8);
  const top = Math.min(Math.max(bounds.top + 8, rect.top - 40), bounds.bottom - 430);

  return createPortal(
    <div
      onMouseEnter={onKeep}
      onMouseLeave={onLeave}
      style={{ left, top, width: w }}
      className="hover-pop fixed z-[70] overflow-hidden rounded-xl border border-white/10 bg-card shadow-[0_12px_40px_rgba(0,0,0,0.7)]"
    >
      <button type="button" onClick={onInfo} className="relative block aspect-video w-full bg-black">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          {...imgSrc(m.background ?? m.poster, m.background ? "backdrop" : "poster")}
          sizes={`${Math.round(w)}px`}
          alt=""
          decoding="async"
          className="h-full w-full object-cover"
        />
        <span className="absolute inset-0 bg-gradient-to-t from-card via-transparent to-transparent" />
        <span className="absolute bottom-2 left-3 right-3">
          <Title m={m} className="max-h-14 max-w-[60%]" textClass="text-xl" />
        </span>
      </button>
      <div className="space-y-2.5 px-4 pb-4 pt-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onPlay}
            aria-label="Assistir"
            className="rounded-full bg-white p-2 text-black transition hover:bg-white/80"
          >
            <Play className="h-5 w-5 fill-current" />
          </button>
          <button
            type="button"
            onClick={onInfo}
            className="flex items-center gap-1.5 rounded-full border border-white/40 px-3 py-1.5 text-sm font-semibold text-white hover:border-white"
          >
            <Info className="h-4 w-4" />
            Detalhes
          </button>
          {m.trailer && (
            <span className="ml-auto inline-flex items-center gap-1 text-xs text-white/60">
              <Film className="h-4 w-4" /> trailer
            </span>
          )}
        </div>
        <MetaLine m={m} />
        {m.genres && <p className="text-xs text-white/70">{m.genres.slice(0, 3).join(" • ")}</p>}
        {m.description && <p className="line-clamp-4 text-[13px] leading-snug text-white/85">{m.description}</p>}
      </div>
    </div>,
    document.body,
  );
}

function stripEmpty<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== "")) as Partial<T>;
}

/* ------------------------------ tela do título ----------------------------- */

function Detail({
  item,
  recent,
  onClose,
  onPlay,
}: {
  item: CatalogMeta;
  recent?: RecentWatch;
  onClose: () => void;
  onPlay: CinemaCatalogProps["onPlay"];
}) {
  const [full, setFull] = useState<CatalogMeta | null>(null);
  const [episodes, setEpisodes] = useState<CatalogEpisode[] | null>(item.type === "series" ? null : []);
  const [trailer, setTrailer] = useState(false);
  const [season, setSeason] = useState<number | null>(recent?.season ?? null);

  useEffect(() => {
    let alive = true;
    getDetails(item.type, item.imdbId)
      .then((d) => {
        if (!alive) return;
        if (d.meta) {
          const meta = d.meta;
          setFull({ ...meta, ...stripEmpty(item) });
          // Sem sinopse em português ainda: procura pelo nome nos outros addons.
          findPortuguese(item.type, item.imdbId, meta.name, meta.year)
            .then((ok) => {
              if (alive && ok) setFull((f) => (f ? { ...f } : f));
            })
            .catch(() => {});
        }
        setEpisodes(d.episodes);
      })
      .catch(() => alive && setEpisodes([]));
    return () => {
      alive = false;
    };
  }, [item]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    }
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const m = show(full ?? item);
  const seasons = useMemo(() => [...new Set((episodes ?? []).map((e) => e.season))].sort((a, b) => (a || 999) - (b || 999)), [episodes]);
  const curSeason = season ?? seasons.find((s) => s > 0) ?? seasons[0];
  const shown = (episodes ?? []).filter((e) => e.season === curSeason);
  const resumeEp =
    recent && recent.type === "series" ? episodes?.find((e) => e.season === recent.season && e.episode === recent.episode) : undefined;
  const firstEp = episodes?.find((e) => e.season === curSeason) ?? episodes?.[0];

  const mainPlay = () => {
    if (m.type === "movie") onPlay(m, undefined, canResume(recent) ? recent!.time : undefined);
    else if (resumeEp) onPlay(m, resumeEp, canResume(recent) ? recent!.time : undefined);
    else if (firstEp) onPlay(m, firstEp);
  };
  const playLabel =
    m.type === "movie"
      ? canResume(recent)
        ? `Continuar de ${fmtTime(recent!.time)}`
        : "Assistir"
      : resumeEp
        ? `Continuar T${resumeEp.season} E${resumeEp.episode}`
        : firstEp
          ? `Assistir T${firstEp.season} E${firstEp.episode}`
          : "Assistir";

  return (
    <div className="absolute inset-0 z-40 overflow-y-auto bg-card scroll-hover">
      <div className="relative aspect-[21/9] max-h-[62vh] w-full overflow-hidden bg-black">
        {trailer && m.trailer ? (
          <TrailerPlayer ids={m.trailers ?? [m.trailer]} name={m.name} />
        ) : (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              {...imgSrc(m.background ?? m.poster, m.background ? "backdrop" : "poster")}
              sizes="min(100vw, 1280px)"
              alt=""
              decoding="async"
              className="absolute inset-0 h-full w-full object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-r from-card via-card/50 to-transparent" />
            <div className="absolute inset-x-0 bottom-0 h-32 bg-gradient-to-t from-card to-transparent" />
            <div className="absolute bottom-8 left-8 max-w-[50%] space-y-4">
              <Title m={m} className="max-h-32 max-w-[380px]" textClass="text-4xl" />
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={mainPlay}
                  disabled={m.type === "series" && !firstEp}
                  className="flex items-center gap-2 rounded-lg bg-white px-5 py-2 font-bold text-black transition hover:bg-white/80 disabled:opacity-50"
                >
                  <Play className="h-5 w-5 fill-current" />
                  {playLabel}
                </button>
                {m.trailer && (
                  <button
                    type="button"
                    onClick={() => setTrailer(true)}
                    className="flex items-center gap-2 rounded-lg bg-white/25 px-5 py-2 font-bold text-white transition-colors hover:bg-white/35"
                  >
                    <Film className="h-5 w-5" />
                    Trailer
                  </button>
                )}
              </div>
            </div>
          </>
        )}
        <button
          type="button"
          onClick={trailer ? () => setTrailer(false) : onClose}
          aria-label={trailer ? "Fechar trailer" : "Voltar ao catálogo"}
          className={`absolute top-4 z-10 rounded-full bg-black/70 p-2 text-white hover:bg-black ${
            trailer ? "left-4" : "right-4"
          }`}
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <div className="grid gap-8 px-8 pb-10 pt-4 md:grid-cols-[1fr_260px]">
        <div className="space-y-3">
          <MetaLine m={m} />
          {m.description ? (
            <p className="text-[15px] leading-relaxed text-white/90">{m.description}</p>
          ) : (
            <p className="text-sm text-muted">Sem sinopse.</p>
          )}
        </div>
        <div className="space-y-2 text-sm">
          {m.cast && <Info2 label="Elenco" value={m.cast.join(", ")} />}
          {m.director && <Info2 label="Direção" value={m.director.join(", ")} />}
          {m.genres && <Info2 label="Gêneros" value={m.genres.join(", ")} />}
        </div>
      </div>

      {m.type === "series" && (
        <div className="px-8 pb-10">
          <div className="mb-3 flex items-center gap-3">
            <h3 className="text-xl font-bold text-white">Episódios</h3>
            {seasons.length > 1 && (
              <select
                value={curSeason}
                onChange={(e) => setSeason(Number(e.target.value))}
                className="ml-auto rounded-md border border-white/20 bg-card-2 px-3 py-1.5 text-sm font-semibold text-white outline-none"
              >
                {seasons.map((s) => (
                  <option key={s} value={s}>
                    {s === 0 ? "Especiais" : `Temporada ${s}`}
                  </option>
                ))}
              </select>
            )}
          </div>
          {episodes === null ? (
            <p className="flex items-center gap-2 text-sm text-muted">
              <Loader2 className="h-4 w-4 animate-spin" /> Carregando episódios...
            </p>
          ) : (
            <div className="divide-y divide-white/10 rounded-lg border border-white/10">
              {shown.map((e) => {
                const here = resumeEp?.id === e.id;
                return (
                  <button
                    key={e.id}
                    type="button"
                    onClick={() => onPlay(m, e, here && canResume(recent) ? recent!.time : undefined)}
                    className={`group/ep flex w-full items-start gap-4 p-4 text-left transition hover:bg-card-2 ${here ? "bg-card-2/60" : ""}`}
                  >
                    <span className="w-6 shrink-0 pt-6 text-center text-xl font-bold text-white/50">{e.episode}</span>
                    <span className="relative aspect-video w-40 shrink-0 overflow-hidden rounded bg-card-3">
                      {e.thumbnail && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={e.thumbnail} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />
                      )}
                      <span className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition group-hover/ep:opacity-100">
                        <Play className="h-7 w-7 fill-white text-white" />
                      </span>
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2">
                        <span className="truncate font-bold text-white">{e.title}</span>
                        {e.released && (
                          <span className="ml-auto shrink-0 text-xs text-white/50">
                            {new Date(e.released).toLocaleDateString("pt-BR")}
                          </span>
                        )}
                      </span>
                      {here && (
                        <span className="text-xs font-semibold text-secondary">
                          {recent?.ended ? "assistido" : `parou aqui em ${fmtTime(recent!.time)}`}
                        </span>
                      )}
                      {e.overview && <span className="mt-1 line-clamp-3 block text-sm text-white/70">{e.overview}</span>}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Trailer com som e controles (tela do título). Se nenhum tocar, avisa e dá o link pro YouTube. */
function TrailerPlayer({ ids, name }: { ids: string[]; name: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [n, setN] = useState(0);
  const id = ids[n];

  useEffect(() => {
    if (!id) return;
    let alive = true;
    let player: YTPlayer | null = null;
    const el = document.createElement("div");
    host.current?.appendChild(el);
    loadYouTubeApi()
      .then((YT) => {
        if (!alive) return;
        player = new YT.Player(el, {
          videoId: id,
          width: "100%",
          height: "100%",
          playerVars: { autoplay: 1, controls: 1, rel: 0, playsinline: 1, iv_load_policy: 3 },
          events: {
            onReady: () => player?.playVideo(),
            onError: () => setN((x) => x + 1),
          },
        });
      })
      .catch(() => setN(ids.length));
    return () => {
      alive = false;
      player?.destroy();
      el.remove();
    };
  }, [id, ids.length]);

  if (!id) {
    return (
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black text-center">
        <p className="font-semibold text-white">O trailer não pode tocar aqui.</p>
        <a
          href={`https://www.youtube.com/results?search_query=${encodeURIComponent(`${name} trailer`)}`}
          target="_blank"
          rel="noreferrer"
          className="rounded-lg bg-white/20 px-4 py-2 text-sm font-bold text-white hover:bg-white/30"
        >
          Procurar no YouTube
        </a>
      </div>
    );
  }
  return <div ref={host} className="absolute inset-0 [&>iframe]:h-full [&>iframe]:w-full" />;
}

function Info2({ label, value }: { label: string; value: string }) {
  return (
    <p className="text-white/85">
      <span className="text-white/50">{label}: </span>
      {value}
    </p>
  );
}
