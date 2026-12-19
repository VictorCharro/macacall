import { NextResponse } from "next/server";
import { checkServerPassword } from "@/lib/serverAuth";

export const dynamic = "force-dynamic";

/** Tela de senha: confere a senha do servidor e não devolve mais nada. */
export async function POST(request: Request) {
  const denied = checkServerPassword(request);
  if (denied) return denied;
  return NextResponse.json({ ok: true });
}
