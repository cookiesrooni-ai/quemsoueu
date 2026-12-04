import Link from "next/link";
import { requireHostPage } from "@/lib/auth";
import { logoutAction } from "./actions";

export const dynamic = "force-dynamic";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const { user } = await requireHostPage();
  return (
    <div className="admin">
      <header className="topbar">
        <Link href="/" className="brand small">Quem Sou Eu<span>?</span></Link>
        <nav>
          <Link href="/admin">Salas</Link>
          <Link href="/admin/library">Biblioteca</Link>
          <form action={logoutAction}><button className="linklike" title={user.email ?? ""}>Sair</button></form>
        </nav>
      </header>
      <div className="admin-body">{children}</div>
    </div>
  );
}
