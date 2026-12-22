"use client";

import { useEffect, useState } from "react";

// Anotações do jogador: perguntas de sim/não sobre o próprio personagem.
// Ficam SÓ neste aparelho (localStorage), separadas por rodada; nunca vão ao servidor.

type Ans = "s" | "n" | "t";
type Q = { id: string; text: string; ans: Ans; vez: number };
type Saved = { qs: Q[]; guess: string; vez: number; inTurn: boolean };

const SUGGESTIONS = ["Sou homem?", "Sou uma pessoa real?", "Estou vivo?", "Sou brasileiro?", "Sou do esporte?", "Sou ator ou atriz?", "Sou da música?", "Sou personagem de desenho?"];
const ANS: { v: Ans; label: string; cls: string }[] = [
  { v: "s", label: "✔ Sim", cls: "sim" },
  { v: "n", label: "✘ Não", cls: "nao" },
  { v: "t", label: "? Talvez", cls: "talvez" },
];

/** "Sou homem?" -> "homem"; "Estou vivo?" -> "vivo" (para o resumo) */
function short(text: string) {
  const t = text.trim().replace(/[?.!]+$/, "").trim();
  const m = t.match(/^(eu\s+)?(sou|estou|era|fui)\s+(um|uma)?\s*(.+)$/i);
  return (m ? m[4] : t).trim();
}

export function useNotes(meId: string, version: string) {
  const key = `qse_notes_${meId}_${version}`;
  const [data, setData] = useState<Saved>({ qs: [], guess: "", vez: 0, inTurn: false });
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let next: Saved = { qs: [], guess: "", vez: 0, inTurn: false };
    try {
      const s = JSON.parse(localStorage.getItem(key) ?? "null");
      if (s && Array.isArray(s.qs)) next = { qs: s.qs, guess: s.guess ?? "", vez: s.vez ?? 0, inTurn: !!s.inTurn };
      // apaga anotações de personagens anteriores deste jogador
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && k.startsWith(`qse_notes_${meId}_`) && k !== key) localStorage.removeItem(k);
      }
    } catch {}
    setData(next); // troca de personagem com a página aberta: zera na hora
    setLoaded(true);
  }, [key, meId]);
  function update(f: (d: Saved) => Saved) {
    setData((d) => {
      const n = f(d);
      try { localStorage.setItem(key, JSON.stringify(n)); } catch {}
      return n;
    });
  }
  return { data, loaded, update };
}

export default function Notes({ notes, myTurn }: { notes: ReturnType<typeof useNotes>; myTurn: boolean }) {
  const { data, loaded, update } = notes;
  const [text, setText] = useState("");
  const [editing, setEditing] = useState<string | null>(null);

  // conta as vezes: cada vez que a vez chega em mim, é uma "vez" nova
  useEffect(() => {
    if (!loaded) return;
    if (myTurn && !data.inTurn) update((d) => ({ ...d, vez: d.vez + 1, inTurn: true }));
    else if (!myTurn && data.inTurn) update((d) => ({ ...d, inTurn: false }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myTurn, loaded]);

  function add(ans: Ans) {
    const t = text.trim();
    if (!t) return;
    update((d) => ({ ...d, qs: [...d.qs, { id: Math.random().toString(36).slice(2), text: t.slice(0, 120), ans, vez: Math.max(d.vez, 1) }] }));
    setText("");
  }
  const setAns = (id: string, ans: Ans) => update((d) => ({ ...d, qs: d.qs.map((q) => (q.id === id ? { ...q, ans } : q)) }));
  const remove = (id: string) => update((d) => ({ ...d, qs: d.qs.filter((q) => q.id !== id) }));

  const asked = new Set(data.qs.map((q) => q.text.toLowerCase()));
  const yes = data.qs.filter((q) => q.ans === "s").map((q) => short(q.text));
  const no = data.qs.filter((q) => q.ans === "n").map((q) => short(q.text));

  return (
    <div className="notes">
      <form className="ask" onSubmit={(e) => e.preventDefault()}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Digite a pergunta… ex.: Sou homem?" maxLength={120} aria-label="Nova pergunta" />
        <div className="row">
          {ANS.map((a) => (
            <button key={a.v} type="button" className={`ans ${a.cls}`} disabled={!text.trim()} onClick={() => add(a.v)}>{a.label}</button>
          ))}
        </div>
        <div className="chips">
          {SUGGESTIONS.filter((s) => !asked.has(s.toLowerCase())).slice(0, 4).map((s) => (
            <button key={s} type="button" className="chip-q" onClick={() => setText(s)}>+ {s}</button>
          ))}
        </div>
      </form>

      <h3>Minhas perguntas <small>{data.qs.length ? `${data.qs.length} feita${data.qs.length > 1 ? "s" : ""}` : "nenhuma ainda"}</small></h3>
      {data.qs.length > 0 && (
        <table className="qtable">
          <thead><tr><th>Pergunta</th><th>Sim</th><th>Não</th><th>?</th></tr></thead>
          <tbody>
            {data.qs.map((q, i) => (
              <tr key={q.id}>
                <td>
                  <span className="num">{i + 1}</span>{q.text}
                  <span className="rodada">
                    {q.vez}ª vez ·{" "}
                    {editing === q.id
                      ? <button type="button" className="linkish danger" onClick={() => { remove(q.id); setEditing(null); }}>apagar?</button>
                      : <button type="button" className="linkish" aria-label="Apagar pergunta" onClick={() => setEditing(q.id)}>✕</button>}
                  </span>
                </td>
                {(["s", "n", "t"] as Ans[]).map((v) => (
                  <td key={v} className="c">
                    <button type="button" aria-label={`${q.text}: ${v === "s" ? "sim" : v === "n" ? "não" : "talvez"}`}
                      className={`dot ${v} ${q.ans === v ? "on" : ""}`} onClick={() => setAns(q.id, v)}>
                      {v === "s" ? "✔" : v === "n" ? "✘" : "?"}
                    </button>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {(yes.length > 0 || no.length > 0) && (
        <div className="summary">
          <div className="y"><b>Eu sou</b>{yes.join(" · ") || "—"}</div>
          <div className="n"><b>Eu não sou</b>{no.join(" · ") || "—"}</div>
        </div>
      )}

      <label className="guess">
        <span>💡</span>
        <input value={data.guess} onChange={(e) => update((d) => ({ ...d, guess: e.target.value.slice(0, 80) }))} placeholder="Meu palpite: …" aria-label="Meu palpite" />
      </label>
      {!myTurn && <p className="muted small-text" style={{ margin: 0 }}>Salvo só neste celular.</p>}
    </div>
  );
}
