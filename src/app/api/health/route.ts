import { RoomServiceClient } from "livekit-server-sdk";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** Diagnóstico: o servidor consegue falar com o LiveKit? (não expõe segredos) */
export async function GET() {
  const apiKey = process.env.LIVEKIT_API_KEY;
  const apiSecret = process.env.LIVEKIT_API_SECRET;
  const livekitUrl = process.env.LIVEKIT_URL;
  if (!apiKey || !apiSecret || !livekitUrl) {
    return NextResponse.json({ livekit: "não configurado" }, { status: 500 });
  }
  const started = Date.now();
  try {
    const service = new RoomServiceClient(livekitUrl.replace(/^ws/, "http"), apiKey, apiSecret);
    const rooms = await service.listRooms();
    return NextResponse.json({
      livekit: "ok",
      host: new URL(livekitUrl).host,
      rooms: rooms.length,
      ms: Date.now() - started,
    });
  } catch (e) {
    return NextResponse.json(
      {
        livekit: "erro",
        host: new URL(livekitUrl).host,
        message: e instanceof Error ? e.message : String(e),
        ms: Date.now() - started,
      },
      { status: 502 },
    );
  }
}
