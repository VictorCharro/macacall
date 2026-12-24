/**
 * Avatar padrão: um macaco desenhado aqui mesmo (SVG próprio, sem serviço
 * externo), sorteado a partir do id aleatório de cada pessoa. Mesmo id =
 * mesmo macaco em todo lugar (lista de membros, call, chat); ids diferentes
 * caem em pelos, caras, cabelinhos e acessórios diferentes.
 */

import { activeSeason, type Season } from "@/lib/season";

const FUR = ["#8b5a2b", "#6f4423", "#a0522d", "#5b3a29", "#c08040", "#7a7a7a", "#3b2f2f", "#b5651d", "#d2a05a", "#4e342e"];
const FACE = ["#f1c9a5", "#e8b48a", "#f5d6b8", "#dca37b", "#f0bfa0"];
const BG = ["#5865f2", "#57f287", "#fee75c", "#eb459e", "#ed4245", "#3ba55d", "#faa61a", "#9b59b6", "#1abc9c", "#e67e22", "#34495e", "#2d7d9a"];
const ACCENT = ["#ed4245", "#5865f2", "#fee75c", "#57f287", "#eb459e", "#ffffff", "#1e1f22", "#faa61a"];

function hash(str: string) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(r: () => number, list: T[]): T {
  return list[Math.floor(r() * list.length)];
}

function eyes(kind: number) {
  const ink = "#1b1b1b";
  switch (kind) {
    case 1: // sonolento
      return `<path d="M36 49q5 4 10 0M54 49q5 4 10 0" stroke="${ink}" stroke-width="2.6" fill="none" stroke-linecap="round"/>`;
    case 2: // piscando
      return `<circle cx="41" cy="48" r="4" fill="${ink}"/><circle cx="42.3" cy="46.6" r="1.3" fill="#fff"/><path d="M54 48q5 -4 10 0" stroke="${ink}" stroke-width="2.6" fill="none" stroke-linecap="round"/>`;
    case 3: // arregalado
      return `<circle cx="41" cy="47" r="6" fill="#fff"/><circle cx="59" cy="47" r="6" fill="#fff"/><circle cx="42" cy="48" r="3.2" fill="${ink}"/><circle cx="58" cy="48" r="3.2" fill="${ink}"/>`;
    case 4: // bravo
      return `<path d="M34 41l11 4M66 41l-11 4" stroke="${ink}" stroke-width="2.6" stroke-linecap="round"/><circle cx="41" cy="49" r="3.6" fill="${ink}"/><circle cx="59" cy="49" r="3.6" fill="${ink}"/>`;
    default: // normal
      return `<circle cx="41" cy="48" r="4" fill="${ink}"/><circle cx="59" cy="48" r="4" fill="${ink}"/><circle cx="42.3" cy="46.6" r="1.3" fill="#fff"/><circle cx="60.3" cy="46.6" r="1.3" fill="#fff"/>`;
  }
}

function mouth(kind: number) {
  const ink = "#3a1f14";
  switch (kind) {
    case 1: // boca aberta rindo
      return `<path d="M42 66q8 10 16 0z" fill="${ink}"/><path d="M45.5 70q4.5 3 9 0" fill="#e5636f"/>`;
    case 2: // língua pra fora
      return `<path d="M42 66q8 5 16 0" stroke="${ink}" stroke-width="2.4" fill="none" stroke-linecap="round"/><path d="M48 68h6v4a3 3 0 0 1-6 0z" fill="#e5636f"/>`;
    case 3: // de canto
      return `<path d="M43 68q8 2 15 -4" stroke="${ink}" stroke-width="2.4" fill="none" stroke-linecap="round"/>`;
    case 4: // "o"
      return `<ellipse cx="50" cy="68" rx="3.6" ry="4.2" fill="${ink}"/>`;
    default: // sorriso
      return `<path d="M42 65q8 8 16 0" stroke="${ink}" stroke-width="2.4" fill="none" stroke-linecap="round"/>`;
  }
}

function tuft(kind: number, fur: string) {
  switch (kind) {
    case 1:
      return `<path d="M44 24q6 -10 6 0q4 -9 7 1" fill="${fur}"/>`;
    case 2:
      return `<path d="M40 25q10 -14 20 0q-10 -5 -20 0z" fill="${fur}"/>`;
    case 3:
      return `<path d="M47 23q3 -12 6 0" fill="${fur}"/>`;
    default:
      return "";
  }
}

function accessory(kind: number, color: string) {
  switch (kind) {
    case 1: // boné
      return `<path d="M24 36q26 -26 52 0z" fill="${color}"/><path d="M50 34q22 -2 32 4q-14 2 -32 0z" fill="${color}" opacity=".85"/>`;
    case 2: // fone
      return `<path d="M22 50q0 -32 28 -32t28 32" stroke="#2b2d31" stroke-width="4" fill="none"/><rect x="15" y="44" width="10" height="16" rx="4" fill="${color}"/><rect x="75" y="44" width="10" height="16" rx="4" fill="${color}"/>`;
    case 3: // óculos escuros
      return `<rect x="32" y="42" width="15" height="10" rx="4" fill="#111"/><rect x="53" y="42" width="15" height="10" rx="4" fill="#111"/><path d="M47 46h6" stroke="#111" stroke-width="2.4"/>`;
    case 4: // laço
      return `<path d="M60 22l10 -6v12zM60 22l-10 -6v12z" fill="${color}"/><circle cx="60" cy="22" r="3" fill="${color}"/>`;
    case 5: // coroa
      return `<path d="M36 30l4 -12 6 8 4 -10 4 10 6 -8 4 12z" fill="#fcd34d" stroke="#d4a017" stroke-width="1.2"/>`;
    case 6: // gorro
      return `<path d="M24 38q26 -30 52 0z" fill="${color}"/><rect x="23" y="34" width="54" height="7" rx="3.5" fill="#fff" opacity=".9"/><circle cx="50" cy="13" r="5" fill="#fff"/>`;
    default:
      return "";
  }
}

// ---- Fim de ano (temporário, ver src/lib/season.ts) ----

const XMAS_BG = ["#0f5257", "#1f7a43", "#0f3d2e", "#7a1f2b", "#1b3a5c", "#9c6b12"];
const NY_BG = ["#1b2a4a", "#2b1d4e", "#14324a", "#3a2a10", "#232428", "#40163a"];
const NY_HAT = ["#f2c94c", "#eb459e", "#57c7f2", "#9b6bff", "#ff8a3d", "#e8e8e8"];

/** Gorro de Papai Noel caindo pro lado direito. */
const SANTA_HAT = `<path d="M25 35C26 16 41 5 58 7c14 2 24 12 27 24c-6-6-12-8-16-7c3 3 5 7 6 11z" fill="#d6312f"/><path d="M58 7c14 2 24 12 27 24c-6-6-12-8-16-7c-2-8-6-13-11-17z" fill="#a8201f" opacity=".55"/><rect x="21" y="30" width="58" height="9.5" rx="4.75" fill="#fff"/><circle cx="85" cy="32.5" r="5.8" fill="#fff"/>`;

/** Chifre de rena + nariz vermelho. */
const ANTLERS = `<g stroke="#7a4a22" stroke-width="3.6" stroke-linecap="round" fill="none"><path d="M36 30L28 9M31 18l-8-3M29 12l5-7"/><path d="M64 30l8-21M69 18l8-3M71 12l-5-7"/></g>`;
const RED_NOSE = `<circle cx="50" cy="58.5" r="5" fill="#e3242b"/><circle cx="48.4" cy="56.8" r="1.5" fill="#fff" opacity=".8"/>`;

/** Gorro de duende verde com sininho. */
const ELF_HAT = `<path d="M26 35Q36 2 70 4Q58 14 74 35z" fill="#1f8a4c"/><rect x="22" y="30" width="56" height="8.5" rx="4.25" fill="#c62828"/><circle cx="70" cy="4.5" r="4.2" fill="#f2c94c"/>`;

/** Cachecol listrado + protetor de orelha. */
const SCARF = `<path d="M23 82q27 11 54 0l2 9q-29 12-58 0z" fill="#c62828"/><path d="M33 86l3 10M45 88l1 10M57 88l-1 10M68 86l-3 10" stroke="#fff" stroke-width="3"/><rect x="60" y="88" width="10" height="14" rx="2" fill="#c62828"/><path d="M22 50q0-32 28-32t28 32" stroke="#c62828" stroke-width="3.5" fill="none"/><circle cx="22" cy="52" r="9" fill="#fff"/><circle cx="78" cy="52" r="9" fill="#fff"/>`;

function partyHat(color: string) {
  return `<g transform="rotate(-14 50 30)"><path d="M50 1L35 33h30z" fill="${color}"/><path d="M41 21l5 3M54 13l4 3M46 28l6 2M56 25l4 2" stroke="#fff" stroke-width="2.6" stroke-linecap="round" opacity=".85"/><circle cx="50" cy="2" r="4" fill="#fff"/><rect x="33" y="31" width="34" height="4" rx="2" fill="#fff" opacity=".9"/></g>`;
}

/** Óculos de estrela dourados. */
const STAR_GLASSES = `<g fill="#f2c94c" stroke="#b88a12" stroke-width="1"><path d="M41 38l2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.1 5.9-.8z"/><path d="M59 38l2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.1 5.9-.8z"/></g><path d="M48 46h4" stroke="#b88a12" stroke-width="2"/>`;

/** Tiara com estrelinhas. */
const TIARA = `<path d="M28 34q22-16 44 0" stroke="#f2c94c" stroke-width="3.5" fill="none"/><g fill="#f2c94c"><path d="M50 12l2.4 5 5.5.8-4 3.9.9 5.4-4.8-2.6-4.8 2.6.9-5.4-4-3.9 5.5-.8z"/><circle cx="36" cy="22" r="3"/><circle cx="64" cy="22" r="3"/></g>`;

function confetti(r: () => number) {
  const colors = ["#f2c94c", "#eb459e", "#57c7f2", "#ffffff"];
  let out = "";
  for (let i = 0; i < 9; i++) {
    const x = Math.round(r() * 100);
    const y = Math.round(r() * 100);
    // só nas bordas, longe da cara
    if (x > 18 && x < 82 && y > 14) continue;
    out += `<rect x="${x}" y="${y}" width="3" height="5" rx="1" fill="${pick(r, colors)}" transform="rotate(${Math.round(r() * 90)} ${x} ${y})"/>`;
  }
  return out;
}

type Decor = { bg: string; back: string; front: string };

function seasonDecor(seed: string, season: Season): Decor {
  const r = rng(hash(`${seed}|${season}`));
  if (season === "natal") {
    const bg = pick(r, XMAS_BG);
    const roll = r();
    if (roll < 0.55) return { bg, back: "", front: SANTA_HAT };
    if (roll < 0.75) return { bg, back: ANTLERS, front: RED_NOSE };
    if (roll < 0.9) return { bg, back: "", front: ELF_HAT };
    return { bg, back: "", front: SCARF };
  }
  const bg = pick(r, NY_BG);
  const dots = confetti(r);
  const roll = r();
  if (roll < 0.55) return { bg, back: dots, front: partyHat(pick(r, NY_HAT)) };
  if (roll < 0.8) return { bg, back: dots, front: STAR_GLASSES };
  return { bg, back: dots, front: TIARA };
}

function monkeySvg(seed: string, season: Season | null = null) {
  const r = rng(hash(seed || "macaco"));
  const fur = pick(r, FUR);
  const face = pick(r, FACE);
  const bg = pick(r, BG);
  const accent = pick(r, ACCENT);
  const eyeKind = Math.floor(r() * 5);
  const mouthKind = Math.floor(r() * 5);
  const tuftKind = Math.floor(r() * 4);
  // ~metade sem acessório, pra não ficar todo mundo fantasiado
  const accKind = r() < 0.5 ? 0 : 1 + Math.floor(r() * 6);
  // Fim de ano: troca o fundo e o acessório (o macaco em si continua igual).
  const decor = season ? seasonDecor(seed, season) : null;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
<rect width="100" height="100" fill="${decor?.bg ?? bg}"/>
${decor?.back ?? ""}
<circle cx="22" cy="52" r="13" fill="${fur}"/><circle cx="78" cy="52" r="13" fill="${fur}"/>
<circle cx="22" cy="52" r="7" fill="${face}"/><circle cx="78" cy="52" r="7" fill="${face}"/>
${tuft(tuftKind, fur)}
<ellipse cx="50" cy="54" rx="30" ry="31" fill="${fur}"/>
<circle cx="41" cy="49" r="11.5" fill="${face}"/><circle cx="59" cy="49" r="11.5" fill="${face}"/>
<ellipse cx="50" cy="65" rx="19" ry="14" fill="${face}"/>
${eyes(eyeKind)}
<ellipse cx="46.5" cy="59" rx="1.6" ry="2.2" fill="#3a1f14"/><ellipse cx="53.5" cy="59" rx="1.6" ry="2.2" fill="#3a1f14"/>
${mouth(mouthKind)}
${decor ? decor.front : accessory(accKind, accent)}
</svg>`;
}

/**
 * Sorteio do macaco desta abertura do app: muda toda vez que a pessoa abre o
 * app de novo, mas fica igual pra todo mundo enquanto ela está aberta (vai
 * pros outros no atributo "av" da presença, ver LobbyProvider).
 */
export const sessionAvatarSeed =
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : String(Math.random());

const cache = new Map<string, string>();

/**
 * Avatar de macaco (data URL SVG) a partir do id aleatório de cada pessoa.
 * No fim de ano (tema ligado) ganha gorro, chifre de rena, chapéu de festa...
 */
export function avatarUrl(seed: string) {
  const season = activeSeason();
  const key = `${season ?? ""}|${seed}`;
  let url = cache.get(key);
  if (!url) {
    url = `data:image/svg+xml;utf8,${encodeURIComponent(monkeySvg(seed, season))}`;
    cache.set(key, url);
  }
  return url;
}
