"use client";

/**
 * Enfeites do tema de fim de ano (temporário, ver src/lib/season.ts). Tudo
 * leve de propósito: CSS puro, nada de canvas nem timer por frame, e nada
 * por cima da call fora os fogos de 9 s da meia-noite. Com "reduzir
 * movimento" do sistema ligado, fica parado (sem neve, pisca e fogos).
 */

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import Image from "next/image";
import {
  getSeasonState,
  isViradaTest,
  newYearAt,
  prefersReducedMotion,
  seasonNow,
  setSeasonEnabled,
  spParts,
  subscribeSeason,
  type Season,
} from "@/lib/season";

const SERVER_STATE = { season: null, enabled: false } as const;

/** Pseudoaleatório fixo por índice (o React não gosta de Math.random no render). */
function rand(i: number, k: number) {
  const x = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

export function useSeasonState() {
  return useSyncExternalStore(subscribeSeason, getSeasonState, () => SERVER_STATE);
}

/** Tema ativo agora (null fora da época ou desligado em Configurações). */
export function useSeason(): Season | null {
  const s = useSeasonState();
  return s.enabled ? s.season : null;
}

// ---- Chapéus do logo (o gorila) ----

function SantaHat({ style }: { style: React.CSSProperties }) {
  return (
    <svg viewBox="19 3 73 38" aria-hidden className="pointer-events-none absolute drop-shadow" style={style}>
      <path d="M25 35C26 16 41 5 58 7c14 2 24 12 27 24c-6-6-12-8-16-7c3 3 5 7 6 11z" fill="#d6312f" />
      <path d="M58 7c14 2 24 12 27 24c-6-6-12-8-16-7c-2-8-6-13-11-17z" fill="#a8201f" opacity=".55" />
      <rect x="21" y="30" width="58" height="9.5" rx="4.75" fill="#fff" />
      <circle cx="85" cy="32.5" r="5.8" fill="#fff" />
    </svg>
  );
}

function PartyHat({ style }: { style: React.CSSProperties }) {
  return (
    <svg viewBox="30 -4 40 42" aria-hidden className="pointer-events-none absolute drop-shadow" style={style}>
      <path d="M50 1L35 33h30z" fill="#f2c94c" />
      <path d="M41 21l5 3M54 13l4 3M46 28l6 2M56 25l4 2" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" />
      <circle cx="50" cy="1.5" r="4" fill="#eb459e" />
      <rect x="33" y="31" width="34" height="4" rx="2" fill="#fff" />
    </svg>
  );
}

/** Logo do MacaCall (o gorila); no fim de ano ganha gorro ou chapéu de festa. */
export function BrandLogo({
  size,
  className = "",
  priority = false,
}: {
  size: number;
  className?: string;
  priority?: boolean;
}) {
  const season = useSeason();
  return (
    <span className="relative inline-block shrink-0 align-middle" style={{ width: size, height: size }}>
      <Image src="/brand.png" alt="" width={size} height={size} className={className} priority={priority} />
      {season === "natal" && (
        <SantaHat
          style={{
            width: size * 0.92,
            left: size * 0.02,
            top: -size * 0.36,
            transform: "rotate(-10deg)",
          }}
        />
      )}
      {season === "anonovo" && (
        <PartyHat
          style={{
            width: size * 0.46,
            left: size * 0.2,
            top: -size * 0.46,
            transform: "rotate(-16deg)",
          }}
        />
      )}
    </span>
  );
}

// ---- Pisca-pisca (embaixo do cabeçalho da lista de canais) ----

const BULBS: Record<Season, string[]> = {
  natal: ["#ff4d4d", "#ffd34d", "#4dd97a", "#4db8ff"],
  anonovo: ["#f2c94c", "#ffffff", "#e8c56a", "#fff1c2"],
};

/** Pisca-pisca de verdade: liga/desliga em degraus (steps), sem animar a cada frame. */
export function SeasonLights() {
  const season = useSeason();
  if (!season) return null;
  const colors = BULBS[season];
  return (
    <div aria-hidden className="pointer-events-none absolute inset-x-0 top-full z-10 h-4 overflow-hidden">
      <svg className="absolute inset-x-0 top-0 h-2 w-full" viewBox="0 0 100 8" preserveAspectRatio="none">
        <path d="M0 1Q5 6 10 1T20 1T30 1T40 1T50 1T60 1T70 1T80 1T90 1T100 1" stroke="#55665a" strokeWidth="1" fill="none" vectorEffect="non-scaling-stroke" />
      </svg>
      {Array.from({ length: 10 }, (_, i) => {
        const c = colors[i % colors.length];
        return (
          <span
            key={i}
            className="season-bulb absolute"
            style={{
              left: `${5 + i * 10}%`,
              top: 3,
              background: c,
              color: c,
              animationDelay: `${-(i % 3) * 0.8}s`,
            }}
          />
        );
      })}
    </div>
  );
}

// ---- Neve (natal) / confete dourado (ano novo) nas telas de entrada ----

export function Snowfall({ count = 26 }: { count?: number }) {
  const season = useSeason();
  const flakes = useMemo(
    () =>
      Array.from({ length: count }, (_, i) => ({
        left: rand(i, 1) * 100,
        size: 3 + rand(i, 2) * 5,
        duration: 9 + rand(i, 3) * 9,
        delay: -rand(i, 4) * 18,
        drift: (rand(i, 5) - 0.5) * 80,
        opacity: 0.45 + rand(i, 6) * 0.45,
      })),
    [count],
  );
  if (!season || prefersReducedMotion()) return null;
  const gold = season === "anonovo";
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 z-0 overflow-hidden">
      {flakes.map((f, i) => (
        <span
          key={i}
          className="season-flake"
          style={
            {
              left: `${f.left}%`,
              width: gold ? f.size * 0.7 : f.size,
              height: gold ? f.size * 1.3 : f.size,
              borderRadius: gold ? 1 : "50%",
              background: gold ? ["#f2c94c", "#ffffff", "#eb459e", "#57c7f2"][i % 4] : "#ffffff",
              opacity: f.opacity,
              animationDuration: `${f.duration}s`,
              animationDelay: `${f.delay}s`,
              "--drift": `${f.drift}px`,
            } as React.CSSProperties
          }
        />
      ))}
    </div>
  );
}

// ---- Textos ----

function newYearLabel(now: number) {
  const { year, month } = spParts(now);
  return month === 1 ? year : year + 1;
}

/** Frase das telas de senha e nome. */
export function SeasonGreeting() {
  const season = useSeason();
  if (!season) return null;
  const now = seasonNow();
  const { month } = spParts(now);
  const text =
    season === "natal"
      ? "Feliz Natal, bando!"
      : month === 1
        ? `Feliz ${newYearLabel(now)}, bando!`
        : `Boas festas! ${newYearLabel(now)} tá chegando`;
  return (
    <p className={`text-sm font-bold uppercase tracking-widest ${season === "natal" ? "text-[#ff6b6b]" : "text-[#f2c94c]"}`}>
      {text}
    </p>
  );
}

function formatLeft(ms: number) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  if (s < 60) return `${s}s`;
  const min = Math.ceil(s / 60);
  if (min < 60) return `${min}min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h}h ${m}min` : `${h}h`;
}

/**
 * Selinho no cabeçalho da lista de canais: "Feliz Natal"; no dia 31, a partir
 * das 18h, a contagem pra virada; depois, "Feliz 2027".
 */
export function SeasonBadge() {
  const season = useSeason();
  const [now, setNow] = useState(() => seasonNow());
  const nyEve = season === "anonovo" && spParts(now).month === 12;
  const target = newYearAt(spParts(now).year + 1);
  const left = target - now;
  const counting = nyEve && spParts(now).hour >= 18 && left > 0;

  useEffect(() => {
    if (!nyEve) return;
    // Atualiza devagar e só acelera no último minuto.
    const id = setTimeout(() => setNow(seasonNow()), left <= 61_000 ? 1000 : 15_000);
    return () => clearTimeout(id);
  }, [nyEve, now, left]);

  if (!season) return null;
  const text =
    season === "natal" ? "Feliz Natal" : counting ? `${newYearLabel(now)} em ${formatLeft(left)}` : nyEve ? "Boas festas" : `Feliz ${newYearLabel(now)}`;
  return (
    <span
      className={`ml-auto truncate rounded-full px-2 py-0.5 text-[10px] font-black uppercase tracking-wide tabular-nums ${
        season === "natal" ? "bg-[#d6312f]/20 text-[#ff7b7b]" : "bg-[#f2c94c]/15 text-[#f2c94c]"
      }`}
      title={season === "natal" ? "Tema de Natal (desliga em Configurações)" : "Tema de Ano Novo (desliga em Configurações)"}
    >
      {text}
    </span>
  );
}

// ---- Fogos da meia-noite ----

const FIREWORKS_MS = 9000;
const FIRE_COLORS = ["#f2c94c", "#ff4d6d", "#57c7f2", "#7dff9a", "#ffffff", "#c58bff"];

function Fireworks({ year, onDone }: { year: number; onDone: () => void }) {
  const reduced = prefersReducedMotion();
  const bursts = useMemo(
    () =>
      Array.from({ length: 8 }, (_, i) => ({
        x: 12 + rand(i, 7) * 76,
        y: 12 + rand(i, 8) * 45,
        delay: i * 0.7 + rand(i, 9) * 0.4,
        color: FIRE_COLORS[i % FIRE_COLORS.length],
        radius: 70 + rand(i, 10) * 60,
      })),
    [],
  );
  useEffect(() => {
    const id = setTimeout(onDone, FIREWORKS_MS);
    return () => clearTimeout(id);
  }, [onDone]);

  return createPortal(
    <div aria-hidden className="pointer-events-none fixed inset-0 z-[200] overflow-hidden">
      {!reduced &&
        bursts.map((b, i) => (
          <div key={i} className="absolute" style={{ left: `${b.x}%`, top: `${b.y}%` }}>
            {Array.from({ length: 14 }, (_, j) => (
              <span
                key={j}
                className="season-spark"
                style={
                  {
                    background: b.color,
                    color: b.color,
                    animationDelay: `${b.delay}s`,
                    "--a": `${(360 / 14) * j}deg`,
                    "--r": `${b.radius}px`,
                  } as React.CSSProperties
                }
              />
            ))}
          </div>
        ))}
      <div className="season-banner absolute inset-x-0 top-[18%] text-center">
        <p className="text-5xl font-black text-[#f2c94c] drop-shadow-[0_4px_24px_rgba(0,0,0,0.6)] sm:text-7xl">
          Feliz {year}!
        </p>
      </div>
    </div>,
    document.body,
  );
}

const FIRED_KEY = "macacall-fogos";

/**
 * Solta os fogos na virada: um setTimeout até a meia-noite (nada de polling).
 * Quem abrir o app nos primeiros 20 min do ano também vê, uma vez só.
 */
export function NewYearFireworks() {
  const season = useSeason();
  const [show, setShow] = useState<number | null>(null);

  useEffect(() => {
    if (season !== "anonovo") return;
    const now = seasonNow();
    const { year, month } = spParts(now);
    const fire = (y: number) => {
      try {
        if (!isViradaTest && sessionStorage.getItem(FIRED_KEY) === String(y)) return;
        sessionStorage.setItem(FIRED_KEY, String(y));
      } catch {
        // sem sessionStorage: solta mesmo assim
      }
      setShow(y);
    };
    if (month === 1) {
      if (now - newYearAt(year) < 20 * 60_000) fire(year);
      return;
    }
    const left = newYearAt(year + 1) - now;
    if (left > 24 * 3_600_000) return;
    const id = setTimeout(() => fire(year + 1), left);
    return () => clearTimeout(id);
  }, [season]);

  if (show === null) return null;
  return <Fireworks year={show} onDone={() => setShow(null)} />;
}

// ---- Configurações > Fim de ano ----

export function SeasonSettingsTab() {
  const { season, enabled } = useSeasonState();
  return (
    <div className="flex flex-col gap-3">
      <button
        type="button"
        onClick={() => setSeasonEnabled(!enabled)}
        className="flex items-center justify-between gap-4 rounded-lg border border-border bg-background px-3 py-2.5 text-left text-sm text-foreground transition hover:border-secondary/60"
      >
        <span>
          <span className="block font-semibold text-accent">
            Tema de {season === "anonovo" ? "Ano Novo" : "Natal"}
          </span>
          <span className="mt-0.5 block text-xs text-muted">
            {season === "anonovo"
              ? "Chapéu de festa nos macacos e no logo, cores douradas, pisca-pisca, contagem da virada no dia 31 e fogos à meia-noite."
              : "Gorro, chifre de rena e cachecol nos macacos, gorro no logo, cores de Natal, pisca-pisca, neve na entrada e sininho ao entrar na call."}
          </span>
        </span>
        <span className={`relative h-5 w-9 shrink-0 rounded-full transition ${enabled ? "bg-secondary" : "bg-card-3"}`}>
          <span
            className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${enabled ? "left-[18px]" : "left-0.5"}`}
          />
        </span>
      </button>
      <p className="text-xs text-muted">
        É temporário: some sozinho no dia 7 de janeiro. Desligar vale só pra você, neste aparelho. Áudio e
        transmissão não mudam em nada.
      </p>
    </div>
  );
}
