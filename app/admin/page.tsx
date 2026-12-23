import Link from "next/link";
import { requireHostPage } from "@/lib/auth";
import { createRoomAction } from "./actions";
import CategoryModePicker from "./CategoryModePicker";
import PlayModePicker from "./PlayModePicker";
import { STATUS_LABEL } from "@/lib/labels";

export const dynamic = "force-dynamic";

type Room = { id: string; name: string; status: string; participants: number; max_participants: number; created_at: string };
type Cat = { id: string; name: string; active: boolean; active_count: number };


export default async function AdminHome({ searchParams }: { searchParams: Promise<{ erro?: string }> }) {
  const { erro } = await searchParams;
  const { supabase } = await requireHostPage();
  const [{ data: rooms }, { data: cats }] = await Promise.all([
    supabase.rpc("admin_list_rooms"),
    supabase.rpc("admin_list_categories"),
  ]);
  return (
    <div className="grid-2">
      <section className="card" id="nova">
        <h2>Nova partida</h2>
        {erro && <p className="error">{erro}</p>}
        <form action={createRoomAction} className="stack">
          <label className="field">
            <span>Nome da partida</span>
            <input name="name" placeholder="Ex.: Sexta em família" maxLength={80} required />
          </label>
          <PlayModePicker />
          <label className="field">
            <span>Máximo de participantes</span>
            <input name="max" type="number" min={2} max={100} defaultValue={12} required />
          </label>
          <CategoryModePicker categories={(cats as Cat[]) ?? []} />
          <button className="btn primary">Criar sala</button>
        </form>
      </section>
      <section className="card">
        <h2>Minhas salas</h2>
        {!(rooms as Room[])?.length && <p className="muted">Nenhuma sala ainda.</p>}
        <ul className="list">
          {((rooms as Room[]) ?? []).map((r) => (
            <li key={r.id}>
              <Link href={`/admin/rooms/${r.id}`} className="list-link">
                <strong>{r.name}</strong>
                <span className={`pill ${r.status}`}>{STATUS_LABEL[r.status]}</span>
                <span className="muted">{r.participants}/{r.max_participants} jogadores</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
