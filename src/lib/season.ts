/**
 * Tema de fim de ano (temporário): liga sozinho de 15/12 a 06/01, no horário
 * de Brasília, e some sozinho no dia 07/01. "natal" até 30/12, "anonovo" de
 * 31/12 a 06/01 (contagem da virada e fogos na meia-noite). Dá pra desligar
 * em Configurações > Fim de ano (salvo no aparelho).
 *
 * Teste: `?tema=natal`, `?tema=anonovo` ou `?tema=virada` (finge que faltam
 * 15 s pra meia-noite do dia 31) na URL força o tema só naquele carregamento.
 */

export type Season = "natal" | "anonovo";

const KEY = "macacall-tema-fim-de-ano";
const TZ = "America/Sao_Paulo";
/** Brasília não tem horário de verão desde 2019: meia-noite = 03:00 UTC. */
const SP_OFFSET_HOURS = 3;

type Override = Season | "virada" | null;

function readOverride(): Override {
  if (typeof window === "undefined") return null;
  const v = new URLSearchParams(window.location.search).get("tema");
  return v === "natal" || v === "anonovo" || v === "virada" ? v : null;
}

const override = readOverride();

/** Meia-noite de 1º de janeiro de `year` em Brasília, em ms UTC. */
export function newYearAt(year: number) {
  return Date.UTC(year, 0, 1, SP_OFFSET_HOURS);
}

// No teste "virada" o relógio do tema anda 15 s antes da próxima meia-noite.
const clockShift = (() => {
  if (override !== "virada") return 0;
  const target = newYearAt(new Date().getUTCFullYear() + 1) - 15_000;
  return target - Date.now();
})();

/** Agora, no relógio do tema (igual ao real fora do teste "virada"). */
export function seasonNow() {
  return Date.now() + clockShift;
}

const partsFmt =
  typeof Intl !== "undefined"
    ? new Intl.DateTimeFormat("en-US", {
        timeZone: TZ,
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        hourCycle: "h23",
      })
    : null;

/** Data e hora em Brasília. */
export function spParts(ms: number) {
  if (!partsFmt) {
    const d = new Date(ms - SP_OFFSET_HOURS * 3_600_000);
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours() };
  }
  const out = { year: 0, month: 0, day: 0, hour: 0 };
  for (const p of partsFmt.formatToParts(new Date(ms))) {
    if (p.type === "year") out.year = Number(p.value);
    else if (p.type === "month") out.month = Number(p.value);
    else if (p.type === "day") out.day = Number(p.value);
    else if (p.type === "hour") out.hour = Number(p.value);
  }
  return out;
}

export function seasonAt(ms: number): Season | null {
  const { month, day } = spParts(ms);
  if (month === 12 && day >= 15 && day <= 30) return "natal";
  if ((month === 12 && day === 31) || (month === 1 && day <= 6)) return "anonovo";
  return null;
}

function calendarSeason(): Season | null {
  if (override === "virada") return "anonovo";
  if (override) return override;
  return seasonAt(seasonNow());
}

function readEnabled() {
  try {
    return localStorage.getItem(KEY) !== "0";
  } catch {
    return true;
  }
}

type State = { season: Season | null; enabled: boolean };

let state: State =
  typeof window === "undefined" ? { season: null, enabled: false } : { season: calendarSeason(), enabled: readEnabled() };

const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

function activeOf(s: State): Season | null {
  return s.enabled ? s.season : null;
}

function applyDocument() {
  if (typeof document === "undefined") return;
  const active = activeOf(state);
  if (active) document.documentElement.dataset.season = active;
  else delete document.documentElement.dataset.season;
}

function setState(next: State) {
  if (next.season === state.season && next.enabled === state.enabled) return;
  state = next;
  applyDocument();
  for (const l of listeners) l();
}

applyDocument();

export function subscribeSeason(listener: () => void) {
  listeners.add(listener);
  // A data só precisa ser conferida de vez em quando (troca de natal pra ano
  // novo, e o fim no dia 7). Um timer só pra todo mundo.
  if (!timer && typeof window !== "undefined") {
    timer = setInterval(() => setState({ ...state, season: calendarSeason() }), 5 * 60_000);
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

export function getSeasonState(): State {
  return state;
}

/** Tema ligado agora (null fora da época ou desligado pela pessoa). */
export function activeSeason(): Season | null {
  return activeOf(state);
}

export function setSeasonEnabled(enabled: boolean) {
  try {
    localStorage.setItem(KEY, enabled ? "1" : "0");
  } catch {
    // sem localStorage: vale só nesta sessão
  }
  setState({ ...state, enabled });
}

/** Quem pede pra ver os fogos (teste "virada" ou o app aberto logo após a meia-noite). */
export const isViradaTest = override === "virada";

export function prefersReducedMotion() {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}
