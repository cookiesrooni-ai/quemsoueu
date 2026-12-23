import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { playerCookieName, UUID_RE } from "@/lib/player-session";
import { loadPlayerData } from "@/lib/player-data";

export const dynamic = "force-dynamic";

// Atualização leve da tela do jogador (modo Online): só os dados, mesma
// leitura e mesmas regras da página (player_view; nunca a própria identidade).
export async function GET(_req: Request, { params }: { params: Promise<{ pid: string }> }) {
  const { pid } = await params;
  const secret = UUID_RE.test(pid) ? (await cookies()).get(playerCookieName(pid))?.value : undefined;
  const data = secret ? await loadPlayerData(pid, secret, false) : null;
  if (!data) return NextResponse.json({ error: "Sessão inválida" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
}
