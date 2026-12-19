import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isRateLimited } from "@/lib/rateLimit";
import { checkServerPassword, clientIp } from "@/lib/serverAuth";

/**
 * Proxy mínimo pros addons do Stremio que não mandam CORS: repassa só GET de
 * manifest/catálogo/stream/legenda (JSON ou texto, até 5 MB). Não guarda nada.
 * O navegador só cai aqui quando a chamada direta falha (lib/stremio.ts).
 * Bloqueia endereços internos (SSRF) e nunca repassa vídeo.
 */
export const runtime = "nodejs";

const MAX_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 40_000;
const MAX_REDIRECTS = 3;

function isPrivateIp(ip: string): boolean {
  if (ip.includes(":")) {
    const l = ip.toLowerCase();
    if (l === "::1" || l === "::") return true;
    if (l.startsWith("fc") || l.startsWith("fd") || l.startsWith("fe80")) return true;
    const v4 = l.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    return v4 ? isPrivateIp(v4[1]) : false;
  }
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    a >= 224
  );
}

async function assertPublic(url: URL) {
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("protocolo");
  if (url.username || url.password) throw new Error("credenciais");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error("host interno");
  }
  const ips = isIP(host) ? [host] : (await lookup(host, { all: true })).map((r) => r.address);
  if (ips.length === 0 || ips.some(isPrivateIp)) throw new Error("host interno");
}

async function readCapped(res: Response) {
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_BYTES) {
      await reader.cancel();
      throw new Error("grande demais");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

export async function GET(request: Request) {
  const denied = checkServerPassword(request);
  if (denied) return denied;

  const ip = clientIp(request);
  if (isRateLimited(`stremio-proxy:${ip}`, 120, 60 * 1000)) {
    return Response.json({ error: "Muitas requisições" }, { status: 429 });
  }

  const raw = new URL(request.url).searchParams.get("url");
  let target: URL;
  try {
    target = new URL(raw ?? "");
  } catch {
    return Response.json({ error: "URL inválida" }, { status: 400 });
  }

  try {
    let res: Response | null = null;
    for (let i = 0; i <= MAX_REDIRECTS; i++) {
      await assertPublic(target);
      res = await fetch(target, {
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { accept: "application/json, text/plain, */*", "user-agent": "MacaCall" },
      });
      const loc = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && loc) {
        target = new URL(loc, target);
        continue;
      }
      break;
    }
    if (!res || (res.status >= 300 && res.status < 400)) {
      return Response.json({ error: "Redirecionamentos demais" }, { status: 502 });
    }

    const type = res.headers.get("content-type") ?? "application/octet-stream";
    if (!/json|text|xml|subrip|vtt/i.test(type) && !/\.(srt|vtt|json)(\?|$)/i.test(target.pathname)) {
      return Response.json({ error: "Só JSON e texto passam por aqui" }, { status: 415 });
    }
    const body = await readCapped(res);
    return new Response(body as BodyInit, {
      status: res.status,
      headers: { "content-type": type, "cache-control": "private, max-age=60" },
    });
  } catch {
    return Response.json({ error: "Não deu pra acessar o addon" }, { status: 502 });
  }
}
