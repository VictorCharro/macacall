import { AccessToken } from "livekit-server-sdk";
import { NextResponse } from "next/server";
import { cleanDisplayName, isKnownRoom } from "@/lib/rooms";
import { isRateLimited } from "@/lib/rateLimit";
import { checkServerPassword, clientIp } from "@/lib/serverAuth";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Token do LiveKit sem conta, mas com a senha do servidor (lib/serverAuth.ts):
 * só quem sabe a senha entra -- no lobby ou num dos canais de voz fixos. O
 * `identity` é o id aleatório do navegador (lib/identity.ts), o `name` é o que
 * a pessoa digitou.
 */
export async function POST(request: Request) {
  const denied = checkServerPassword(request);
  if (denied) return denied;

  const ip = clientIp(request);
  if (isRateLimited(`token:${ip}`, 30, 60 * 1000)) {
    return NextResponse.json({ error: "Muitas tentativas, espera um pouco" }, { status: 429 });
  }

  const body = (await request.json().catch(() => ({}))) as {
    roomId?: unknown;
    name?: unknown;
    identity?: unknown;
  };
  const room = typeof body.roomId === "string" ? body.roomId : "";
  const name = typeof body.name === "string" ? cleanDisplayName(body.name) : "";
  const identity = typeof body.identity === "string" ? body.identity : "";

  if (!isKnownRoom(room)) {
    return NextResponse.json({ error: "Canal não existe" }, { status: 404 });
  }
  if (name.length < 1) {
    return NextResponse.json({ error: "Digita um nome pra entrar" }, { status: 400 });
  }
  if (!UUID_RE.test(identity)) {
    return NextResponse.json({ error: "Identidade inválida, recarrega a página" }, { status: 400 });
  }

  const apiKey = process.env.LIVEKIT_API_KEY;
  const apiSecret = process.env.LIVEKIT_API_SECRET;
  const livekitUrl = process.env.LIVEKIT_URL;

  if (!apiKey || !apiSecret || !livekitUrl) {
    return NextResponse.json({ error: "LiveKit ainda não foi configurado" }, { status: 500 });
  }

  const token = new AccessToken(apiKey, apiSecret, { identity, name, ttl: "12h" });
  token.addGrant({
    room,
    roomJoin: true,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
    canUpdateOwnMetadata: true,
  });

  return NextResponse.json({ token: await token.toJwt(), url: livekitUrl });
}
