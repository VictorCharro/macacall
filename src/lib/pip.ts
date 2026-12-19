"use client";

import { useSyncExternalStore } from "react";

/**
 * Picture in picture (janelinha por cima de tudo, pedido do dono 19/12).
 *
 * A janelinha é uma janela de verdade, do mesmo site, em que o app desenha
 * com `createPortal` (PipHost). Dois jeitos de conseguir essa janela:
 * - **desktop**: `window.open` com o nome `macacall-pip`; o main.js do
 *   Electron transforma em janela sem moldura, sempre no topo (nível do
 *   overlay, fica por cima de jogo em janela/sem borda), que não rouba o foco
 *   do jogo. Arrastar e redimensionar vão pelo main.js (`pip.moveStart`).
 * - **navegador**: Document Picture-in-Picture (Chrome/Edge 116+), que já
 *   vem com barra pra arrastar e borda pra redimensionar.
 * Sem nenhum dos dois (Firefox, Safari, desktop antigo), a opção não aparece.
 *
 * O vídeo NÃO é copiado: tela da call usa a mesma faixa do LiveKit (zero
 * custo a mais) e o Cinema muda o próprio player pra janelinha (um download,
 * um decode, controles iguais).
 */

export type PipTarget =
  | {
      kind: "track";
      identity: string;
      /** "camera" ou o nome da faixa da tela ("screen", "screen-2", "cinema"...). */
      trackKey: string;
      label: string;
    }
  | { kind: "cinema"; index: number; label: string };

type DesktopPip = {
  moveStart: (mode: "move" | "resize") => void;
  moveEnd: () => void;
};

type DocPipApi = {
  requestWindow: (opts?: { width?: number; height?: number }) => Promise<Window>;
  window: Window | null;
};

declare global {
  interface Window {
    documentPictureInPicture?: DocPipApi;
  }
}

/** Ponte do desktop (preload.js). Desktop antigo não tem: sem janelinha. */
export function desktopPip(): DesktopPip | null {
  if (typeof window === "undefined") return null;
  const d = (window as unknown as { macacallDesktop?: { pip?: DesktopPip } }).macacallDesktop;
  return d?.pip ?? null;
}

export type PipMode = "desktop" | "document" | null;

export function pipMode(): PipMode {
  if (typeof window === "undefined") return null;
  if (desktopPip()) return "desktop";
  // Dentro do Electron sem a ponte (app desatualizado) o Document PiP não
  // abre janela nenhuma: melhor esconder a opção.
  if (navigator.userAgent.includes("Electron")) return null;
  if (window.documentPictureInPicture) return "document";
  return null;
}

type Snapshot = { target: PipTarget | null; root: HTMLElement | null };

let snapshot: Snapshot = { target: null, root: null };
let pipWin: Window | null = null;
const listeners = new Set<() => void>();

function emit(next: Snapshot) {
  snapshot = next;
  for (const l of listeners) l();
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function usePip(): Snapshot {
  return useSyncExternalStore(subscribe, () => snapshot, () => snapshot);
}

export function getPipTarget() {
  return snapshot.target;
}

export function sameTarget(a: PipTarget | null, b: PipTarget | null) {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === "cinema" && b.kind === "cinema") return a.index === b.index;
  if (a.kind === "track" && b.kind === "track") return a.identity === b.identity && a.trackKey === b.trackKey;
  return false;
}

const DEFAULT_W = 480;
const DEFAULT_H = 270;

/** Copia o CSS do app (Tailwind, fontes) e as classes do <html>/<body>. */
function prepareDocument(win: Window) {
  const doc = win.document;
  doc.title = "MacaCall";
  doc.documentElement.className = document.documentElement.className;
  doc.documentElement.style.cssText = "height:100%;background:#000;color-scheme:dark;";
  for (const node of Array.from(document.head.querySelectorAll("link[rel='stylesheet'], style"))) {
    if (node instanceof HTMLLinkElement) {
      const link = doc.createElement("link");
      link.rel = "stylesheet";
      link.href = node.href; // absoluto: o about:blank não tem o mesmo endereço
      if (node.media) link.media = node.media;
      doc.head.appendChild(link);
    } else {
      doc.head.appendChild(doc.importNode(node, true));
    }
  }
  const body = doc.body;
  body.className = document.body.className;
  // Sem o padding da barra de título que o desktop injeta na janela principal.
  body.style.cssText = "margin:0;padding:0;height:100%;overflow:hidden;background:#000;";
  const root = doc.createElement("div");
  root.id = "macacall-pip";
  root.style.cssText = "position:fixed;inset:0;display:flex;";
  body.appendChild(root);
  return root;
}

function adopt(win: Window, target: PipTarget) {
  pipWin = win;
  const root = prepareDocument(win);
  const onGone = () => {
    if (pipWin !== win) return;
    pipWin = null;
    emit({ target: null, root: null });
  };
  win.addEventListener("pagehide", onGone);
  win.addEventListener("unload", onGone);
  // O player do YouTube (IFrame API carregada na janela principal) conversa
  // por postMessage com o iframe; na janelinha as respostas do iframe chegam
  // na janelinha, não na principal. Repassa pra API continuar funcionando.
  win.addEventListener("message", (e) => {
    if (!/^https:\/\/www\.youtube(-nocookie)?\.com$/.test(e.origin)) return;
    window.dispatchEvent(
      new MessageEvent("message", { data: e.data, origin: e.origin, source: e.source, ports: [...e.ports] }),
    );
  });
  emit({ target, root });
}

/**
 * Abre a janelinha com `target` (ou troca o que ela mostra, se já aberta).
 * Chamar direto no clique: o navegador exige gesto do usuário.
 */
export function openPip(target: PipTarget) {
  if (pipWin && !pipWin.closed && snapshot.root) {
    emit({ target, root: snapshot.root });
    return;
  }
  const mode = pipMode();
  if (mode === "desktop") {
    // O main.js decide tamanho/posição (lembra a última) e o jeito da janela.
    const win = window.open("about:blank", "macacall-pip", `popup,width=${DEFAULT_W},height=${DEFAULT_H}`);
    if (win) adopt(win, target);
  } else if (mode === "document") {
    window
      .documentPictureInPicture!.requestWindow({ width: DEFAULT_W, height: DEFAULT_H })
      .then((win) => adopt(win, target))
      .catch(() => {});
  }
}

export function closePip() {
  const win = pipWin;
  pipWin = null;
  emit({ target: null, root: null });
  try {
    win?.close();
  } catch {
    // já fechada
  }
}

// Recarregar/fechar a página principal fecha a janelinha (senão ficava uma
// janela vazia por cima de tudo).
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => closePip());
}
