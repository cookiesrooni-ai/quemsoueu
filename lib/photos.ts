import "server-only";
import { createServiceClient } from "@/lib/supabase/service";
import { findImages } from "@/lib/images";

type Item = { id: string; name: string };

/** Busca e grava fotos para personagens (tudo no servidor). Devolve só contagens. */
export async function resolveAndStore(items: Item[], category?: string | null) {
  if (!items.length) return { processed: 0, found: 0 };
  const found = await findImages(items.map((i) => i.name), category);
  const updates = items
    .map((i) => ({ id: i.id, url: found.get(i.name.trim()) }))
    .filter((u) => u.url !== undefined) // falha temporária: tenta de novo depois
    .map((u) => ({ id: u.id, url: u.url ?? null }));
  if (!updates.length) return { processed: 0, found: 0 };
  const { error } = await createServiceClient().rpc("srv_set_character_images", { p_items: updates });
  if (error) throw error;
  return { processed: updates.length, found: updates.filter((u) => u.url).length };
}

// Cada tela de jogador se atualiza a cada poucos segundos; sem isto, cada
// atualização de cada celular repetiria a busca (e a Wikipédia bloqueia).
const attempts = new Map<string, number>();
const RETRY_MS = 3 * 60_000;
/** Devolve só os ids que ninguém tentou buscar nos últimos minutos (e os marca). */
export function claimAttempts(ids: string[]) {
  const now = Date.now();
  if (attempts.size > 5000) for (const [k, t] of attempts) if (now - t > RETRY_MS) attempts.delete(k);
  const ok = ids.filter((id) => now - (attempts.get(id) ?? 0) > RETRY_MS);
  for (const id of ok) attempts.set(id, now);
  return ok;
}
