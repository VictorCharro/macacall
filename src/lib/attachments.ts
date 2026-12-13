import { useEffect, useState } from "react";

/**
 * Arquivos e prints do chat. Sem banco: o arquivo vai direto de quem manda
 * pra quem está online (byte stream do LiveKit, no lobby -- não na conexão da
 * call, então não disputa com voz/tela) e cada navegador guarda o que
 * recebeu no IndexedDB, pra continuar vendo depois de recarregar. Quem
 * estava offline na hora vê a mensagem mas não o arquivo.
 */
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024; // 10 MB

export type ChatFile = { id: string; name: string; size: number; mime: string };

const DB_NAME = "macacall";
const STORE = "files";
const urls = new Map<string, string>();
const pending = new Set<string>();
const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((l) => l());
}

let dbPromise: Promise<IDBDatabase | null> | null = null;
function db(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    });
  }
  return dbPromise;
}

async function idbPut(id: string, blob: Blob) {
  const d = await db();
  if (!d) return;
  await new Promise<void>((resolve) => {
    const tx = d.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(blob, id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

async function idbGet(id: string): Promise<Blob | null> {
  const d = await db();
  if (!d) return null;
  return new Promise((resolve) => {
    const req = d.transaction(STORE, "readonly").objectStore(STORE).get(id);
    req.onsuccess = () => resolve(req.result instanceof Blob ? req.result : null);
    req.onerror = () => resolve(null);
  });
}

/** Arquivo chegou (ou foi enviado por você): guarda e avisa a tela. */
export function storeAttachment(id: string, blob: Blob) {
  if (!urls.has(id)) urls.set(id, URL.createObjectURL(blob));
  pending.delete(id);
  notify();
  void idbPut(id, blob);
}

export function markAttachmentPending(id: string) {
  pending.add(id);
  notify();
}

export function markAttachmentFailed(id: string) {
  pending.delete(id);
  notify();
}

const looked = new Set<string>();

/** URL do arquivo (blob:), "pending" enquanto chega, ou null se não tem. */
export function useAttachment(id: string): string | "pending" | null {
  const [, setVersion] = useState(0);
  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    listeners.add(bump);
    if (!urls.has(id) && !looked.has(id)) {
      looked.add(id);
      void idbGet(id).then((blob) => {
        if (blob && !urls.has(id)) {
          urls.set(id, URL.createObjectURL(blob));
          notify();
        }
      });
    }
    return () => {
      listeners.delete(bump);
    };
  }, [id]);
  return urls.get(id) ?? (pending.has(id) ? "pending" : null);
}

export function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} MB`;
}
