import { NextResponse } from "next/server";
import { z } from "zod";
import { getHost } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/service";
import { AI_BATCH, dedupeAgainst, generateNames } from "@/lib/ai";
import { friendlyError } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const Body = z.discriminatedUnion("action", [
  // gera um lote. review => devolve os nomes; surprise => salva ocultos e devolve só contagens
  z.object({
    action: z.literal("generate"),
    mode: z.enum(["review", "surprise"]),
    categoryId: z.string().uuid(),
    count: z.number().int().min(1).max(AI_BATCH),
    pending: z.array(z.string().max(120)).max(1000).optional(), // nomes ainda em revisão (modo review)
  }),
  // salva a lista revisada/aprovada pelo host
  z.object({
    action: z.literal("save"),
    categoryId: z.string().uuid(),
    names: z.array(z.string().max(120)).min(1).max(1000),
  }),
]);

type Ctx = { id: string; name: string; ai_hint: string | null; existing: string[] };

export async function POST(req: Request) {
  const { isHost } = await getHost();
  if (!isHost) return NextResponse.json({ error: "Acesso restrito ao host" }, { status: 403 });

  let body: z.infer<typeof Body>;
  try {
    body = Body.parse(await req.json());
  } catch {
    return NextResponse.json({ error: "Requisição inválida" }, { status: 400 });
  }

  const svc = createServiceClient();
  try {
    const { data: ctx, error } = await svc.rpc("srv_category_context", { p_category: body.categoryId });
    if (error) throw error;
    if (!ctx) return NextResponse.json({ error: "Categoria não encontrada" }, { status: 404 });
    const c = ctx as Ctx;

    if (body.action === "save") {
      const { data, error: e2 } = await svc.rpc("srv_import_ai", {
        p_category: c.id, p_names: body.names, p_hidden: false,
      });
      if (e2) throw e2;
      return NextResponse.json(data);
    }

    const exclude = [...c.existing, ...(body.pending ?? [])];
    // pede uma margem extra (a IA às vezes repete nomes) e corta no número pedido
    const ask = Math.min(AI_BATCH, Math.ceil(body.count * 1.15) + 3);
    const generated = await generateNames({ category: c.name, hint: c.ai_hint, count: ask, exclude });
    const deduped = dedupeAgainst(generated, exclude);
    const names = deduped.names.slice(0, body.count);
    const removed = deduped.removed;

    if (body.mode === "review") {
      return NextResponse.json({ names, removed_duplicates: removed });
    }

    // SURPRESA: salva como oculto e NÃO devolve os nomes ao navegador
    const { data, error: e3 } = await svc.rpc("srv_import_ai", {
      p_category: c.id, p_names: names, p_hidden: true,
    });
    if (e3) throw e3;
    const r = data as { inserted: number; duplicates: number };
    return NextResponse.json({ inserted: r.inserted, duplicates: r.duplicates + removed });
  } catch (e) {
    return NextResponse.json({ error: friendlyError(e) }, { status: 500 });
  }
}
