import { cookies } from "next/headers";
import Link from "next/link";
import { createServiceClient } from "@/lib/supabase/service";
import { playerCookieName, UUID_RE } from "@/lib/player-session";
import { claimAttempts, resolveAndStore } from "@/lib/photos";
import PlayView, { type PlayerData } from "./PlayView";

export const dynamic = "force-dynamic";
export const revalidate = 0;

type RawOther = PlayerData["others"][number] & {
  character_id?: string | null; character_category?: string | null; needs_image?: boolean | null;
};

async function loadView(pid: string, secret: string) {
  const { data } = await createServiceClient().rpc("player_view", { p_participant: pid, p_secret: secret });
  return (data as (Omit<PlayerData, "others"> & { others: RawOther[] }) | null) ?? null;
}

export default async function PlayPage({ params }: { params: Promise<{ pid: string }> }) {
  const { pid } = await params;
  const secret = UUID_RE.test(pid) ? (await cookies()).get(playerCookieName(pid))?.value : undefined;

  // ÚNICA leitura de identidades do sistema: player_view() devolve os outros
  // participantes e NUNCA a atribuição (nem a foto) do próprio participante.
  let raw = secret ? await loadView(pid, secret) : null;

  // Fotos ainda não buscadas: resolve no servidor (Wikipedia) e grava no banco.
  // Só envolve personagens dos OUTROS, que este jogador já pode ver.
  if (raw && secret) {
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

  if (!raw) {
    return (
      <main className="center-page">
        <div className="card narrow">
          <div className="brand small">Quem Sou Eu<span>?</span></div>
          <h1>Acesso não encontrado</h1>
          <p className="muted">Abra o link individual que o host enviou para você. Se o link foi regenerado ou revogado, peça um novo.</p>
          <Link href="/" className="btn">Página inicial</Link>
        </div>
      </main>
    );
  }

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
  return <PlayView data={data} />;
}
