import { createHash, timingSafeEqual } from "node:crypto";
import { addHit, recentHits } from "@/lib/rateLimit";

/**
 * Senha do servidor (19/12, pedido do dono): só quem sabe a senha pega token
 * do LiveKit ou usa as rotas de API. A senha fica SÓ na variável de ambiente
 * `SERVER_PASSWORD` da Vercel (o repo é público, nunca pôr no código).
 *
 * - Sem a variável, recusa tudo (503, `code: "no-password"`): sem senha
 *   configurada o servidor fica trancado, não aberto.
 * - Comparação em tempo constante (hash SHA-256 dos dois lados +
 *   `timingSafeEqual`, que exige o mesmo tamanho).
 * - Limite de tentativas ERRADAS por IP: 10 a cada 15 min (só conta erro, então
 *   quem já tem a senha certa nunca é barrado). Em memória, por instância
 *   (ver lib/rateLimit.ts).
 * - O cliente manda a senha no cabeçalho `x-macacall-password` com
 *   `encodeURIComponent` (cabeçalho HTTP não aceita acento).
 */
export const PASSWORD_HEADER = "x-macacall-password";

const FAIL_LIMIT = 10;
const FAIL_WINDOW_MS = 15 * 60 * 1000;

function digest(value: string) {
  return createHash("sha256").update(value, "utf8").digest();
}

export function clientIp(request: Request) {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

function readPassword(request: Request): string {
  const raw = request.headers.get(PASSWORD_HEADER) ?? "";
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return "";
  }
}

/**
 * Confere a senha do pedido. Devolve `null` se pode seguir, ou a resposta de
 * erro pronta (401 senha errada, 429 tentativas demais, 503 sem senha
 * configurada no servidor).
 */
export function checkServerPassword(request: Request): Response | null {
  const expected = (process.env.SERVER_PASSWORD ?? "").trim();
  if (!expected) {
    return Response.json(
      { error: "O servidor ainda não tem senha configurada. Avisa o dono.", code: "no-password" },
      { status: 503 },
    );
  }

  const failKey = `password-fail:${clientIp(request)}`;
  if (recentHits(failKey, FAIL_WINDOW_MS) >= FAIL_LIMIT) {
    return Response.json(
      { error: "Muitas tentativas erradas. Espera uns 15 minutos.", code: "password-limit" },
      { status: 429 },
    );
  }

  const given = readPassword(request);
  if (given && timingSafeEqual(digest(given), digest(expected))) return null;

  addHit(failKey, FAIL_WINDOW_MS);
  return Response.json(
    { error: given ? "Senha errada" : "Precisa da senha do servidor", code: "password" },
    { status: 401 },
  );
}
