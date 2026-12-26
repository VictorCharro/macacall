/**
 * Dados do catálogo "estilo streaming" do Cinema: fileiras (Em alta, séries,
 * catálogos dos addons, gêneros) e os detalhes de um título (fundo, logo,
 * nota, duração, elenco, trailer do YouTube e episódios com sinopse). Tudo vem
 * dos addons instalados (Cinemeta + os do dono); nada é salvo fora da memória.
 */
import {
  CINEMETA,
  baseUrl,
  browsable,
  eachAddon,
  fetchJson,
  getManifest,
  loadAddons,
  supports,
  withTimeout,
  type AddonRef,
  type StremioEpisode,
  type StremioItem,
  type StremioType,
} from "@/lib/stremio";

export type CatalogMeta = StremioItem & {
  background?: string;
  logo?: string;
  /** Nota do IMDb ("8.8"). */
  rating?: string;
  /** "2h 28min" (filme). */
  runtime?: string;
  genres?: string[];
  cast?: string[];
  director?: string[];
  /** id do vídeo do YouTube (o primeiro de `trailers`). */
  trailer?: string;
  /** Todos os trailers do YouTube que o addon conhece (se um não tocar, tenta o próximo). */
  trailers?: string[];
};

export type CatalogRow = {
  key: string;
  title: string;
  items: CatalogMeta[];
  /** Gênero da fileira (ex.: "Horror"): mostra "Ver tudo", que abre a categoria. */
  genre?: string;
};

export type CatalogEpisode = StremioEpisode & { overview?: string };

type RawLink = { name?: string; category?: string };
type RawMeta = {
  id?: string;
  imdb_id?: string;
  name?: string;
  poster?: string;
  background?: string;
  logo?: string;
  description?: string;
  releaseInfo?: string;
  year?: string | number;
  imdbRating?: string | number;
  runtime?: string;
  genres?: string[];
  genre?: string[];
  cast?: string[];
  director?: string[] | string;
  links?: RawLink[];
  trailers?: { source?: string; type?: string }[];
  trailerStreams?: { ytId?: string }[];
  videos?: {
    id?: string;
    season?: number;
    episode?: number;
    number?: number;
    title?: string;
    name?: string;
    thumbnail?: string;
    released?: string;
    overview?: string;
    description?: string;
  }[];
};

const YT_ID = /^[A-Za-z0-9_-]{11}$/;

const GENRE_PT: Record<string, string> = {
  Action: "Ação",
  Adventure: "Aventura",
  Animation: "Animação",
  Biography: "Biografia",
  Comedy: "Comédia",
  Crime: "Crime",
  Documentary: "Documentário",
  Drama: "Drama",
  Family: "Família",
  Fantasy: "Fantasia",
  History: "História",
  Horror: "Terror",
  Music: "Música",
  Musical: "Musical",
  Mystery: "Mistério",
  Romance: "Romance",
  "Sci-Fi": "Ficção científica",
  Sport: "Esporte",
  Thriller: "Suspense",
  War: "Guerra",
  Western: "Faroeste",
  "Reality-TV": "Reality",
  "Talk-Show": "Talk show",
  "Game-Show": "Game show",
  News: "Notícias",
  Short: "Curta",
};

/**
 * Nome e sinopse em português que outros addons (ex.: FenixFlix) trazem no
 * catálogo, por id do IMDb: o Cinemeta só tem inglês, então o que ele mostra
 * passa por `localize`.
 */
const localized = new Map<string, { name?: string; description?: string }>();

export function localize<T extends CatalogMeta>(m: T): T & { ptName?: boolean } {
  const l = localized.get(m.imdbId);
  if (!l) return m;
  return {
    ...m,
    name: l.name || m.name,
    ptName: Boolean(l.name),
    description: l.description || m.description,
  };
}
const ROW_DEADLINE_MS = 12_000;
const ROW_MAX = 30;

function fmtRuntime(raw?: string): string | undefined {
  if (!raw) return undefined;
  const min = Number(raw.match(/\d+/)?.[0]);
  if (!min || !/min/i.test(raw)) return raw;
  const h = Math.floor(min / 60);
  return h ? `${h}h ${String(min % 60).padStart(2, "0")}min` : `${min}min`;
}

function linksOf(m: RawMeta, category: string) {
  return (m.links ?? []).filter((l) => l.category === category && l.name).map((l) => l.name!);
}

function toMeta(m: RawMeta, type: StremioType): CatalogMeta | null {
  const imdbId = m.imdb_id ?? m.id;
  if (!imdbId || !m.name) return null;
  const trailers = [
    ...new Set(
      [...(m.trailerStreams ?? []).map((t) => t.ytId), ...(m.trailers ?? []).map((t) => t.source)].filter(
        (x): x is string => Boolean(x && YT_ID.test(x)),
      ),
    ),
  ];
  const genres = (m.genres?.length ? m.genres : m.genre?.length ? m.genre : linksOf(m, "Genres")).map(
    (g) => GENRE_PT[g] ?? g,
  );
  const cast = m.cast?.length ? m.cast : linksOf(m, "Cast");
  const director = Array.isArray(m.director)
    ? m.director
    : m.director
      ? [m.director]
      : linksOf(m, "Directors");
  return {
    id: m.id ?? imdbId,
    type,
    imdbId,
    name: m.name,
    poster: m.poster,
    description: m.description,
    year: m.releaseInfo ?? (m.year !== undefined ? String(m.year) : undefined),
    background: m.background,
    logo: m.logo,
    rating: m.imdbRating ? String(m.imdbRating) : undefined,
    runtime: type === "movie" ? fmtRuntime(m.runtime) : undefined,
    genres: genres.length ? genres : undefined,
    cast: cast.length ? cast.slice(0, 8) : undefined,
    director: director.length ? director : undefined,
    trailer: trailers[0],
    trailers: trailers.length ? trailers : undefined,
  };
}

/* --------------------------------- fileiras -------------------------------- */

type RowSpec = {
  key: string;
  title: string;
  addon: AddonRef;
  type: StremioType;
  path: string;
  genre?: string;
  /** Embaralha os itens (fileiras sorteadas, pra variar a cada abertura). */
  shuffle?: boolean;
};

/**
 * Gêneros que podem virar fileira na página inicial. Cada vez que o catálogo
 * abre, sorteia alguns (filme ou série) e uma das 2 primeiras páginas de cada,
 * embaralhada, intercalados com as fileiras fixas (que também vêm
 * embaralhadas): a página inicial muda e dá ideia de coisa nova pra ver.
 */
const GENRE_POOL: [string, StremioType][] = [
  ["Action", "movie"],
  ["Comedy", "movie"],
  ["Horror", "movie"],
  ["Thriller", "movie"],
  ["Animation", "movie"],
  ["Sci-Fi", "movie"],
  ["Drama", "movie"],
  ["Romance", "movie"],
  ["Crime", "movie"],
  ["Adventure", "movie"],
  ["Fantasy", "movie"],
  ["Mystery", "movie"],
  ["Family", "movie"],
  ["Animation", "series"],
  ["Thriller", "series"],
  ["Comedy", "series"],
  ["Crime", "series"],
  ["Sci-Fi", "series"],
  ["Horror", "series"],
];
const HOME_GENRE_ROWS = 6;
/** Tamanho da página do Cinemeta (o `skip` anda de 50 em 50). */
const CINEMETA_PAGE = 50;

function shuffle<T>(a: T[]): T[] {
  const r = [...a];
  for (let i = r.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [r[i], r[j]] = [r[j], r[i]];
  }
  return r;
}

const rowCache = new Map<string, CatalogMeta[]>();

function rowTitle(name: string, type: string) {
  if (/filme|s[ée]rie|anime|novela/i.test(name)) return name;
  return `${name} (${type === "series" ? "séries" : "filmes"})`;
}

async function rowSpecs(): Promise<RowSpec[]> {
  const specs: RowSpec[] = [];
  // Catálogos dos outros addons primeiro (ex.: populares/recentes do FenixFlix, em português).
  const others = loadAddons().filter((a) => a.url !== CINEMETA.url);
  const extra = await Promise.all(
    others.map(async (addon) => {
      try {
        const m = await getManifest(addon);
        if (!supports(m, "catalog", "movie", "") && !supports(m, "catalog", "series", "")) return [];
        return (m.catalogs ?? [])
          .filter((c) => (c.type === "movie" || c.type === "series") && browsable(c))
          .slice(0, 4)
          .map(
            (c): RowSpec => ({
              key: `${addon.url}|${c.type}|${c.id}`,
              title: rowTitle(c.name || c.id, c.type),
              addon,
              type: c.type as StremioType,
              path: `catalog/${c.type}/${encodeURIComponent(c.id)}.json`,
              shuffle: true,
            }),
          );
      } catch {
        return [];
      }
    }),
  );
  const base: RowSpec[] = [
    ...extra.flat(),
    { key: "top-movie", title: "Filmes em alta", addon: CINEMETA, type: "movie", path: "catalog/movie/top.json", shuffle: true },
    { key: "top-series", title: "Séries em alta", addon: CINEMETA, type: "series", path: "catalog/series/top.json", shuffle: true },
  ];
  const genres: RowSpec[] = [];
  for (const [g, type] of shuffle(GENRE_POOL).slice(0, HOME_GENRE_ROWS)) {
    const skip = Math.floor(Math.random() * 2) * CINEMETA_PAGE;
    const label = GENRE_PT[g] ?? g;
    genres.push({
      key: `genre-${type}-${g}`,
      title: type === "series" ? (g === "Animation" ? "Animes e animações (séries)" : `${label} (séries)`) : label,
      addon: CINEMETA,
      type,
      path: `catalog/${type}/top/genre=${encodeURIComponent(g)}${skip ? `&skip=${skip}` : ""}.json`,
      genre: g,
      shuffle: true,
    });
  }
  // Intercala: uma fileira fixa (Populares, Recentes, em alta), uma de gênero
  // sorteado... assim a parte de cima da página também muda a cada abertura.
  for (let i = 0; i < Math.max(base.length, genres.length); i++) {
    if (base[i]) specs.push(base[i]);
    if (genres[i]) specs.push(genres[i]);
  }
  return specs;
}

/**
 * Carrega as fileiras em paralelo; `onUpdate` recebe a lista na ordem certa
 * cada vez que uma chega (fileira que falha ou vem vazia some).
 */
export async function loadRows(signal: AbortSignal, onUpdate: (rows: CatalogRow[]) => void) {
  const specs = await rowSpecs();
  const got: (CatalogRow | null | undefined)[] = specs.map(() => undefined);
  const emit = () => {
    if (!signal.aborted) onUpdate(got.filter((r): r is CatalogRow => Boolean(r && r.items.length)));
  };
  await Promise.all(
    specs.map(async (s, i) => {
      const url = `${baseUrl(s.addon)}/${s.path}`;
      try {
        let items = rowCache.get(url);
        if (!items) {
          const data = await fetchJson<{ metas?: RawMeta[] }>(url, withTimeout(signal, ROW_DEADLINE_MS));
          items = (data.metas ?? [])
            .map((m) => toMeta(m, s.type))
            .filter((x): x is CatalogMeta => x !== null);
          rowCache.set(url, items);
        }
        if (s.addon.url !== CINEMETA.url) {
          for (const m of items) {
            if (!localized.has(m.imdbId)) localized.set(m.imdbId, { name: m.name, description: m.description });
          }
        }
        got[i] = { key: s.key, title: s.title, items: (s.shuffle ? shuffle(items) : items).slice(0, ROW_MAX), genre: s.genre };
      } catch {
        got[i] = null;
      }
      emit();
    }),
  );
}

/* -------------------------------- categorias ------------------------------- */

/**
 * Categorias (gêneros) pra filtrar o catálogo: vêm dos catálogos dos addons
 * instalados que aceitam o filtro `genre` (o Cinemeta tem em "Popular" de
 * filmes e de séries). Mesmo gênero em filme e série (ou em addons diferentes)
 * vira uma categoria só, com várias fontes. Anime no Cinemeta é série com
 * gênero Animation, então "Animação e animes" junta os dois.
 */
export type CategorySource = { addon: AddonRef; type: StremioType; catalog: string; value: string };
export type Category = { key: string; label: string; sources: CategorySource[] };

/** Nome da categoria quando é diferente do gênero traduzido. */
const CATEGORY_LABEL: Record<string, string> = { Animation: "Animação e animes" };
const YEARS = /^\d{4}$/;
let categoriesPromise: Promise<Category[]> | null = null;

type GenreExtra = { name: string; options?: string[]; isRequired?: boolean };

export function loadCategories(): Promise<Category[]> {
  if (!categoriesPromise) {
    categoriesPromise = buildCategories();
    categoriesPromise.then(
      (c) => {
        if (!c.length) categoriesPromise = null;
      },
      () => (categoriesPromise = null),
    );
  }
  return categoriesPromise;
}

async function buildCategories(): Promise<Category[]> {
  const byLabel = new Map<string, Category>();
  const addons = loadAddons();
  const lists = await Promise.all(
    addons.map(async (addon) => {
      try {
        const m = await getManifest(addon);
        const out: CategorySource[] = [];
        for (const type of ["movie", "series"] as const) {
          // Um catálogo por tipo: o primeiro com filtro de gênero (o "Popular" do Cinemeta).
          const cat = (m.catalogs ?? []).find((c) => {
            if (c.type !== type) return false;
            const g = (c.extra as GenreExtra[] | undefined)?.find((e) => e.name === "genre");
            const others = c.extra?.some((e) => e.name !== "genre" && e.isRequired) || c.extraRequired?.some((e) => e !== "genre");
            return Boolean(g?.options?.length && !others && !g.options.every((o) => YEARS.test(o)));
          });
          const g = (cat?.extra as GenreExtra[] | undefined)?.find((e) => e.name === "genre");
          for (const value of g?.options ?? []) {
            if (YEARS.test(value)) continue;
            out.push({ addon, type, catalog: cat!.id, value });
          }
        }
        return out;
      } catch {
        return [];
      }
    }),
  );
  for (const src of lists.flat()) {
    const label = CATEGORY_LABEL[src.value] ?? GENRE_PT[src.value] ?? src.value;
    const key = norm(label);
    let c = byLabel.get(key);
    if (!c) byLabel.set(key, (c = { key, label, sources: [] }));
    c.sources.push(src);
  }
  return [...byLabel.values()].sort((a, b) => a.label.localeCompare(b.label, "pt-BR"));
}

const categoryCache = new Map<string, CatalogMeta[]>();

/**
 * Uma página de uma fonte da categoria. `skip` = quantos dessa fonte já
 * vieram (padrão do Stremio). Vazio = acabou.
 */
export async function loadCategoryPage(src: CategorySource, skip: number, signal: AbortSignal): Promise<CatalogMeta[]> {
  const extra = `genre=${encodeURIComponent(src.value)}${skip ? `&skip=${skip}` : ""}`;
  const url = `${baseUrl(src.addon)}/catalog/${src.type}/${encodeURIComponent(src.catalog)}/${extra}.json`;
  let items = categoryCache.get(url);
  if (!items) {
    const data = await fetchJson<{ metas?: RawMeta[] }>(url, withTimeout(signal, ROW_DEADLINE_MS));
    items = (data.metas ?? []).map((m) => toMeta(m, src.type)).filter((x): x is CatalogMeta => x !== null);
    categoryCache.set(url, items);
  }
  if (src.addon.url !== CINEMETA.url) {
    for (const m of items) {
      if (!localized.has(m.imdbId)) localized.set(m.imdbId, { name: m.name, description: m.description });
    }
  }
  return items;
}

/* --------------------------------- detalhes -------------------------------- */

const detailCache = new Map<string, Promise<{ meta: CatalogMeta | null; episodes: CatalogEpisode[] }>>();

/**
 * Detalhes de um título juntando o que cada addon sabe: a base é a meta mais
 * completa (Cinemeta), a sinopse prefere a de outro addon (costuma vir em
 * português) e os episódios vêm de quem tiver mais.
 */
export function getDetails(type: StremioType, imdbId: string) {
  const k = `${type}:${imdbId}`;
  let p = detailCache.get(k);
  if (!p) {
    p = loadDetails(type, imdbId);
    p.catch(() => detailCache.delete(k));
    detailCache.set(k, p);
  }
  return p;
}

async function loadDetails(type: StremioType, imdbId: string) {
  const { items } = await eachAddon<{ addon: string; meta: RawMeta }>("meta", type, imdbId, async (addon, base) => {
    const data = await fetchJson<{ meta?: RawMeta }>(
      `${base}/meta/${type}/${encodeURIComponent(imdbId)}.json`,
      AbortSignal.timeout(ROW_DEADLINE_MS),
    );
    return data.meta ? [{ addon: addon.url, meta: data.meta }] : [];
  });
  if (!items.length) return { meta: null, episodes: [] };
  const cinemeta = items.find((x) => x.addon === CINEMETA.url)?.meta;
  const base = cinemeta ?? items[0].meta;
  const meta = toMeta(base, type);
  const ptDescription = items.find((x) => x.addon !== CINEMETA.url && x.meta.description?.trim())?.meta.description;
  if (meta && ptDescription) meta.description = ptDescription;
  if (meta && !meta.background) meta.background = items.find((x) => x.meta.background)?.meta.background;

  const withVideos = [...items].sort((a, b) => (b.meta.videos?.length ?? 0) - (a.meta.videos?.length ?? 0))[0];
  const episodes = (withVideos.meta.videos ?? [])
    .map((v): CatalogEpisode | null => {
      const episode = v.episode ?? v.number;
      if (typeof v.season !== "number" || typeof episode !== "number" || !v.id) return null;
      return {
        id: v.id,
        season: v.season,
        episode,
        title: v.title ?? v.name ?? `Episódio ${episode}`,
        thumbnail: v.thumbnail,
        released: v.released,
        overview: v.overview ?? v.description,
      };
    })
    .filter((e): e is CatalogEpisode => e !== null)
    .sort((a, b) => (a.season || 999) - (b.season || 999) || a.episode - b.episode);
  return { meta, episodes };
}

/** Imagens de fundo/logo pelo id do IMDb (mesmo CDN que o Cinemeta usa). */
export const metahub = {
  background: (imdbId: string) => `https://images.metahub.space/background/medium/${imdbId}/img`,
  logo: (imdbId: string) => `https://images.metahub.space/logo/medium/${imdbId}/img`,
  poster: (imdbId: string) => `https://images.metahub.space/poster/medium/${imdbId}/img`,
};

/**
 * Nome e sinopse em português de um título que não apareceu nas fileiras:
 * procura pelo nome na busca dos outros addons (ex.: FenixFlix) e guarda no
 * índice de `localize`. Devolve se achou.
 */
const ptLookups = new Map<string, Promise<boolean>>();
export function findPortuguese(type: StremioType, imdbId: string, name: string, year?: string): Promise<boolean> {
  if (localized.has(imdbId)) return Promise.resolve(true);
  const k = `${type}:${imdbId}`;
  let p = ptLookups.get(k);
  if (!p) {
    p = lookupPortuguese(type, imdbId, name, year);
    ptLookups.set(k, p);
  }
  return p;
}

const norm = (t: string) =>
  t
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
/** Busca mais solta: sem artigo inicial (a busca do FenixFlix não acha "The Matrix", acha "matrix"). */
const searchTerm = (name: string) => norm(name).replace(/^(the|a|an|o|os|as)\s+/, "");

async function lookupPortuguese(type: StremioType, imdbId: string, name: string, year?: string): Promise<boolean> {
  const term = searchTerm(name);
  const y = year?.match(/\d{4}/)?.[0];
  const others = loadAddons().filter((a) => a.url !== CINEMETA.url);
  const found = await Promise.all(
    others.map(async (addon) => {
      try {
        const m = await getManifest(addon);
        const cat = (m.catalogs ?? []).find(
          (c) => c.type === type && (c.extra?.some((e) => e.name === "search") || c.extraSupported?.includes("search")),
        );
        if (!cat) return null;
        const data = await fetchJson<{ metas?: RawMeta[] }>(
          `${baseUrl(addon)}/catalog/${type}/${encodeURIComponent(cat.id)}/search=${encodeURIComponent(term)}.json`,
          AbortSignal.timeout(ROW_DEADLINE_MS),
        );
        const metas = data.metas ?? [];
        // Mesmo id do IMDb; se o addon usa outro id (tmdb:...), mesmo ano e nome parecido.
        const hit =
          metas.find((x) => (x.imdb_id ?? x.id) === imdbId && x.name) ??
          (y
            ? metas.find((x) => {
                if (!x.name || !x.description || String(x.releaseInfo ?? x.year ?? "").slice(0, 4) !== y) return false;
                const n = norm(x.name);
                return n.includes(term) || term.includes(n);
              })
            : undefined);
        return hit ? { name: hit.name, description: hit.description } : null;
      } catch {
        return null;
      }
    }),
  );
  const hit = found.find((x) => x?.description) ?? found.find(Boolean);
  if (!hit) return false;
  localized.set(imdbId, hit);
  return true;
}

/* --------------------------------- imagens --------------------------------- */

/**
 * O FenixFlix manda pôster/fundo do TMDB em 500px ou no tamanho original, e o
 * cartão mostra 150px: decodificar 6x mais pixels que o necessário pesa na
 * rolagem (e na placa de vídeo, que também está cuidando da call). Pro TMDB,
 * monta um `srcSet` com os tamanhos que o CDN tem e o navegador escolhe o menor
 * que fica nítido na tela (leva em conta o zoom/DPI). Outros CDNs: URL igual.
 */
const TMDB = /^(https?:\/\/image\.tmdb\.org\/t\/p\/)(?:original|w\d+)(\/.+)$/;
const TMDB_W = { poster: [185, 342, 500], backdrop: [300, 780, 1280] } as const;

export type ImgKind = keyof typeof TMDB_W;

export function imgSrc(url: string | undefined, kind: ImgKind): { src?: string; srcSet?: string } {
  if (!url) return {};
  const m = TMDB.exec(url);
  if (!m) return { src: url };
  const ws = TMDB_W[kind];
  return {
    src: `${m[1]}w${ws[ws.length - 1]}${m[2]}`,
    srcSet: ws.map((w) => `${m[1]}w${w}${m[2]} ${w}w`).join(", "),
  };
}
