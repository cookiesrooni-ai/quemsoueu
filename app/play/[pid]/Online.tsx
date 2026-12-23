"use client";

import { useEffect, useState, useTransition } from "react";
import { onlineAction } from "./actions";

export type OnlineState = {
  turn_started_at: string;
  turn_ends_at: string;
  server_now: string;
  action_done: boolean;
  question: null | {
    id: string; text: string; asker_id: string; my_answer: "s" | "n" | "t" | null;
    results: null | { s: number; n: number; t: number; answered: number; total: number };
  };
  guess: null | {
    id: string; text: string; asker_id: string; asker_name: string; status: "pending" | "correct" | "wrong";
    auto_correct: boolean | null; character: string | null; my_vote: boolean | null; votes: number; voters: number;
  };
  history: ({ kind: "q"; text: string; at: string; s: number; n: number; t: number }
          | { kind: "g"; text: string; at: string; status: "pending" | "correct" | "wrong" })[];
};

const pct = (a: number, tot: number) => (tot ? Math.round((a / tot) * 100) : 0);

// relógio da vez, corrigido pela diferença entre o relógio do servidor e o do aparelho
export function useCountdown(st: OnlineState | null) {
  const [now, setNow] = useState(() => Date.now());
  const [skew, setSkew] = useState(0);
  useEffect(() => { if (st) setSkew(new Date(st.server_now).getTime() - Date.now()); }, [st?.server_now]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 250); return () => clearInterval(t); }, []);
  if (!st) return { left: 0, frac: 0 };
  const end = new Date(st.turn_ends_at).getTime();
  const total = end - new Date(st.turn_started_at).getTime();
  const left = Math.max(0, end - (now + skew));
  return { left, frac: total > 0 ? left / total : 0 };
}

export const fmt = (ms: number) => { const s = Math.ceil(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

function useOp(pid: string, onDone: () => void) {
  const [busy, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const run = (op: Parameters<typeof onlineAction>[1]) => start(async () => {
    setErr(null);
    const r = await onlineAction(pid, op);
    if (!r.ok) setErr(r.error);
    onDone();
  });
  return { busy, err, run };
}

export function Timer({ st }: { st: OnlineState }) {
  const { left, frac } = useCountdown(st);
  return (
    <div className={`timer ${left < 15000 ? "low" : ""}`} style={{ ["--p" as string]: `${Math.round(frac * 100)}%` }} aria-label="Tempo restante">
      <span>{fmt(left)}</span>
    </div>
  );
}

function Bars({ r }: { r: { s: number; n: number; t: number } }) {
  const tot = r.s + r.n + r.t;
  return (
    <>
      <div className="bar"><span>✔ Sim</span><span className="t"><i style={{ width: `${pct(r.s, tot)}%`, background: "#4dd4ac" }} /></span><span>{pct(r.s, tot)}%</span></div>
      <div className="bar"><span>✘ Não</span><span className="t"><i style={{ width: `${pct(r.n, tot)}%`, background: "#ff7a8f" }} /></span><span>{pct(r.n, tot)}%</span></div>
      <div className="bar"><span>? Talvez</span><span className="t"><i style={{ width: `${pct(r.t, tot)}%`, background: "rgba(255,255,255,.5)" }} /></span><span>{pct(r.t, tot)}%</span></div>
    </>
  );
}

// Palpite em andamento ou recém-conferido (aparece para todos)
export function GuessCard({ pid, st, meId, onDone }: { pid: string; st: OnlineState; meId: string; onDone: () => void }) {
  const g = st.guess;
  const { busy, err, run } = useOp(pid, onDone);
  if (!g) return null;
  const mine = g.asker_id === meId;
  return (
    <section className="oguess" aria-live="polite">
      <span className="mini">💡 {mine ? "Seu palpite" : `${g.asker_name} deu um palpite`}:</span>
      <div className="g">“{g.text}”</div>
      {g.status === "pending" && mine && (
        <p className="mini">⏳ Os outros jogadores estão conferindo… ({g.votes} de {g.voters})</p>
      )}
      {g.status === "pending" && !mine && (
        <>
          <div className={`verdict ${g.auto_correct ? "ok" : "no"}`}>
            {g.auto_correct ? "✔ O jogo conferiu: CERTO" : "✘ O jogo conferiu: ERRADO"}
            {g.character && <><br /><span className="mini">era {g.character}</span></>}
          </div>
          <span className="mini">Você concorda? O palpite está certo?</span>
          <div className="conf">
            <button className={`btn ${g.my_vote === true ? "on" : ""}`} disabled={busy} onClick={() => run({ kind: "vote", guess: g.id, vote: true })}>👍 Está certo</button>
            <button className={`btn ${g.my_vote === false ? "on-no" : ""}`} disabled={busy} onClick={() => run({ kind: "vote", guess: g.id, vote: false })}>👎 Está errado</button>
          </div>
          <span className="mini">{g.votes} de {g.voters} conferiram · vale a maioria</span>
        </>
      )}
      {g.status === "correct" && <div className="verdict ok">🎉 Certo!{g.character && <> Era <b>{g.character}</b></>}</div>}
      {g.status === "wrong" && <div className="verdict no">✘ Errado{!mine && g.character && <> · era {g.character}</>}{mine && " — segue o jogo!"}</div>}
      {err && <p className="error">{err}</p>}
    </section>
  );
}

// Minha vez: escolher pergunta OU palpite
export function MyTurn({ pid, st, onDone }: { pid: string; st: OnlineState; onDone: () => void }) {
  const { busy, err, run } = useOp(pid, onDone);
  const [mode, setMode] = useState<"q" | "g" | null>(null);
  const [text, setText] = useState("");
  const q = st.question;
  const guessed = !!st.guess && st.action_done && !q;
  const chosen = q ? "q" : guessed ? "g" : mode;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim() || !chosen) return;
    run({ kind: chosen === "q" ? "ask" : "guess", text });
    setText("");
  };
  return (
    <div className="myturn">
      <div className="choice">
        <button className={`ch q ${chosen === "g" ? "off" : ""} ${chosen === "q" ? "sel" : ""}`} disabled={st.action_done || busy} onClick={() => setMode("q")}>
          ❓ Fazer pergunta<small>{chosen === "q" ? "escolhido nesta vez" : chosen === "g" ? "só na próxima vez" : "os outros respondem"}</small>
        </button>
        <button className={`ch g ${chosen === "q" ? "off" : ""} ${chosen === "g" ? "sel" : ""}`} disabled={st.action_done || busy} onClick={() => setMode("g")}>
          💡 Dar palpite<small>{chosen === "g" ? "escolhido nesta vez" : chosen === "q" ? "só na próxima vez" : "diga quem você é"}</small>
        </button>
      </div>
      {!st.action_done && chosen && (
        <form className="oask" onSubmit={submit}>
          <input autoFocus value={text} onChange={(e) => setText(e.target.value)} maxLength={chosen === "q" ? 140 : 120}
            placeholder={chosen === "q" ? "Ex.: Sou homem?" : "Quem você é? Ex.: Lionel Messi"} aria-label={chosen === "q" ? "Sua pergunta" : "Seu palpite"} />
          <button className="btn primary" disabled={busy || !text.trim()}>{chosen === "q" ? "Perguntar" : "Enviar palpite"}</button>
        </form>
      )}
      {q && (
        <div className="qbox">
          <span className="mini">Sua pergunta (todos respondem):</span>
          <h4>{q.text}</h4>
          {q.results && <><Bars r={q.results} /><span className="mini">{q.results.answered} de {q.results.total} responderam · só você vê os percentuais</span></>}
        </div>
      )}
      {err && <p className="error">{err}</p>}
      <div className="row spot-nav">
        <button className="btn primary big" disabled={busy || st.guess?.status === "pending"} onClick={() => run({ kind: "pass" })}>Passar a vez ➜</button>
      </div>
    </div>
  );
}

// Tela dos outros: responder a pergunta de quem está na vez
export function AnswerBox({ pid, st, askerName, onDone }: { pid: string; st: OnlineState; askerName: string; onDone: () => void }) {
  const { busy, err, run } = useOp(pid, onDone);
  const q = st.question;
  if (!q) {
    return st.guess ? null : <p className="muted waiting">⏳ Aguardando {askerName} perguntar ou dar um palpite…</p>;
  }
  const pick = (a: "s" | "n" | "t") => run({ kind: "answer", question: q.id, answer: a });
  const cls = (a: string) => `ans ${a === "s" ? "sim" : a === "n" ? "nao" : "talvez"} ${q.my_answer === a ? "picked" : q.my_answer ? "dim" : ""}`;
  return (
    <div className="qbox center">
      <span className="mini">{askerName} pergunta:</span>
      <div className="ask">“{q.text}”</div>
      <div className="answers">
        <button className={cls("s")} disabled={busy} onClick={() => pick("s")}>✔ Sim</button>
        <button className={cls("n")} disabled={busy} onClick={() => pick("n")}>✘ Não</button>
        <button className={cls("t")} disabled={busy} onClick={() => pick("t")}>? Talvez</button>
      </div>
      <span className="mini">{q.my_answer ? `Sua resposta: ${q.my_answer === "s" ? "Sim" : q.my_answer === "n" ? "Não" : "Talvez"} · dá para trocar até a vez acabar` : "Toque na resposta sobre o personagem acima"}</span>
      {err && <p className="error">{err}</p>}
    </div>
  );
}

export function History({ st }: { st: OnlineState }) {
  if (!st.history.length) return <p className="mini">Nenhuma pergunta ainda.</p>;
  let n = 0;
  return (
    <div className="hist">
      {st.history.map((h, i) => {
        if (h.kind === "g") {
          return <div key={i}><span>💡 Palpite · {h.text}</span>
            <span className={`pill ${h.status === "correct" ? "ps" : h.status === "wrong" ? "pn" : "pt"}`}>{h.status === "correct" ? "Certo" : h.status === "wrong" ? "Errado" : "Conferindo"}</span></div>;
        }
        n++;
        const tot = h.s + h.n + h.t;
        const top = !tot ? null : h.s >= h.n && h.s >= h.t ? ["Sim", h.s, "ps"] : h.n >= h.t ? ["Não", h.n, "pn"] : ["Talvez", h.t, "pt"];
        return <div key={i}><span>{n}ª · {h.text}</span>
          <span className={`pill ${top ? top[2] : "pt"}`}>{top ? `${top[0]} ${pct(top[1] as number, tot)}%` : "sem respostas"}</span></div>;
      })}
    </div>
  );
}
