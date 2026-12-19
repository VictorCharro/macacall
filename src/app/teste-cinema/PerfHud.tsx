"use client";

// TESTE TEMPORÁRIO (só na branch, nunca na master): mede a fluidez do catálogo.
import { useEffect, useRef, useState } from "react";

type Frames = { n: number; fps: number; p95: number; slow: number; worst: number; longMs: number; longN: number };

function measure(ms: number, step: (k: number) => void): Promise<Frames> {
  return new Promise((done) => {
    const d: number[] = [];
    let longMs = 0;
    let longN = 0;
    let obs: PerformanceObserver | null = null;
    try {
      obs = new PerformanceObserver((l) => {
        for (const e of l.getEntries()) {
          longMs += e.duration;
          longN++;
        }
      });
      obs.observe({ type: "long-animation-frame", buffered: false });
    } catch {}
    const t0 = performance.now();
    let last = t0;
    const tick = (t: number) => {
      d.push(t - last);
      last = t;
      const k = Math.min(1, (t - t0) / ms);
      step(k);
      if (k < 1) requestAnimationFrame(tick);
      else {
        obs?.disconnect();
        const s = d.slice(1).sort((a, b) => a - b);
        const tot = s.reduce((a, b) => a + b, 0);
        done({
          n: s.length,
          fps: Math.round((s.length / tot) * 1000),
          p95: Math.round(s[Math.floor(s.length * 0.95)] ?? 0),
          slow: s.filter((x) => x > 33).length,
          worst: Math.round(s[s.length - 1] ?? 0),
          longMs: Math.round(longMs),
          longN,
        });
      }
    };
    requestAnimationFrame((t) => {
      last = t;
      requestAnimationFrame(tick);
    });
  });
}

const fmt = (f: Frames) =>
  `${f.fps}fps p95=${f.p95}ms lentos(>33ms)=${f.slow}/${f.n} pior=${f.worst}ms quadros_longos(LoAF)=${f.longN}/${f.longMs}ms`;

function images() {
  const imgs = [...document.querySelectorAll("img")];
  const ok = imgs.filter((i) => i.complete && i.naturalWidth > 0);
  const dpr = window.devicePixelRatio || 1;
  let nat = 0;
  let shown = 0;
  // Com srcset o naturalWidth vem corrigido pela densidade: o tamanho real
  // do arquivo vem do "/w185/" da URL do TMDB.
  const real = (i: HTMLImageElement) => {
    const w = Number(/\/t\/p\/w(\d+)\//.exec(i.currentSrc)?.[1]);
    return w ? [w, Math.round((i.naturalHeight * w) / i.naturalWidth)] : [i.naturalWidth, i.naturalHeight];
  };
  for (const i of ok) {
    const [rw, rh] = real(i);
    nat += rw * rh;
    shown += Math.max(1, i.clientWidth * dpr) * Math.max(1, i.clientHeight * dpr);
  }
  const poster = ok.find((i) => i.closest("button") && i.clientWidth > 100 && i.clientWidth < 200);
  const kinds = new Map<string, string>();
  for (const i of ok) {
    const k = i.currentSrc.replace(/^https?:\/\//, "").replace(/\/(tt|tmdb)[^/]*/g, "/ID").replace(/\/[A-Za-z0-9_-]{20,}\.(jpg|png|webp)/, "/F.$1").slice(0, 60);
    if (!kinds.has(k)) kinds.set(k, `${real(i).join("x")}->${i.clientWidth}x${i.clientHeight}`);
  }
  const census = [...kinds].slice(0, 15).map(([k, v]) => `  ${k} ${v}`).join("\n");
  return census + `\nimgs=${imgs.length} carregadas=${ok.length} pixels_decodificados=${(nat / 1e6).toFixed(1)}M (~${Math.round((nat * 4) / 1e6)}MB) pixels_na_tela=${(shown / 1e6).toFixed(1)}M exemplo_poster=${poster ? `${real(poster).join("x")}->${poster.clientWidth}x${poster.clientHeight}` : "-"}`;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function PerfHud() {
  const [out, setOut] = useState("pronto");
  const [busy, setBusy] = useState(false);

  async function run() {
    setBusy(true);
    const lines: string[] = [];
    const log = (s: string) => {
      lines.push(s);
      setOut(lines.join("\n"));
    };
    const v = document.querySelector<HTMLElement>(".scroll-hover.overflow-y-auto");
    if (!v) {
      log("catálogo não achado");
      setBusy(false);
      return;
    }
    await sleep(500);
    log("parado (topo, destaque): " + fmt(await measure(3000, () => {})));
    const max = v.scrollHeight - v.clientHeight;
    log(
      "rolar pra baixo e voltar: " +
        fmt(
          await measure(6000, (k) => {
            v.scrollTop = (k < 0.5 ? k * 2 : (1 - k) * 2) * max;
          }),
        ),
    );
    const rows = [...document.querySelectorAll<HTMLElement>(".no-scrollbar.overflow-x-auto")].slice(0, 3);
    v.scrollTop = 300;
    await sleep(800);
    log(
      `fileiras (${rows.length}) pro lado e voltar: ` +
        fmt(
          await measure(5000, (k) => {
            for (const r of rows) r.scrollLeft = (k < 0.5 ? k * 2 : (1 - k) * 2) * (r.scrollWidth - r.clientWidth);
          }),
        ),
    );
    const cards = rows.flatMap((r) => [...r.querySelectorAll<HTMLElement>(":scope > button")].slice(0, 5));
    const outside = document.querySelector("main") as HTMLElement;
    log(
      `hover (${cards.length} pôsteres): ` +
        fmt(
          await measure(cards.length * 800, (k) => {
            const i = Math.min(cards.length - 1, Math.floor(k * cards.length));
            const c = cards[i];
            if (c.dataset.h !== "1") {
              cards.forEach((x) => {
                if (x.dataset.h === "1") {
                  x.dataset.h = "";
                  x.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: outside }));
                }
              });
              c.dataset.h = "1";
              c.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: outside }));
            }
          }),
        ),
    );
    cards.forEach((x) => {
      x.dataset.h = "";
      x.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: outside }));
    });
    v.scrollTop = 0;
    log(images());
    const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    if (mem) log(`heap JS=${Math.round(mem.usedJSHeapSize / 1e6)}MB`);
    log(`dom=${document.getElementsByTagName("*").length} nós`);
    log("FIM");
    setBusy(false);
  }

  const auto = useRef(false);
  useEffect(() => {
    if (auto.current || !location.search.includes("auto")) return;
    auto.current = true;
    const t = setInterval(() => {
      if (document.querySelectorAll(".no-scrollbar.overflow-x-auto").length >= 8) {
        clearInterval(t);
        setTimeout(run, 4000);
      }
    }, 500);
    return () => clearInterval(t);
  });

  return (
    <div className="fixed bottom-2 left-2 z-[200] max-w-[560px] rounded bg-black/90 p-2 text-[11px] text-white">
      <button type="button" disabled={busy} onClick={run} className="rounded bg-primary px-2 py-1">
        {busy ? "medindo..." : "Medir fluidez"}
      </button>
      <pre id="perf-out" className="mt-1 whitespace-pre-wrap">
        {out}
      </pre>
    </div>
  );
}
