"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { adminRpc } from "@/app/admin/actions";
import PlayModePicker from "@/app/admin/PlayModePicker";
import CategoryModePicker from "@/app/admin/CategoryModePicker";
import { MODE_LABEL, STATUS_LABEL } from "@/lib/labels";

type Participant = {
  id: string; name: string; position: number; link_token: string | null; claimed: boolean; revoked: boolean;
  last_seen_at: string | null; has_character: boolean; score: number; won_place: number | null;
};
export type RoomData = {
  room: { id: string; name: string; status: "lobby" | "playing" | "finished"; category_mode: string;
          max_participants: number; round: number; drawn_category: string | null;
          turn_participant_id: string | null; play_mode?: "offline" | "online"; turn_seconds?: number };
  category_ids: string[];
  pool: { pool: number; mode: string };
  participants: Participant[];
  excluded: { id: string; name: string; category_name: string }[];
};
type Cat = { id: string; name: string; active: boolean; active_count: number };

function linkFor(token: string) {
  return `${window.location.origin}/j/${token}`;
}
function online(p: Participant) {
  return p.last_seen_at && Date.now() - new Date(p.last_seen_at).getTime() < 90_000;
}

export default function RoomClient({ initial, categories }: { initial: RoomData; categories: Cat[] }) {
  const router = useRouter();
  const [data, setData] = useState(initial);
  const [msg, setMsg] = useState<{ type: "error" | "ok"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [newName, setNewName] = useState("");
  const [copied, setCopied] = useState<string | null>(null);
  const [edit, setEdit] = useState({ name: initial.room.name, max: initial.room.max_participants,
    mode: initial.room.category_mode, cats: initial.category_ids,
    play: (initial.room.play_mode ?? "offline") as "offline" | "online", secs: initial.room.turn_seconds ?? 90 });
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<{ id: string; name: string; category_name: string }[]>([]);
  const roomId = initial.room.id;
  const r = data.room;
  const lobby = r.status === "lobby";
  const playing = r.status === "playing";
  const [selected, setSelected] = useState<string[]>([]);
  const ids = data.participants.map((p) => p.id);
  const sel = selected.filter((id) => ids.includes(id));
  const MEDAL = ["🥇", "🥈", "🥉"];
  const medal = (n: number) => MEDAL[n - 1] ?? "✔";
  const scored = data.participants.some((p) => p.score > 0);
  async function newGame() {
    if (!confirm("Começar uma nova partida? Todos recebem personagens novos e o placar continua somando.")) return;
    if (!(await run("admin_restart_room", { p_room: roomId }))) return;
    await run("admin_start_draw", { p_room: roomId }, "Nova partida sorteada! O placar continua somando.");
  }
  const turnName = data.participants.find((p) => p.id === r.turn_participant_id)?.name;

  async function move(i: number, d: -1 | 1) {
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    const next = [...ids];
    [next[i], next[j]] = [next[j], next[i]];
    setData((cur) => ({ ...cur, participants: next.map((id) => cur.participants.find((p) => p.id === id)!) }));
    await run("admin_reorder_participants", { p_room: roomId, p_ids: next });
  }

  async function redraw(list: string[]) {
    const names = data.participants.filter((p) => list.includes(p.id)).map((p) => p.name).join(", ");
    if (!confirm(`Sortear um novo personagem para: ${names}? Os demais continuam com o personagem atual.`)) return;
    if (await run("admin_redraw", { p_room: roomId, p_participants: list }, `Novo personagem sorteado para: ${names}.`)) setSelected([]);
  }

  const reload = useCallback(async () => {
    const res = await adminRpc<RoomData>("admin_get_room", { p_room: roomId });
    if (res.ok) setData(res.data);
  }, [roomId]);

  useEffect(() => {
    const t = setInterval(reload, 10_000);
    return () => clearInterval(t);
  }, [reload]);

  async function run(fn: string, args: Record<string, unknown>, okText?: string) {
    setBusy(true);
    setMsg(null);
    const res = await adminRpc(fn, args);
    setBusy(false);
    if (!res.ok) { setMsg({ type: "error", text: res.error }); return null; }
    if (okText) setMsg({ type: "ok", text: okText });
    await reload();
    return res.data;
  }

  async function copy(p: Participant) {
    if (!p.link_token) return;
    const url = linkFor(p.link_token);
    try {
      if (navigator.share && /Mobi/i.test(navigator.userAgent)) {
        await navigator.share({ title: "Quem Sou Eu?", text: `${p.name}, este é o seu link (não compartilhe):`, url });
      } else {
        await navigator.clipboard.writeText(url);
      }
      setCopied(p.id);
      setTimeout(() => setCopied(null), 2000);
    } catch { /* cancelado */ }
  }

  async function doSearch(q: string) {
    setSearch(q);
    if (q.trim().length < 2) { setResults([]); return; }
    const res = await adminRpc<{ items: { id: string; name: string; category_name: string }[] }>(
      "admin_list_characters", { p_category: null, p_search: q, p_limit: 20, p_offset: 0, p_only_active: true });
    if (res.ok) setResults(res.data.items);
  }

  const full = data.participants.length >= r.max_participants;
  const enough = data.pool.pool >= Math.max(2, data.participants.length);

  return (
    <div className="room">
      <div className="room-head">
        <div>
          <h1>{r.name}</h1>
          <p className="muted">
            <span className={`pill ${r.status}`}>{STATUS_LABEL[r.status]}</span>{" "}
            <strong>{r.play_mode === "online" ? `🌐 Online · ${r.turn_seconds === 0 ? "sem limite de tempo" : `${r.turn_seconds ?? 90}s por vez`}` : "🏠 Offline"}</strong> ·{" "}
            {MODE_LABEL[r.category_mode]}
            {r.drawn_category && <> · categoria sorteada: <strong>{r.drawn_category}</strong></>}
            {r.round > 0 && <> · rodada {r.round}</>}
          </p>
        </div>
        <div className="row wrap">
          {lobby && (
            <button className="btn primary big" disabled={busy || data.participants.length < 2 || !enough}
              onClick={() => confirm("Iniciar o sorteio? A vez começa pelo 1º da lista.") &&
                run("admin_start_draw", { p_room: roomId }, "Sorteio realizado! Cada participante já pode ver os outros.")}>
              🎲 Iniciar sorteio
            </button>
          )}
          {playing && (
            <button className="btn" disabled={busy} onClick={() => confirm("Encerrar a partida?") && run("admin_end_room", { p_room: roomId }, "Partida encerrada.")}>
              Encerrar partida
            </button>
          )}
          {!lobby && (
            <button className="btn primary" disabled={busy || data.participants.length < 2} onClick={newGame}>↺ Nova partida</button>
          )}
          {!lobby && (
            <button className="btn" disabled={busy}
              onClick={() => confirm("Reiniciar? O sorteio atual será apagado e a sala volta para o lobby (links continuam válidos).") &&
                run("admin_restart_room", { p_room: roomId }, "Partida reiniciada. Faça um novo sorteio quando quiser.")}>
              ↺ Reiniciar
            </button>
          )}
        </div>
      </div>

      {msg && <p className={msg.type === "error" ? "error" : "success"}>{msg.text}</p>}

      {playing && (
        <div className="card turn-panel">
          <div className="row between wrap">
            <div>
              <p className="muted small-text">Vez de</p>
              <h2 style={{ margin: 0 }}>{turnName ?? "—"}</h2>
            </div>
            <div className="row wrap">
              <button className="btn primary" disabled={busy} onClick={() => run("admin_next_turn", { p_room: roomId })}>Passar a vez ➜</button>
              <button className="btn" disabled={busy || !sel.length} onClick={() => redraw(sel)}>
                🎲 Sortear novamente {sel.length ? `(${sel.length})` : "selecionados"}
              </button>
            </div>
          </div>
          <p className="muted small-text">Marque os participantes na lista para sortear um novo personagem só para eles. Os outros mantêm o personagem atual.</p>
        </div>
      )}

      <div className="notice">
        🔒 Esta tela <strong>nunca</strong> mostra os personagens sorteados. Se você também vai jogar, adicione-se como
        participante e abra o <em>seu</em> link no seu celular. Cada link só funciona no primeiro aparelho que o abrir.
      </div>

      <div className="grid-2">
        <section className="card">
          <div className="row between">
            <h2>Participantes <small className="muted">{data.participants.length}/{r.max_participants}</small></h2>
            <button className="btn small ghost" onClick={reload}>Atualizar</button>
          </div>
          {r.status !== "finished" && (
            <form className="row" onSubmit={async (e) => {
              e.preventDefault();
              if (await run("admin_add_participant", { p_room: roomId, p_name: newName })) setNewName("");
            }}>
              <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Nome do participante"
                maxLength={40} required disabled={full} />
              <button className="btn primary" disabled={busy || full}>Adicionar</button>
            </form>
          )}
          {playing && <p className="muted small-text">Quem entrar agora fica sem personagem até você usar “Sortear novamente” para essa pessoa.</p>}
          {full && r.status !== "finished" && <p className="muted small-text">Sala cheia. Aumente o máximo nas configurações.</p>}
          <ul className="people">
            {data.participants.map((p, i) => (
              <li key={p.id}>
                <div className="person">
                  {playing && (
                    <input type="checkbox" aria-label={`Selecionar ${p.name}`} checked={sel.includes(p.id)}
                      onChange={(e) => setSelected((s) => e.target.checked ? [...s, p.id] : s.filter((x) => x !== p.id))} />
                  )}
                  <span className="muted small-text">{i + 1}.</span>
                  <span className={`dot ${online(p) ? "on" : p.claimed ? "idle" : ""}`} />
                  <strong>{p.name}</strong>
                  {playing && r.turn_participant_id === p.id && <span className="turn-badge">VEZ</span>}
                  {(p.score > 0 || !lobby) && <span className="muted small-text">· {p.score} pt{p.score === 1 ? "" : "s"}</span>}
                  <span className="muted small-text">
                    {p.revoked ? "link revogado" : p.claimed ? (online(p) ? "conectado" : "entrou") : "link não aberto"}
                    {!lobby && (p.has_character ? " · personagem sorteado" : " · sem personagem")}
                  </span>
                </div>
                <div className="row wrap">
                  {playing && p.has_character && (p.won_place
                    ? <button className="btn small won-btn" disabled={busy} title="Desfazer acerto"
                        onClick={() => confirm(`Desfazer o acerto de ${p.name}?`) && run("admin_undo_win", { p_room: roomId, p_participant: p.id })}>
                        {medal(p.won_place)} Acertou · desfazer
                      </button>
                    : <button className="btn small win-btn" disabled={busy}
                        onClick={() => run("admin_mark_win", { p_room: roomId, p_participant: p.id }, `🏆 ${p.name} acertou!`)}>
                        🏆 Acertou!
                      </button>)}
                  {r.status !== "finished" && (
                    <span className="order-btns">
                      <button className="btn small ghost" aria-label={`Subir ${p.name}`} disabled={busy || i === 0} onClick={() => move(i, -1)}>↑</button>
                      <button className="btn small ghost" aria-label={`Descer ${p.name}`} disabled={busy || i === ids.length - 1} onClick={() => move(i, 1)}>↓</button>
                    </span>
                  )}
                  {playing && r.turn_participant_id !== p.id && (
                    <button className="btn small ghost" disabled={busy} onClick={() => run("admin_set_turn", { p_room: roomId, p_participant: p.id })}>Dar a vez</button>
                  )}
                  {playing && (
                    <button className="btn small ghost" disabled={busy} onClick={() => redraw([p.id])}>Sortear de novo</button>
                  )}
                  {p.link_token && (
                    <button className="btn small" onClick={() => copy(p)}>{copied === p.id ? "Copiado!" : "Copiar link"}</button>
                  )}
                  <button className="btn small ghost" disabled={busy}
                    onClick={() => confirm(`Gerar um novo link para ${p.name}? O link e o aparelho atuais perdem o acesso.`) &&
                      run("admin_regenerate_link", { p_participant: p.id }, `Novo link gerado para ${p.name}.`)}>
                    Novo link
                  </button>
                  {!p.revoked && (
                    <button className="btn small ghost" disabled={busy}
                      onClick={() => confirm(`Revogar o acesso de ${p.name}?`) && run("admin_revoke_link", { p_participant: p.id }, "Link revogado.")}>
                      Revogar
                    </button>
                  )}
                  <button className="btn small danger" disabled={busy}
                    onClick={() => confirm(`Remover ${p.name} da sala?`) && run("admin_remove_participant", { p_participant: p.id })}>
                    Remover
                  </button>
                </div>
              </li>
            ))}
          </ul>
          {(!lobby || scored) && (
            <div className="row wrap between score-rules">
              <span className="muted small-text">🏆 Pontos: 1º a acertar 3 · 2º 2 · demais 1 (soma todas as partidas)</span>
              {scored && (
                <button className="btn small ghost" disabled={busy}
                  onClick={() => confirm("Zerar o placar da sala? Os pontos de todas as partidas serão apagados.") &&
                    run("admin_reset_scores", { p_room: roomId }, "Placar zerado.")}>Zerar placar</button>
              )}
            </div>
          )}
          {!data.participants.length && <p className="muted">Adicione os jogadores (inclusive você, se for jogar). Use ↑ ↓ para definir a ordem das vezes.</p>}
        </section>

        <section className="card">
          <h2>Configuração</h2>
          <p className={enough ? "muted" : "error"}>
            {data.pool.mode === "random"
              ? `Maior categoria disponível: ${data.pool.pool} personagens.`
              : `${data.pool.pool} personagens disponíveis para o sorteio.`}
            {!enough && " Personagens insuficientes para os participantes."}
          </p>
          <form className="stack" onSubmit={async (e) => {
            e.preventDefault();
            await run("admin_update_room", { p_room: roomId, p_name: edit.name, p_mode: edit.mode,
              p_categories: edit.mode === "selected" ? edit.cats : null, p_max: edit.max }, "Configuração salva.");
            await run("admin_set_play_mode", { p_room: roomId, p_mode: edit.play, p_turn_seconds: edit.secs }, "Configuração salva.");
            router.refresh();
          }}>
            <fieldset disabled={!lobby} className="stack plain">
              <label className="field"><span>Nome da partida</span>
                <input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} maxLength={80} required />
              </label>
              <label className="field"><span>Máximo de participantes</span>
                <input type="number" min={2} max={100} value={edit.max} onChange={(e) => setEdit({ ...edit, max: Number(e.target.value) })} />
              </label>
              <PlayModePicker initialMode={edit.play} initialSeconds={edit.secs} onChange={(play, secs) => setEdit((s) => ({ ...s, play, secs }))} />
              <CategoryModePicker categories={categories} initialMode={edit.mode} initialSelected={edit.cats}
                onChange={(mode, cats) => setEdit((s) => ({ ...s, mode, cats }))} />
              <button className="btn primary" disabled={busy}>Salvar configuração</button>
            </fieldset>
            {!lobby && <p className="muted small-text">Para alterar, reinicie a partida.</p>}
          </form>

          <h3>Excluir personagens desta partida</h3>
          <p className="muted small-text">Ficam fora só desta sala; continuam na biblioteca. (Personagens do modo surpresa não aparecem aqui.)</p>
          {lobby && (
            <>
              <input placeholder="Buscar na biblioteca…" value={search} onChange={(e) => doSearch(e.target.value)} />
              <ul className="results">
                {results.filter((x) => !data.excluded.some((e) => e.id === x.id)).map((x) => (
                  <li key={x.id}>
                    <span>{x.name} <small className="muted">{x.category_name}</small></span>
                    <button className="btn small" onClick={() => run("admin_exclude_character", { p_room: roomId, p_character: x.id, p_excluded: true })}>Excluir</button>
                  </li>
                ))}
              </ul>
            </>
          )}
          <div className="chips">
            {data.excluded.map((x) => (
              <span key={x.id} className="chip on">
                {x.name}
                {lobby && <button className="x" aria-label="Incluir novamente" onClick={() => run("admin_exclude_character", { p_room: roomId, p_character: x.id, p_excluded: false })}>×</button>}
              </span>
            ))}
            {!data.excluded.length && <span className="muted small-text">Nenhum excluído.</span>}
          </div>

          <hr />
          <button className="btn small danger" disabled={busy}
            onClick={async () => {
              if (!confirm("Excluir a sala definitivamente?")) return;
              const res = await adminRpc("admin_delete_room", { p_room: roomId });
              if (res.ok) router.push("/admin"); else setMsg({ type: "error", text: res.error });
            }}>
            Excluir sala
          </button>
        </section>
      </div>
    </div>
  );
}
