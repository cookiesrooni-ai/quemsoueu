import Link from "next/link";
import LoginForm from "./LoginForm";
import { getHost } from "@/lib/auth";
import { logoutAction } from "@/app/admin/actions";

export const dynamic = "force-dynamic";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ erro?: string }> }) {
  const { erro } = await searchParams;
  const { user, isHost } = await getHost();
  return (
    <main className="center-page">
      <div className="card narrow">
        <Link href="/" className="brand small">Quem Sou Eu<span>?</span></Link>
        <h1>Área do host</h1>
        {user && !isHost ? (
          <>
            <p className="error">A conta {user.email} não está cadastrada como host.</p>
            <form action={logoutAction}><button className="btn">Sair</button></form>
          </>
        ) : (
          <>
            {erro === "nao-host" && <p className="error">Conta sem permissão de host.</p>}
            <LoginForm />
          </>
        )}
        <p className="muted small-text">Convidados não precisam de conta: basta abrir o link individual.</p>
      </div>
    </main>
  );
}
