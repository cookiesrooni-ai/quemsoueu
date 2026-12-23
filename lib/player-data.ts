import { createServiceClient } from "@/lib/supabase/service";
import { claimAttempts, resolveAndStore } from "@/lib/photos";
import type { PlayerData } from "@/app/play/[pid]/PlayView";

type RawOther = PlayerData["others"][number] & {
  character_id?: string | null; character_category?: string | null; needs_image?: boolean | null;
};

export async function loadView(pid: string, secret: string) {
  const { data } = await createServiceClient().rpc("player_view", { p_participant: pid, p_secret: secret });
  return (data as (Omit<PlayerData, "others"> & { others: RawOther[] }) | null) ?? null;
}


// Leitura completa para o jogador: fotos pendentes dos OUTROS são buscadas
// (com limite de tempo) quando photos = true.
export async function loadPlayerData(pid: string, secret: string, photos: boolean): Promise<PlayerData | null> {
  let raw = await loadView(pid, secret);
  if (raw && photos) {
    const want = raw.others.filter((o) => o.needs_image && o.character_id && o.character);
    const allowed = new Set(claimAttempts(want.map((o) => o.character_id!)));
    const pending = want.filter((o) => allowed.has(o.character_id!));
    if (pending.length) {
      const byCat = new Map<string, { id: string; name: string }[]>();
      for (const o of pending) {
        const k = o.character_category ?? "";
        byCat.set(k, [...(byCat.get(k) ?? []), { id: o.character_id!, name: o.character! }]);
      }
      try {
        const work = Promise.all([...byCat].map(([cat, items]) => resolveAndStore(items, cat || null)));
        const timeout = new Promise((r) => setTimeout(r, 6000));
        await Promise.race([work, timeout]);
        raw = (await loadView(pid, secret)) ?? raw;
      } catch { /* sem foto: o avatar mostra as iniciais */ }
    }
  }
  if (!raw) return null;
  // Envia ao navegador apenas o necessário.
  const data: PlayerData = {
    me: raw.me,
    room: raw.room,
    others: raw.others.map((o) => ({
      id: o.id, name: o.name, position: o.position, character: o.character ?? null,
      image_url: o.image_url ? o.image_url : null, won_place: o.won_place ?? null,
    })),
    scores: raw.scores ?? [],
    games: raw.games ?? 0,
    last_win: raw.last_win ?? null,
    online: raw.online ?? null,
  };
  return data;
}
