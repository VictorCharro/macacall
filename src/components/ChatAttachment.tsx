"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Copy, Download, FileText, Loader2, Maximize2, X } from "lucide-react";
import { formatSize, useAttachment, type ChatFile } from "@/lib/attachments";

/** Arquivo ou print dentro de uma mensagem do chat. */
export function ChatAttachment({ file }: { file: ChatFile }) {
  const url = useAttachment(file.id);
  const [zoom, setZoom] = useState(false);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const isImage = file.mime.startsWith("image/");

  if (url === "pending") {
    return (
      <div className="mt-1 flex w-fit items-center gap-2 rounded-lg bg-card-2 px-3 py-2 text-sm text-muted">
        <Loader2 className="h-4 w-4 animate-spin" />
        Recebendo {isImage ? "imagem" : file.name}...
      </div>
    );
  }

  if (!url) {
    return (
      <div className="mt-1 flex w-fit items-center gap-2 rounded-lg bg-card-2 px-3 py-2 text-sm text-muted">
        <FileText className="h-4 w-4" />
        {file.name} · não disponível (você não estava online quando foi enviado)
      </div>
    );
  }

  if (isImage) {
    return (
      <>
        <button
          type="button"
          onClick={() => setZoom(true)}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setMenuAt({ x: e.clientX, y: e.clientY });
          }}
          className="mt-1 block overflow-hidden rounded-lg"
          title="Abrir imagem"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={url} alt={file.name} className="max-h-80 max-w-full object-contain sm:max-w-md" />
        </button>
        {zoom &&
          createPortal(
            <div
              className="fixed inset-0 z-[70] flex animate-overlay-in items-center justify-center bg-black/85 p-6"
              onClick={() => setZoom(false)}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={url}
                alt={file.name}
                onClick={(e) => e.stopPropagation()}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setMenuAt({ x: e.clientX, y: e.clientY });
                }}
                className="max-h-full max-w-full rounded-lg object-contain"
              />
              <div className="absolute right-4 top-4 flex gap-2">
                <a
                  href={url}
                  download={file.name}
                  onClick={(e) => e.stopPropagation()}
                  className="rounded-full bg-black/60 p-2 text-white hover:bg-black/80"
                  title="Baixar"
                >
                  <Download className="h-5 w-5" />
                </a>
                <button
                  type="button"
                  className="rounded-full bg-black/60 p-2 text-white hover:bg-black/80"
                  aria-label="Fechar"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>,
            document.body,
          )}
        {menuAt && (
          <ImageMenu
            at={menuAt}
            url={url}
            name={file.name}
            onOpen={zoom ? undefined : () => setZoom(true)}
            onClose={() => setMenuAt(null)}
          />
        )}
      </>
    );
  }

  return (
    <a
      href={url}
      download={file.name}
      className="mt-1 flex w-fit max-w-full items-center gap-3 rounded-lg border border-border bg-card-2 px-3 py-2 transition hover:border-secondary/60"
    >
      <FileText className="h-8 w-8 shrink-0 text-primary" />
      <span className="min-w-0">
        <span className="block truncate text-sm font-semibold text-accent">{file.name}</span>
        <span className="text-xs text-muted">{formatSize(file.size)}</span>
      </span>
      <Download className="h-4 w-4 shrink-0 text-muted" />
    </a>
  );
}

/** Converte qualquer imagem pra PNG (o único tipo que a área de
 *  transferência aceita em todo lugar). */
async function toPng(blob: Blob): Promise<Blob> {
  if (blob.type === "image/png") return blob;
  const bmp = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  canvas.getContext("2d")?.drawImage(bmp, 0, 0);
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("png"))), "image/png"),
  );
}

function blobToDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/** Copia a imagem: no app desktop pelo clipboard do Windows; no navegador
 *  pela API de clipboard. */
async function copyImage(url: string) {
  const png = await toPng(await (await fetch(url)).blob());
  const desk = (
    window as unknown as {
      macacallDesktop?: { clipboard?: { writeImage: (d: string) => Promise<boolean> } };
    }
  ).macacallDesktop?.clipboard;
  if (desk) {
    if (await desk.writeImage(await blobToDataUrl(png))) return;
  }
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}

function saveImage(url: string, name: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = name || "imagem.png";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** Botão direito numa imagem do chat: copiar, salvar, abrir. */
function ImageMenu({
  at,
  url,
  name,
  onOpen,
  onClose,
}: {
  at: { x: number; y: number };
  url: string;
  name: string;
  onOpen?: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [copyState, setCopyState] = useState<"idle" | "ok" | "fail">("idle");

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const m = 8;
    const left = Math.max(m, Math.min(at.x, window.innerWidth - el.offsetWidth - m));
    const top =
      at.y + el.offsetHeight <= window.innerHeight - m ? at.y : Math.max(m, at.y - el.offsetHeight);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.style.visibility = "visible";
  }, [at]);

  useEffect(() => {
    function onDown(e: MouseEvent) {
      if (!ref.current?.contains(e.target as Node)) onClose();
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("wheel", onClose, { passive: true });
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("wheel", onClose);
    };
  }, [onClose]);

  const item =
    "flex w-full items-center gap-2.5 rounded px-2.5 py-1.5 text-left text-sm text-foreground transition hover:bg-primary hover:text-white";
  return createPortal(
    <div
      ref={ref}
      style={{ left: 0, top: 0, visibility: "hidden" }}
      className="fixed z-[80] w-48 rounded-lg border border-border bg-card-3 p-1.5 shadow-xl"
      onContextMenu={(e) => e.preventDefault()}
    >
      <button
        type="button"
        className={item}
        onClick={() => {
          copyImage(url)
            .then(() => {
              setCopyState("ok");
              setTimeout(onClose, 700);
            })
            .catch(() => setCopyState("fail"));
        }}
      >
        <Copy className="h-4 w-4" />
        {copyState === "ok" ? "Copiada!" : copyState === "fail" ? "Não deu pra copiar" : "Copiar imagem"}
      </button>
      <button
        type="button"
        className={item}
        onClick={() => {
          saveImage(url, name);
          onClose();
        }}
      >
        <Download className="h-4 w-4" /> Salvar imagem
      </button>
      {onOpen && (
        <button
          type="button"
          className={item}
          onClick={() => {
            onOpen();
            onClose();
          }}
        >
          <Maximize2 className="h-4 w-4" /> Abrir em tela cheia
        </button>
      )}
    </div>,
    document.body,
  );
}
