import { NextResponse } from "next/server";
import { z } from "zod";
import { getHost } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/service";
import { resolveAndStore } from "@/lib/photos";
import { friendlyError } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const Body = z.object({ categoryId: z.string().uuid() });

// Busca fotos de um lote de personagens da categoria. Inclui os do modo
// surpresa, mas devolve ao navegador SOMENTE contagens — nunca nomes ou fotos.
export async function POST(req: Request) {
  const { isHost } = await getHost();
  if (!isHost) return NextResponse.json({ error: "Acesso restrito ao host" }, { status: 403 });
  let body: z.infer<typeof Body>;
  try {
    body = Body.parse(await req.json());
  } catch {
    return NextResponse.json({ error: "Requisição inválida" }, { status: 400 });
  }
  try {
    const svc = createServiceClient();
    const { data, error } = await svc.rpc("srv_characters_needing_image", { p_category: body.categoryId, p_limit: 30 });
    if (error) throw error;
    const d = data as { category: string | null; items: { id: string; name: string }[]; remaining: number };
    const r = await resolveAndStore(d.items, d.category);
    return NextResponse.json({ processed: r.processed, found: r.found, remaining: Math.max(0, d.remaining - r.processed) });
  } catch (e) {
    return NextResponse.json({ error: friendlyError(e) }, { status: 500 });
  }
}
