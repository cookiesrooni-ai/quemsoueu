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
