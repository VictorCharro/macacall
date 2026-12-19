/**
 * Cliente mínimo do protocolo de addons do Stremio, direto do navegador (sem
 * banco): a lista de addons mora no localStorage e já vem com o Cinemeta
 * (catálogo + metadados). Se o addon não mandar CORS, a chamada cai sozinha
 * no proxy `/api/stremio-proxy` (só repassa JSON/texto, não guarda nada).
 */
import { useSyncExternalStore } from "react";
import { handlePasswordRejection, passwordHeaders } from "@/lib/serverPassword";

export type StremioType = "movie" | "series";

export type AddonRef = { url: string; name: string };

type ResourceDef = string | { name: string; types?: string[]; idPrefixes?: string[] };
export type CatalogDef = {
  type: string;
  id: string;
  name?: string;
  extra?: { name: string; isRequired?: boolean }[];
  extraSupported?: string[];
  extraRequired?: string[];
};
export type AddonManifest = {
  id: string;
  name: string;
  version?: string;
  description?: string;
  resources: ResourceDef[];
  types?: string[];
  idPrefixes?: string[];
  catalogs?: CatalogDef[];
};

export type StremioItem = {
  id: string;
  type: StremioType;
  imdbId: string;
  name: string;
  poster?: string;
  description?: string;
  year?: string;
};

export type StremioEpisode = {
  /** id de stream do Stremio: `tt123:1:2`. */
  id: string;
  season: number;
  episode: number;
  title: string;
  thumbnail?: string;
  released?: string;
};

export type StreamKind = "direct" | "hls" | "torrent" | "external";
export type StreamOption = {
  addon: string;
  name: string;
  detail: string;
  kind: StreamKind;
  /** Só existe pra direct/hls. */
  url?: string;
  /** http puro é bloqueado pelo navegador numa página https. */
  secure: boolean;
  /** Formato que o navegador costuma tocar (mp4/webm/m3u8). */
  webReady: boolean;
};

export type SubtitleOption = { lang: string; url: string; addon: string };

/* ---------------------------------- addons --------------------------------- */

export const CINEMETA: AddonRef = {
  url: "https://v3-cinemeta.strem.io/manifest.json",
  name: "Cinemeta",
};

/** Addons que já vêm instalados (a pessoa pode remover/adicionar na aba Addons). */
export const DEFAULT_ADDONS: AddonRef[] = [
  CINEMETA,
  {
    name: "FenixFlix",
    url: "https://fenixflix.fenixhub.online/qualities=4k,1080p,720p,sd%7Caudio=dublado,legendado%7Ccatalogs=populares_movie,populares_series,recentes_movie,recentes_series/manifest.json",
  },
  {
    name: "OpenSubtitles v3 Pro",
    url: "https://opensubtitlesv3-pro.dexter21767.com/eyJsYW5ncyI6WyJwb3J0dWd1ZXNlLWJyIl0sInNvdXJjZSI6ImFsbCIsImFpVHJhbnNsYXRlZCI6dHJ1ZSwiYXV0b0FkanVzdG1lbnQiOnRydWV9/manifest.json",
  },
];

// v2: troca da lista padrão (quem tinha só o Cinemeta salvo recebe os novos).
const KEY = "macacall-stremio-addons-v4";
const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cachedList: AddonRef[] = DEFAULT_ADDONS;

/** Candidatos de manifest: o link como veio (ex.: opensubtitles.strem.io/stremio/v1) e com /manifest.json. */
export function manifestCandidates(input: string): string[] {
  const s = input.trim().replace(/^stremio:\/\//i, "https://");
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    if (/\/manifest\.json$/i.test(u.pathname)) return [u.toString()];
    const asIs = u.toString();
    u.pathname = `${u.pathname.replace(/\/$/, "")}/manifest.json`;
    return [u.toString(), asIs];
  } catch {
    return [];
  }
}

export function loadAddons(): AddonRef[] {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    // sem localStorage: só o padrão
  }
  if (raw === cachedRaw) return cachedList;
  cachedRaw = raw;
  let list: AddonRef[] = DEFAULT_ADDONS;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        list = parsed.filter(
          (a): a is AddonRef =>
            Boolean(a) && typeof a.url === "string" && typeof a.name === "string" && /^https?:\/\//.test(a.url),
        );
      }
    } catch {
      // lista corrompida: volta pro padrão
    }
  }
  cachedList = list;
  return list;
}

function saveAddons(list: AddonRef[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // vale só agora
  }
  cachedRaw = undefined;
  for (const l of listeners) l();
}

/** Valida o manifest e salva. Lança se não for um addon do Stremio. */
export async function addAddon(input: string): Promise<AddonRef> {
  const candidates = manifestCandidates(input);
  if (candidates.length === 0) throw new Error("Link inválido");
  let url = "";
  let manifest: AddonManifest | null = null;
  for (const c of candidates) {
    try {
      manifest = await getManifest({ url: c, name: "" });
      url = c;
      break;
    } catch {
      // tenta o próximo
    }
  }
  if (!manifest) throw new Error("Isso não é um addon do Stremio (ou o addon não respondeu)");
  const ref = { url, name: manifest.name };
  const list = loadAddons().filter((a) => a.url !== url);
  saveAddons([...list, ref]);
  return ref;
}

export function removeAddon(url: string) {
  saveAddons(loadAddons().filter((a) => a.url !== url));
}

export function resetAddons() {
  saveAddons(DEFAULT_ADDONS);
}

export function useAddons() {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    loadAddons,
    () => DEFAULT_ADDONS,
  );
}

/* ---------------------------------- rede ---------------------------------- */

class HttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

// Hosts que já falharam direto (CORS/rede): vão direto pro proxy. Fica salvo
// no localStorage pra não perder a tentativa direta (que falha) a cada vez que
// o app abre.
const PROXY_KEY = "macacall-stremio-proxy-hosts-v1";
const viaProxy = new Set<string>(readJson<string[]>(PROXY_KEY) ?? []);

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // sem localStorage: vale só agora
  }
}

const DIRECT_TIMEOUT_MS = 30_000;
const PROXY_TIMEOUT_MS = 40_000;

export function withTimeout(signal: AbortSignal | undefined, ms: number) {
  const t = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, t]) : t;
}

async function request(url: string, signal?: AbortSignal): Promise<Response> {
  const host = new URL(url).host;
  if (!viaProxy.has(host)) {
    try {
      const res = await fetch(url, { signal: withTimeout(signal, DIRECT_TIMEOUT_MS) });
      if (!res.ok) throw new HttpError(res.status);
      return res;
    } catch (e) {
      // Erro HTTP, cancelamento ou demora: o proxy não ajudaria. Só falha de rede/CORS cai nele.
      if (e instanceof HttpError || (e instanceof Error && (e.name === "AbortError" || e.name === "TimeoutError"))) {
        throw e;
      }
      viaProxy.add(host);
      writeJson(PROXY_KEY, [...viaProxy]);
    }
  }
  const res = await fetch(`/api/stremio-proxy?url=${encodeURIComponent(url)}`, {
    signal: withTimeout(signal, PROXY_TIMEOUT_MS),
    headers: passwordHeaders(),
  });
  if (!res.ok) {
    if (res.status === 401 || res.status === 503) {
      handlePasswordRejection(res, await res.clone().json().catch(() => null));
    }
    throw new HttpError(res.status);
  }
  return res;
}

export async function fetchJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  return (await request(url, signal)).json() as Promise<T>;
}

export async function fetchText(url: string, signal?: AbortSignal): Promise<string> {
  return (await request(url, signal)).text();
}

/* Manifests: guardados no localStorage (até 1 dia) pra busca não esperar uma
 * ida e volta a mais a cada vez que o app abre. O guardado é usado na hora e
 * atualizado por trás. */
const MANIFEST_KEY = "macacall-stremio-manifests-v1";
const MANIFEST_TTL_MS = 24 * 60 * 60 * 1000;
type StoredManifests = Record<string, { at: number; m: AddonManifest }>;

const manifests = new Map<string, Promise<AddonManifest>>();

function validManifest(m: AddonManifest | null | undefined): m is AddonManifest {
  return Boolean(m) && typeof m!.name === "string" && Array.isArray(m!.resources);
}

function fetchManifest(url: string): Promise<AddonManifest> {
  return fetchJson<AddonManifest>(url).then((m) => {
    if (!validManifest(m)) throw new Error("Isso não é um addon do Stremio");
    const stored = readJson<StoredManifests>(MANIFEST_KEY) ?? {};
    for (const k of Object.keys(stored)) {
      if (Date.now() - stored[k].at > MANIFEST_TTL_MS) delete stored[k];
    }
    stored[url] = { at: Date.now(), m };
    writeJson(MANIFEST_KEY, stored);
    return m;
  });
}

export function getManifest(addon: AddonRef): Promise<AddonManifest> {
  let p = manifests.get(addon.url);
  if (!p) {
    const stored = readJson<StoredManifests>(MANIFEST_KEY)?.[addon.url];
    if (stored && validManifest(stored.m) && Date.now() - stored.at < MANIFEST_TTL_MS) {
      p = Promise.resolve(stored.m);
      // Atualiza por trás; se der certo, a próxima chamada já pega o novo.
      fetchManifest(addon.url).then(
        (m) => manifests.set(addon.url, Promise.resolve(m)),
        () => {},
      );
    } else {
      p = fetchManifest(addon.url);
      p.catch(() => manifests.delete(addon.url));
    }
    manifests.set(addon.url, p);
  }
  return p;
}

export function baseUrl(addon: AddonRef) {
  return addon.url.replace(/\/manifest\.json(\?.*)?$/i, "");
}

export function supports(m: AddonManifest, resource: string, type: string, id: string) {
  for (const r of m.resources) {
    const name = typeof r === "string" ? r : r.name;
    if (name !== resource) continue;
    const types = (typeof r === "string" ? undefined : r.types) ?? m.types;
    const prefixes = (typeof r === "string" ? undefined : r.idPrefixes) ?? m.idPrefixes;
    if (types && !types.includes(type)) continue;
    // idPrefixes só vale pra ids (catálogo não tem id).
    if (id && prefixes && !prefixes.some((p) => id.startsWith(p))) continue;
    return true;
  }
  return false;
}

export type AddonReport = {
  addon: string;
  /** "ok" respondeu; "skip" não oferece esse recurso; "error" falhou. */
  status: "pending" | "ok" | "skip" | "error";
  count: number;
  error?: string;
};

function errText(e: unknown) {
  if (e instanceof HttpError) return `HTTP ${e.status}`;
  if (e instanceof Error && e.name === "TimeoutError") return "demorou demais";
  return e instanceof Error && e.message ? e.message : "falhou";
}

/**
 * Roda a tarefa em todos os addons que suportam o recurso; os que falham ou
 * demoram entram no relatório. `onUpdate` é chamado a cada addon que responde,
 * pra tela mostrar resultado parcial sem esperar o mais lento.
 */
export async function eachAddon<T>(
  resource: string,
  type: string,
  id: string,
  task: (addon: AddonRef, base: string, manifest: AddonManifest) => Promise<T[]>,
  signal?: AbortSignal,
  onUpdate?: (items: T[], report: AddonReport[]) => void,
): Promise<{ items: T[]; report: AddonReport[] }> {
  const addons = loadAddons();
  const lists: T[][] = addons.map(() => []);
  const report: AddonReport[] = addons.map((a) => ({ addon: a.name, status: "pending", count: 0 }));
  await Promise.all(
    addons.map(async (addon, i) => {
      try {
        const manifest = await getManifest(addon);
        if (!supports(manifest, resource, type, id)) {
          report[i] = { addon: addon.name, status: "skip", count: 0 };
        } else {
          lists[i] = await task(addon, baseUrl(addon), manifest);
          report[i] = { addon: addon.name, status: "ok", count: lists[i].length };
        }
      } catch (e) {
        report[i] = { addon: addon.name, status: "error", count: 0, error: errText(e) };
      }
      if (!signal?.aborted) onUpdate?.(lists.flat(), [...report]);
    }),
  );
  signal?.throwIfAborted();
  return { items: lists.flat(), report };
}

/* --------------------------------- catálogo -------------------------------- */

type RawMeta = {
  id?: string;
  imdb_id?: string;
  type?: string;
  name?: string;
  poster?: string;
  description?: string;
  releaseInfo?: string;
  year?: string;
  videos?: RawVideo[];
};
type RawVideo = {
  id?: string;
  season?: number;
  episode?: number;
  number?: number;
  title?: string;
  name?: string;
  thumbnail?: string;
  released?: string;
};

function toItem(m: RawMeta, type: StremioType): StremioItem | null {
  const imdbId = m.imdb_id ?? m.id;
  if (!imdbId || !m.name) return null;
  return {
    id: m.id ?? imdbId,
    type,
    imdbId,
    name: m.name,
    poster: m.poster,
    description: m.description,
    year: m.releaseInfo ?? m.year,
  };
}

function searchable(c: CatalogDef) {
  return Boolean(c.extra?.some((e) => e.name === "search") || c.extraSupported?.includes("search"));
}

export function browsable(c: CatalogDef) {
  return !c.extra?.some((e) => e.isRequired) && !c.extraRequired?.length;
}

/** Quanto a busca espera cada addon (manifest + catálogo, direto + proxy). */
const CATALOG_DEADLINE_MS = 12_000;
const catalogCache = new Map<string, StremioItem[]>();
const CATALOG_CACHE_MAX = 60;

/** Espera `p` até `ms` (ou até cancelar), sem cancelar `p` em si. */
function waitAtMost<T>(p: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = (reason: unknown) => {
      clearTimeout(t);
      signal?.removeEventListener("abort", onAbort);
      reject(reason);
    };
    const onAbort = () => stop(signal!.reason);
    const t = setTimeout(() => stop(new DOMException("demorou demais", "TimeoutError")), ms);
    if (signal?.aborted) return onAbort();
    signal?.addEventListener("abort", onAbort);
    p.then((v) => {
      clearTimeout(t);
      signal?.removeEventListener("abort", onAbort);
      resolve(v);
    }, stop);
  });
}

export type CatalogProgress = {
  items: StremioItem[];
  /** Addons com catálogo que ainda não responderam. */
  pending: number;
  /** Addons que falharam ou passaram do tempo. */
  failed: string[];
};

/**
 * Busca (ou, sem texto, lista os populares) nos catálogos dos addons, todos
 * ao mesmo tempo. `onUpdate` mostra o que já chegou sem esperar o mais lento,
 * e cada addon tem prazo (`CATALOG_DEADLINE_MS`): quem passar dele conta como
 * falha em vez de prender a busca. Resultados ficam em cache na memória.
 */
export async function searchCatalog(
  type: StremioType,
  query: string,
  signal?: AbortSignal,
  onUpdate?: (p: CatalogProgress) => void,
): Promise<CatalogProgress> {
  const q = query.trim();
  const addons = loadAddons();
  const lists: StremioItem[][] = addons.map(() => []);
  // undefined = esperando; null = não tem catálogo; string = falhou.
  const state: (undefined | null | true | string)[] = addons.map(() => undefined);

  const snapshot = (): CatalogProgress => {
    const seen = new Set<string>();
    return {
      items: lists.flat().filter((i) => (seen.has(i.imdbId) ? false : (seen.add(i.imdbId), true))),
      pending: state.filter((x) => x === undefined).length,
      failed: addons.filter((_, i) => typeof state[i] === "string").map((a) => a.name),
    };
  };
  const emit = () => {
    if (!signal?.aborted) onUpdate?.(snapshot());
  };

  await Promise.all(
    addons.map(async (addon, i) => {
      const deadline = withTimeout(signal, CATALOG_DEADLINE_MS);
      try {
        // O manifest é compartilhado (cache), então não é cancelado: só paramos de esperar.
        const manifest = await waitAtMost(getManifest(addon), CATALOG_DEADLINE_MS, signal);
        if (!supports(manifest, "catalog", type, "")) {
          state[i] = null;
          return;
        }
        const catalog = (manifest.catalogs ?? []).find(
          (c) => c.type === type && (q ? searchable(c) : browsable(c)),
        );
        if (!catalog) {
          state[i] = null;
          return;
        }
        const path = q
          ? `catalog/${type}/${encodeURIComponent(catalog.id)}/search=${encodeURIComponent(q)}.json`
          : `catalog/${type}/${encodeURIComponent(catalog.id)}.json`;
        const url = `${baseUrl(addon)}/${path}`;
        let items = catalogCache.get(url);
        if (!items) {
          const data = await fetchJson<{ metas?: RawMeta[] }>(url, deadline);
          items = (data.metas ?? []).map((m) => toItem(m, type)).filter((x): x is StremioItem => x !== null);
          catalogCache.set(url, items);
          if (catalogCache.size > CATALOG_CACHE_MAX) {
            catalogCache.delete(catalogCache.keys().next().value as string);
          }
        }
        lists[i] = items;
        state[i] = true;
      } catch (e) {
        state[i] = errText(e);
      } finally {
        emit();
      }
    }),
  );
  signal?.throwIfAborted();
  return snapshot();
}

/** Metadados completos; pra série, a lista de episódios. */
export async function getMeta(
  type: StremioType,
  imdbId: string,
  signal?: AbortSignal,
): Promise<{ item: StremioItem | null; episodes: StremioEpisode[] }> {
  const { items: metas } = await eachAddon(
    "meta",
    type,
    imdbId,
    async (_a, base) => {
      const data = await fetchJson<{ meta?: RawMeta }>(
        `${base}/meta/${type}/${encodeURIComponent(imdbId)}.json`,
        signal,
      );
      return data.meta ? [data.meta] : [];
    },
    signal,
  );
  const meta = metas.find((m) => m.videos?.length) ?? metas[0];
  if (!meta) return { item: null, episodes: [] };
  const episodes = (meta.videos ?? [])
    .map((v): StremioEpisode | null => {
      const season = v.season;
      const episode = v.episode ?? v.number;
      if (typeof season !== "number" || typeof episode !== "number" || !v.id) return null;
      return {
        id: v.id,
        season,
        episode,
        title: v.title ?? v.name ?? `Episódio ${episode}`,
        thumbnail: v.thumbnail,
        released: v.released,
      };
    })
    .filter((e): e is StremioEpisode => e !== null)
    .sort((a, b) => (a.season || 999) - (b.season || 999) || a.episode - b.episode);
  return { item: toItem(meta, type), episodes };
}

/* --------------------------------- streams --------------------------------- */

type RawStream = {
  url?: string;
  infoHash?: string;
  externalUrl?: string;
  ytId?: string;
  name?: string;
  title?: string;
  description?: string;
  behaviorHints?: { notWebReady?: boolean; proxyHeaders?: unknown };
};

const WEB_EXT = /\.(mp4|m4v|webm|m3u8)$/i;

function classify(s: RawStream, addon: string): StreamOption | null {
  const text = (s.description ?? s.title ?? "").trim();
  const name = (s.name ?? addon).replace(/\s+/g, " ").trim();
  const base = { addon, name, detail: text };
  if (s.url && /^https?:\/\//i.test(s.url)) {
    // Precisa de cabeçalhos especiais: o <video> do navegador não consegue mandar.
    if (s.behaviorHints?.proxyHeaders) return null;
    let path = s.url;
    try {
      path = new URL(s.url).pathname;
    } catch {
      return null;
    }
    const hls = /\.m3u8$/i.test(path);
    return {
      ...base,
      kind: hls ? "hls" : "direct",
      url: s.url,
      secure: s.url.startsWith("https:"),
      webReady: !s.behaviorHints?.notWebReady && (WEB_EXT.test(path) || !/\.[a-z0-9]{2,4}$/i.test(path)),
    };
  }
  if (s.infoHash) return { ...base, kind: "torrent", secure: true, webReady: false };
  if (s.externalUrl || s.ytId) return { ...base, kind: "external", secure: true, webReady: false };
  return null;
}

function score(s: StreamOption) {
  const playable = s.kind === "direct" || s.kind === "hls";
  return (playable ? 100 : 0) + (s.secure ? 20 : 0) + (s.webReady ? 10 : 0) + (s.kind === "hls" ? 1 : 0);
}

/**
 * Streams de todos os addons: tocáveis (http/https/HLS) primeiro; torrent
 * puro (P2P) vem sinalizado porque só o Stremio local consegue tocar.
 */
export async function getStreams(
  type: StremioType,
  id: string,
  signal?: AbortSignal,
  onUpdate?: (streams: StreamOption[], report: AddonReport[]) => void,
): Promise<{ streams: StreamOption[]; report: AddonReport[] }> {
  const sort = (all: StreamOption[]) =>
    all
      .map((s, i) => ({ s, i }))
      .sort((a, b) => score(b.s) - score(a.s) || a.i - b.i)
      .map((x) => x.s);
  const { items, report } = await eachAddon(
    "stream",
    type,
    id,
    async (addon, base, manifest) => {
      const data = await fetchJson<{ streams?: RawStream[] }>(
        `${base}/stream/${type}/${encodeURIComponent(id)}.json`,
        signal,
      );
      return (data.streams ?? [])
        .map((s) => classify(s, manifest.name || addon.name))
        .filter((s): s is StreamOption => s !== null);
    },
    signal,
    onUpdate && ((all, r) => onUpdate(sort(all), r)),
  );
  return { streams: sort(items), report };
}

export function isPlayable(s: StreamOption) {
  return s.kind === "direct" || s.kind === "hls";
}

/* -------------------------------- legendas --------------------------------- */

export async function getSubtitles(
  type: StremioType,
  id: string,
  signal?: AbortSignal,
): Promise<{ subtitles: SubtitleOption[]; report: AddonReport[] }> {
  const { items: all, report } = await eachAddon(
    "subtitles",
    type,
    id,
    async (addon, base, manifest) => {
      const data = await fetchJson<{ subtitles?: { url?: string; lang?: string }[] }>(
        `${base}/subtitles/${type}/${encodeURIComponent(id)}.json`,
        signal,
      );
      return (data.subtitles ?? [])
        .filter((s) => typeof s.url === "string" && /^https?:\/\//i.test(s.url) && s.lang)
        .map((s) => ({ lang: String(s.lang), url: s.url as string, addon: manifest.name || addon.name }));
    },
    signal,
  );
  const seen = new Set<string>();
  return { subtitles: all.filter((s) => (seen.has(s.url) ? false : (seen.add(s.url), true))), report };
}

const LANG_2: Record<string, string> = {
  eng: "en", por: "pt", pob: "pt-BR", spa: "es", spl: "es", fre: "fr", fra: "fr", ger: "de", deu: "de",
  ita: "it", jpn: "ja", kor: "ko", rus: "ru", chi: "zh", zho: "zh", ara: "ar", hin: "hi", tur: "tr",
  pol: "pl", dut: "nl", nld: "nl", swe: "sv", heb: "he", ell: "el", gre: "el", ukr: "uk",
};

export function langLabel(code: string): string {
  const c = code.toLowerCase();
  const tag = LANG_2[c] ?? (c.length <= 5 ? c : "");
  try {
    if (tag) {
      const name = new Intl.DisplayNames(["pt-BR"], { type: "language" }).of(tag);
      if (name) return name.charAt(0).toUpperCase() + name.slice(1);
    }
  } catch {
    // código que o Intl não entende
  }
  return code;
}

/** Prioridade na hora de escolher quais legendas levar: PT-BR, PT, EN, resto. */
export function langRank(code: string) {
  const c = code.toLowerCase();
  if (c === "pob" || c === "pt-br") return 0;
  if (c === "por" || c === "pt") return 1;
  if (c === "eng" || c === "en") return 2;
  return 3;
}

/** SRT (ou VTT) -> texto WebVTT que o <track> aceita. */
export function toVtt(text: string): string {
  const t = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n").trim();
  if (t.startsWith("WEBVTT")) return t;
  return `WEBVTT\n\n${t.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2")}`;
}
