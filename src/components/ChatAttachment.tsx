"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { Download, FileText, Loader2, X } from "lucide-react";
import { formatSize, useAttachment, type ChatFile } from "@/lib/attachments";

/** Arquivo ou print dentro de uma mensagem do chat. */
export function ChatAttachment({ file }: { file: ChatFile }) {
  const url = useAttachment(file.id);
  const [zoom, setZoom] = useState(false);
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
              <img src={url} alt={file.name} className="max-h-full max-w-full rounded-lg object-contain" />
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
