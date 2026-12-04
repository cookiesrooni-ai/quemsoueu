import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createServiceClient } from "@/lib/supabase/service";
import { playerCookieName } from "@/lib/player-session";
import { claimAction } from "./actions";

export const dynamic = "force-dynamic";

type Preview = { participant_id: string; name: string; room_name: string; claimed: boolean } | null;

export default async function JoinPage({ params, searchParams }: {
  params: Promise<{ token: string }>; searchParams: Promise<{ erro?: string }>;
}) {
  const { token } = await params;
  const { erro } = await searchParams;
  const svc = createServiceClient();
  const { data } = await svc.rpc("player_preview", { p_token: token });
  const p = data as Preview;

  if (p?.claimed) {
    // se este aparelho já está vinculado, segue direto
    const jar = await cookies();
    if (jar.get(playerCookieName(p.participant_id))) redirect(`/play/${p.participant_id}`);
  }

  return (
    <main className="center-page">
      <div className="card narrow join">
        <div className="brand small">Quem Sou Eu<span>?</span></div>
        {!p || erro ? (
          <>
            <h1>Link inválido</h1>
            <p className="muted">Este link não existe, foi revogado ou já foi aberto em outro aparelho. Peça um novo link ao host.</p>
          </>
        ) : p.claimed ? (
          <>
            <h1>Link já utilizado</h1>
            <p className="muted">O link de <strong>{p.name}</strong> já foi aberto em outro aparelho. Se não foi você, avise o host para gerar um novo link.</p>
          </>
        ) : (
          <>
            <p className="muted">Partida</p>
            <h1>{p.room_name}</h1>
            <div className="mystery-card big">?</div>
            <p>Olá, <strong>{p.name}</strong>! Este link é só seu e ficará vinculado a este aparelho.</p>
            <form action={claimAction}>
              <input type="hidden" name="token" value={token} />
              <button className="btn primary big full">Entrar no jogo</button>
            </form>
            <p className="muted small-text">Não é {p.name}? Feche esta página e avise o host.</p>
          </>
        )}
        <Link href="/" className="muted small-text">Página inicial</Link>
      </div>
    </main>
  );
}
