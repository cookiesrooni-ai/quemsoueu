import { cookies } from "next/headers";
import Link from "next/link";
import { playerCookieName, UUID_RE } from "@/lib/player-session";
import { loadPlayerData } from "@/lib/player-data";
import PlayView from "./PlayView";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function PlayPage({ params }: { params: Promise<{ pid: string }> }) {
  const { pid } = await params;
  const secret = UUID_RE.test(pid) ? (await cookies()).get(playerCookieName(pid))?.value : undefined;

  // ÚNICA leitura de identidades do sistema: player_view() devolve os outros
  // participantes e NUNCA a atribuição (nem a foto) do próprio participante.
  const data = secret ? await loadPlayerData(pid, secret, true) : null;

  if (!data) {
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

  return <PlayView data={data} />;
}
