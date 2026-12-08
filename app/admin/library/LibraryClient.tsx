"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { adminRpc } from "@/app/admin/actions";
import AiGenerator from "./AiGenerator";

export type Cat = {
  id: string; name: string; active: boolean; ai_hint: string | null;
  total: number; active_count: number; hidden_count: number; hidden_active_count: number;
  with_image?: number; unchecked_images?: number;
};
type Char = { id: string; name: string; active: boolean; source: string; category_id: string; category_name: string; image_url: string | null };
type ListResult = { items: Char[]; total_visible: number; hidden_count: number };

const PAGE = 100;
const SOURCE: Record<string, string> = { manual: "manual", import: "importado", ai: "gerado por IA", seed: "inicial" };

export default function LibraryClient({ initialCats, aiEnabled }: { initialCats: Cat[]; aiEnabled: boolean }) {
  const [cats, setCats] = useState(initialCats);
  const [catId, setCatId] = useState<string | null>(initialCats[0]?.id ?? null);
  const [q, setQ] = useState("");
  const [list, setList] = useState<ListResult>({ items: [], total_visible: 0, hidden_count: 0 });
  const [page, setPage] = useState(0);
  const [sel, setSel] = useState<string[]>([]);
  const [msg, setMsg] = useState<{ type: "error" | "ok"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [newChar, setNewChar] = useState("");
  const [importText, setImportText] = useState("");
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [catForm, setCatForm] = useState<{ id: string | null; name: string; hint: string; active: boolean } | null>(null);
  const [photo, setPhoto] = useState<{ id: string; url: string } | null>(null);
  const [photoJob, setPhotoJob] = useState<string | null>(null);
  const [tab, setTab] = useState<"list" | "import" | "ai">("list");

  const cat = cats.find((c) => c.id === catId) ?? null;
  const globalSearch = q.trim().length > 0 && catId === null;

  const loadCats = useCallback(async () => {
    const r = await adminRpc<Cat[]>("admin_list_categories");
    if (r.ok) setCats(r.data);
  }, []);
  const loadList = useCallback(async () => {
    const r = await adminRpc<ListResult>("admin_list_characters", {
      p_category: catId, p_search: q || null, p_limit: PAGE, p_offset: page * PAGE, p_only_active: false });
    if (r.ok) setList(r.data);
  }, [catId, q, page]);

  useEffect(() => { const t = setTimeout(loadList, 200); return () => clearTimeout(t); }, [loadList]);
  useEffect(() => { setSel([]); setPage(0); }, [catId, q]);

  async function run<T>(fn: string, args: Record<string, unknown>, ok?: (d: T) => string) {
    setBusy(true); setMsg(null);
    const r = await adminRpc<T>(fn, args);
    setBusy(false);
    if (!r.ok) { setMsg({ type: "error", text: r.error }); return null; }
    if (ok) setMsg({ type: "ok", text: ok(r.data) });
    await Promise.all([loadCats(), loadList()]);
    return r;
  }

  // Busca fotos na Wikipedia em lotes. O servidor só devolve contagens
  // (nunca nomes), então personagens surpresa continuam surpresa.
  // Busca fotos na Wikipédia em lotes, categoria por categoria. O servidor só
  // devolve contagens (nunca nomes), então personagens surpresa continuam surpresa.
  // Se a Wikipédia pedir para esperar, espera e tenta de novo.
  const stopRef = useRef(false);
  async function fetchPhotos(list: Cat[]) {
    setMsg(null);
    stopRef.current = false;
    let found = 0, processed = 0, skipped = 0;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    try {
      for (const [ci, c] of list.entries()) {
        let tries = 0;
        for (let i = 0; i < 100 && !stopRef.current; i++) {
          const where = list.length > 1 ? `${c.name} (${ci + 1}/${list.length}) · ` : "";
          setPhotoJob(`📷 ${where}${processed} verificados, ${found} fotos encontradas…`);
          const res = await fetch("/api/admin/images", { method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ categoryId: c.id }) });
          const d = await res.json().catch(() => ({}));
          if (res.status === 403) throw new Error(d.error ?? "Sessão expirada");
          if (!res.ok || !d.processed) {
            if (res.ok && !d.remaining) break; // categoria concluída
            if (++tries > 4) { skipped++; break; } // desiste desta categoria por agora
            for (let s = 20; s > 0 && !stopRef.current; s--) {
              setPhotoJob(`📷 ${where}a Wikipédia pediu uma pausa — tentando de novo em ${s}s…`);
              await wait(1000);
            }
            continue;
          }
          tries = 0;
          found += d.found; processed += d.processed;
          if (!d.remaining) break;
          await wait(500);
        }
        if (stopRef.current) break;
      }
      setMsg({ type: skipped ? "error" : "ok", text: `Fotos: ${processed} verificados, ${found} encontradas.` +
        (skipped ? ` ${skipped} categoria(s) ficaram para depois (a Wikipédia não respondeu) — abra a Biblioteca mais tarde que a busca continua.` : "") });
    } catch (e) {
      setMsg({ type: "error", text: `${e instanceof Error ? e.message : "Erro"} (${found} fotos encontradas até aqui)` });
    } finally {
      setPhotoJob(null);
      await Promise.all([loadCats(), loadList()]);
    }
  }

  // Ao abrir a Biblioteca, busca sozinho as fotos que faltam (todas as categorias).
  const autoStarted = useRef(false);
  useEffect(() => {
    if (autoStarted.current) return;
    autoStarted.current = true;
    const pending = initialCats.filter((c) => (c.unchecked_images ?? 0) > 0);
    if (pending.length) void fetchPhotos(pending);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refreshAll = useCallback(async () => { await Promise.all([loadCats(), loadList()]); }, [loadCats, loadList]);

  return (
    <div className="library">
      <aside className="card cats">
        <div className="row between">
          <h2>Categorias</h2>
          <button className="btn small primary" onClick={() => setCatForm({ id: null, name: "", hint: "", active: true })}>+ Nova</button>
        </div>
        <button className={`cat-item ${catId === null ? "on" : ""}`} onClick={() => setCatId(null)}>
          <span>Todas</span><small>{cats.reduce((a, c) => a + c.total, 0)}</small>
        </button>
        {cats.map((c) => (
          <button key={c.id} className={`cat-item ${catId === c.id ? "on" : ""} ${c.active ? "" : "inactive"}`} onClick={() => setCatId(c.id)}>
            <span>{c.name}</span>
            <small title={`${c.active_count} ativos · ${c.hidden_count} surpresa`}>{c.total}</small>
          </button>
        ))}
      </aside>

      <section className="card main">
        {msg && <p className={msg.type === "error" ? "error" : "success"}>{msg.text}</p>}

        {catForm && (
          <form className="stack box" onSubmit={async (e) => {
            e.preventDefault();
            const r = await run<{ id: string }>("admin_save_category",
              { p_id: catForm.id, p_name: catForm.name, p_active: catForm.active, p_ai_hint: catForm.hint || null }, () => "Categoria salva.");
            if (r) { setCatForm(null); if (r.ok) setCatId(r.data.id); }
          }}>
            <h3>{catForm.id ? "Editar categoria" : "Nova categoria"}</h3>
            <label className="field"><span>Nome</span>
              <input value={catForm.name} onChange={(e) => setCatForm({ ...catForm, name: e.target.value })} maxLength={80} required autoFocus />
            </label>
            <label className="field"><span>Descrição para a IA (opcional)</span>
              <input value={catForm.hint} onChange={(e) => setCatForm({ ...catForm, hint: e.target.value })}
                placeholder="Ex.: jogadores, técnicos e personalidades do futebol" maxLength={300} />
            </label>
            <label className="check"><input type="checkbox" checked={catForm.active} onChange={(e) => setCatForm({ ...catForm, active: e.target.checked })} /> Categoria ativa (entra nos sorteios)</label>
            <div className="row">
              <button className="btn primary" disabled={busy}>Salvar</button>
              <button type="button" className="btn ghost" onClick={() => setCatForm(null)}>Cancelar</button>
            </div>
          </form>
        )}

        <div className="row between wrap">
          <div>
            <h2>{cat ? cat.name : "Todos os personagens"} {cat && !cat.active && <span className="pill finished">inativa</span>}</h2>
            {cat?.ai_hint && <p className="muted small-text">{cat.ai_hint}</p>}
          </div>
          {cat && (
            <div className="row wrap">
              <button className="btn small" disabled={!!photoJob} onClick={() => fetchPhotos([cat])}
                title={`${cat.with_image ?? 0} com foto · ${cat.unchecked_images ?? 0} ainda não verificados`}>
                📷 Buscar fotos {cat.unchecked_images ? `(${cat.unchecked_images})` : ""}
              </button>
              <button className="btn small" onClick={() => setCatForm({ id: cat.id, name: cat.name, hint: cat.ai_hint ?? "", active: cat.active })}>Editar</button>
              <button className="btn small" onClick={() => run("admin_save_category", { p_id: cat.id, p_name: cat.name, p_active: !cat.active, p_ai_hint: cat.ai_hint }, () => cat.active ? "Categoria desativada." : "Categoria ativada.")}>
                {cat.active ? "Desativar" : "Ativar"}
              </button>
              <button className="btn small danger" onClick={() => confirm(`Excluir a categoria "${cat.name}" e TODOS os seus ${cat.total} personagens?`) &&
                run("admin_delete_category", { p_id: cat.id }, () => "Categoria excluída.").then((r) => r && setCatId(null))}>Excluir</button>
            </div>
          )}
        </div>

        {photoJob && (
          <div className="notice row between wrap">
            <span>{photoJob}</span>
            <button className="btn small ghost" onClick={() => { stopRef.current = true; }}>Parar</button>
          </div>
        )}
        {cat && (
          <p className="muted small-text">📷 {cat.with_image ?? 0} de {cat.total} com foto{cat.unchecked_images ? ` · ${cat.unchecked_images} ainda não verificados (as fotos também são buscadas sozinhas no sorteio)` : ""}.</p>
        )}

        {photo && (
          <form className="stack box" onSubmit={async (e) => {
            e.preventDefault();
            if (await run("admin_set_character_image", { p_id: photo.id, p_url: photo.url.trim() }, () => photo.url.trim() ? "Foto salva." : "Foto removida.")) setPhoto(null);
          }}>
            <h3>Foto do personagem</h3>
            <label className="field"><span>Endereço da imagem (https://…). Deixe vazio para ficar sem foto.</span>
              <input value={photo.url} onChange={(e) => setPhoto({ ...photo, url: e.target.value })} placeholder="https://upload.wikimedia.org/…" maxLength={1000} autoFocus />
            </label>
            <div className="row wrap">
              <button className="btn primary" disabled={busy}>Salvar</button>
              <button type="button" className="btn" disabled={busy}
                onClick={async () => { if (await run("admin_set_character_image", { p_id: photo.id, p_url: null }, () => "Foto volta a ser buscada automaticamente.")) setPhoto(null); }}>
                Buscar automaticamente
              </button>
              <button type="button" className="btn ghost" onClick={() => setPhoto(null)}>Cancelar</button>
            </div>
          </form>
        )}

        {cat && (
          <div className="tabs">
            <button className={tab === "list" ? "on" : ""} onClick={() => setTab("list")}>Personagens</button>
            <button className={tab === "import" ? "on" : ""} onClick={() => setTab("import")}>Importar lista</button>
            <button className={tab === "ai" ? "on" : ""} onClick={() => setTab("ai")}>✨ Gerar com IA</button>
          </div>
        )}

        {cat && tab === "import" && (
          <form className="stack" onSubmit={async (e) => {
            e.preventDefault();
            const names = importText.split(/\r?\n|;/).map((s) => s.trim()).filter(Boolean);
            const r = await run<{ inserted: number; duplicates: number; invalid: number }>("admin_import_characters",
              { p_category: cat.id, p_names: names },
              (d) => `${d.inserted} adicionados · ${d.duplicates} duplicados ignorados${d.invalid ? ` · ${d.invalid} inválidos` : ""}.`);
            if (r) { setImportText(""); if (!photoJob) void fetchPhotos([cat]); }
          }}>
            <label className="field"><span>Um nome por linha (ou separados por ponto e vírgula)</span>
              <textarea rows={10} value={importText} onChange={(e) => setImportText(e.target.value)} placeholder={"Pelé\nMarta\nRonaldinho Gaúcho"} />
            </label>
            <button className="btn primary" disabled={busy || !importText.trim()}>Importar</button>
            <p className="muted small-text">Duplicados (ignorando acentos, maiúsculas e espaços) são descartados automaticamente.</p>
          </form>
        )}

        {cat && tab === "ai" && (
          aiEnabled
            ? <AiGenerator category={cat} onDone={refreshAll} />
            : <p className="notice">Configure a variável <code>ANTHROPIC_API_KEY</code> no servidor para habilitar a geração por IA.</p>
        )}

        {(tab === "list" || !cat) && (
          <>
            <div className="row wrap">
              <input className="grow" placeholder={cat ? `Pesquisar em ${cat.name}…` : "Pesquisar em toda a biblioteca…"} value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            {cat && (
              <form className="row" onSubmit={async (e) => {
                e.preventDefault();
                const r = await run("admin_save_character", { p_id: null, p_category: cat.id, p_name: newChar, p_active: true }, () => `"${newChar}" adicionado.`);
                if (r) setNewChar("");
              }}>
                <input className="grow" value={newChar} onChange={(e) => setNewChar(e.target.value)} placeholder="Novo personagem" maxLength={120} required />
                <button className="btn primary" disabled={busy}>Adicionar</button>
              </form>
            )}

            {list.hidden_count > 0 && (
              <div className="surprise-box">
                <div>
                  🎁 <strong>{list.hidden_count}</strong> personagens surpresa {cat ? "nesta categoria" : "na biblioteca"}
                  {cat && <> ({cat.hidden_active_count} ativos)</>} — nomes ocultos para preservar a surpresa.
                </div>
                {cat && (
                  <div className="row wrap">
                    <button className="btn small" onClick={() => run<number>("admin_hidden_action", { p_category: cat.id, p_action: "activate" }, (n) => `${n} ativados.`)}>Ativar todos</button>
                    <button className="btn small" onClick={() => run<number>("admin_hidden_action", { p_category: cat.id, p_action: "deactivate" }, (n) => `${n} desativados.`)}>Desativar todos</button>
                    <button className="btn small ghost" onClick={() => confirm("Revelar os nomes? Você deixará de ser surpreendido por eles.") &&
                      run<number>("admin_hidden_action", { p_category: cat.id, p_action: "reveal" }, (n) => `${n} nomes revelados.`)}>Revelar nomes</button>
                    <button className="btn small danger" onClick={() => confirm("Excluir todos os personagens surpresa desta categoria?") &&
                      run<number>("admin_hidden_action", { p_category: cat.id, p_action: "delete" }, (n) => `${n} excluídos.`)}>Excluir todos</button>
                  </div>
                )}
              </div>
            )}

            {sel.length > 0 && (
              <div className="row wrap bulk">
                <span>{sel.length} selecionados</span>
                <button className="btn small" onClick={() => run("admin_set_characters_active", { p_ids: sel, p_active: true }, () => "Ativados.").then(() => setSel([]))}>Ativar</button>
                <button className="btn small" onClick={() => run("admin_set_characters_active", { p_ids: sel, p_active: false }, () => "Desativados.").then(() => setSel([]))}>Desativar</button>
                <button className="btn small danger" onClick={() => confirm(`Excluir ${sel.length} personagens?`) &&
                  run("admin_delete_characters", { p_ids: sel }, () => "Excluídos.").then(() => setSel([]))}>Excluir</button>
              </div>
            )}

            <table className="table">
              <thead>
                <tr>
                  <th><input type="checkbox" aria-label="Selecionar todos" checked={list.items.length > 0 && sel.length === list.items.length}
                    onChange={(e) => setSel(e.target.checked ? list.items.map((i) => i.id) : [])} /></th>
                  <th>Nome</th>{(!cat || globalSearch) && <th>Categoria</th>}<th>Origem</th><th>Ativo</th><th></th>
                </tr>
              </thead>
              <tbody>
                {list.items.map((c) => (
                  <tr key={c.id} className={c.active ? "" : "inactive"}>
                    <td><input type="checkbox" checked={sel.includes(c.id)} onChange={(e) => setSel(e.target.checked ? [...sel, c.id] : sel.filter((x) => x !== c.id))} /></td>
                    <td>
                      {editing?.id === c.id ? (
                        <form className="row" onSubmit={async (e) => {
                          e.preventDefault();
                          if (await run("admin_save_character", { p_id: c.id, p_category: null, p_name: editing.name, p_active: c.active })) setEditing(null);
                        }}>
                          <input value={editing.name} onChange={(e) => setEditing({ id: c.id, name: e.target.value })} autoFocus maxLength={120} />
                          <button className="btn small primary">OK</button>
                          <button type="button" className="btn small ghost" onClick={() => setEditing(null)}>×</button>
                        </form>
                      ) : (
                        <span className="row" style={{ gap: ".5rem" }}>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          {c.image_url ? <img className="thumb" src={c.image_url} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="thumb" style={{ background: "rgba(255,255,255,.08)" }} />}
                          {c.name}
                        </span>
                      )}
                    </td>
                    {(!cat || globalSearch) && <td className="muted">{c.category_name}</td>}
                    <td className="muted small-text">{SOURCE[c.source] ?? c.source}</td>
                    <td>
                      <button className={`toggle ${c.active ? "on" : ""}`} aria-label={c.active ? "Desativar" : "Ativar"}
                        onClick={() => run("admin_set_characters_active", { p_ids: [c.id], p_active: !c.active })} />
                    </td>
                    <td className="row">
                      <button className="btn small ghost" onClick={() => setEditing({ id: c.id, name: c.name })}>Editar</button>
                      <button className="btn small ghost" onClick={() => setPhoto({ id: c.id, url: c.image_url ?? "" })}>Foto</button>
                      <button className="btn small ghost danger" onClick={() => confirm(`Excluir "${c.name}"?`) && run("admin_delete_characters", { p_ids: [c.id] })}>Excluir</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!list.items.length && <p className="muted">Nenhum personagem visível {q ? "para esta pesquisa" : "aqui"}.</p>}
            {list.total_visible > PAGE && (
              <div className="row">
                <button className="btn small" disabled={page === 0} onClick={() => setPage(page - 1)}>‹ Anterior</button>
                <span className="muted small-text">Página {page + 1} de {Math.ceil(list.total_visible / PAGE)}</span>
                <button className="btn small" disabled={(page + 1) * PAGE >= list.total_visible} onClick={() => setPage(page + 1)}>Próxima ›</button>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
