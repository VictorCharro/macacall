/**
 * Avatar padrão: um macaco desenhado aqui mesmo (SVG próprio, sem serviço
 * externo), sorteado a partir do id aleatório de cada pessoa. Mesmo id =
 * mesmo macaco em todo lugar (lista de membros, call, chat); ids diferentes
 * caem em pelos, caras, cabelinhos e acessórios diferentes.
 */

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

function monkeySvg(seed: string) {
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

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
<rect width="100" height="100" fill="${bg}"/>
<circle cx="22" cy="52" r="13" fill="${fur}"/><circle cx="78" cy="52" r="13" fill="${fur}"/>
<circle cx="22" cy="52" r="7" fill="${face}"/><circle cx="78" cy="52" r="7" fill="${face}"/>
${tuft(tuftKind, fur)}
<ellipse cx="50" cy="54" rx="30" ry="31" fill="${fur}"/>
<circle cx="41" cy="49" r="11.5" fill="${face}"/><circle cx="59" cy="49" r="11.5" fill="${face}"/>
<ellipse cx="50" cy="65" rx="19" ry="14" fill="${face}"/>
${eyes(eyeKind)}
<ellipse cx="46.5" cy="59" rx="1.6" ry="2.2" fill="#3a1f14"/><ellipse cx="53.5" cy="59" rx="1.6" ry="2.2" fill="#3a1f14"/>
${mouth(mouthKind)}
${accessory(accKind, accent)}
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

/** Avatar de macaco (data URL SVG) a partir do id aleatório de cada pessoa. */
export function avatarUrl(seed: string) {
  let url = cache.get(seed);
  if (!url) {
    url = `data:image/svg+xml;utf8,${encodeURIComponent(monkeySvg(seed))}`;
    cache.set(seed, url);
  }
  return url;
}
