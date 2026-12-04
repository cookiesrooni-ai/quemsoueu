import Link from "next/link";
import { getHost } from "@/lib/auth";
import { logoutAction } from "@/app/admin/actions";

export const dynamic = "force-dynamic";

export default async function Home() {
  let isHost = false;
  let email: string | undefined;
  try {
    const h = await getHost();
    isHost = h.isHost;
    email = h.user?.email;
  } catch {
    // sem configuração do Supabase: mostra a tela mesmo assim
  }
  return (
    <main className="hero">
      <div className="hero-cards" aria-hidden>
        <div className="float-card c1">?</div>
        <div className="float-card c2">★</div>
        <div className="float-card c3">?</div>
      </div>
      <h1 className="brand">Quem Sou Eu<span>?</span></h1>
      <p className="tagline">Cada um recebe um personagem secreto na testa — só os outros sabem quem você é.</p>
      <div className="hero-actions">
        <Link className="btn primary big" href={isHost ? "/admin#nova" : "/login"}>Criar partida</Link>
        {isHost && <Link className="btn big" href="/admin/library">Biblioteca</Link>}
        {isHost && <Link className="btn big ghost" href="/admin">Minhas salas</Link>}
      </div>
      <p className="muted small-text">
        {isHost ? (
          <>Conectado como {email}. <form action={logoutAction} className="inline"><button className="linklike">Sair</button></form></>
        ) : (
          <>Convidado? Abra o link que o host enviou para você. <Link href="/login">Sou o host</Link></>
        )}
      </p>
    </main>
  );
}
