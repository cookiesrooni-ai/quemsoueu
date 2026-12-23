"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Avatar from "@/components/Avatar";
import type { PlayerData } from "./PlayView";
import { Clock, type FeedItem } from "./Online";
import { onlineAction } from "./actions";

const PALETTE = ["#ff6b6b", "#ffb84d", "#4dd4ac", "#5ab0ff", "#b388ff", "#ff7eb6", "#7ee081", "#ffd166"];
const MEDAL = ["🥇", "🥈", "🥉"];
const medal = (n: number) => MEDAL[n - 1] ?? "✔";
const ANS = { s: "Sim", n: "Não", t: "Talvez" } as const;

type Seat = { id: string; name: string; character: string | null; image_url: string | null; isMe: boolean; color: string; won: number | null };
type Group = "y" | "n" | "t";
type Fix = { label?: string; group?: Group; hidden?: boolean };

// "Sou mulher?" -> "mulher"; "Sou um jogador de futebol?" -> "jogador de futebol"
function clueLabel(q: string) {
  let t = q.trim().replace(/[?!.\s]+$/, "");
  t = t.replace(/^(eu\s+)?(sou|seria)\s+/i, "").replace(/^(um|uma|o|a)\s+/i, "");
  return t ? t[0].toLowerCase() + t.slice(1) : q;
}

export default function OnlineChat({ data: initial }: { data: PlayerData }) {
  const router = useRouter();
  const [data, setData] = useState(initial);
  useEffect(() => setData(initial), [initial]);
  const { me, room } = data;
  const st = data.online!;
  const feed = useMemo(() => st.feed ?? [], [st.feed]);

  // ---------- atualização leve (só os dados, sem recarregar a página)
  const polls = useRef(0);
  const poll = useCallback(async () => {
    try {
      const r = await fetch(`/api/play/${me.id}`, { cache: "no-store" });
      if (!r.ok) return router.refresh();
      const j = (await r.json()) as PlayerData;
      // nova partida / encerrada: página completa (busca as fotos novas)
      if (j.room.status !== "playing" || j.room.round !== room.round || j.room.play_mode !== "online") return router.refresh();
      // de vez em quando, a página completa resolve fotos que ainda faltam
      if (++polls.current % 20 === 0 && j.others.some((o) => o.character && !o.image_url)) router.refresh();
      setData(j);
    } catch { /* sem rede: tenta de novo no próximo ciclo */ }
  }, [me.id, room.round, router]);
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === "visible") poll(); }, 2000);
    return () => clearInterval(t);
  }, [poll]);

  // ---------- ações com resposta imediata na tela
  const [busy, start] = useTransition();
  const [err, setErr] = useState<string | null>(null);
  const [myAns, setMyAns] = useState<Record<string, "s" | "n" | "t">>({});
  const [myVote, setMyVote] = useState<Record<string, boolean>>({});
  const [sending, setSending] = useState<string | null>(null);
  const act = (op: Parameters<typeof onlineAction>[1], undo?: () => void) => start(async () => {
    setErr(null);
    const r = await onlineAction(me.id, op);
    if (!r.ok) { setErr(r.error); undo?.(); }
    await poll();
    setSending(null);
  });

  // ---------- jogadores, cores, vez
  const seats: Seat[] = [...data.others.map((o) => ({ ...o, isMe: false })),
    { id: me.id, name: me.name, position: me.position, character: me.revealed ?? null, image_url: null, isMe: true, won_place: me.won_place ?? null }]
    .sort((a, b) => a.position - b.position)
    .map((s, i) => ({ id: s.id, name: s.name, character: s.character, image_url: s.image_url, isMe: s.isMe,
      color: PALETTE[i % PALETTE.length], won: s.won_place ?? null }));
  const byId = new Map(seats.map((s) => [s.id, s]));
  const turnIdx = seats.findIndex((s) => s.id === room.turn_participant_id);
  const turn = turnIdx >= 0 ? seats[turnIdx] : null;
  const myTurn = !!turn?.isMe;
  const next = turn ? [...seats.slice(turnIdx + 1), ...seats.slice(0, turnIdx)].find((s) => !s.won) : null;

  // ---------- ficha (só as MINHAS perguntas; correções ficam neste aparelho)
  const fixKey = `qse_ficha_${me.id}_${room.round}_${me.drawn_at ?? ""}`;
  const [fixes, setFixes] = useState<Record<string, Fix>>({});
  useEffect(() => { try { setFixes(JSON.parse(localStorage.getItem(fixKey) ?? "{}")); } catch { setFixes({}); } }, [fixKey]);
  const saveFix = (id: string, f: Fix) => {
    const nx = { ...fixes, [id]: { ...fixes[id], ...f } };
    setFixes(nx);
    try { localStorage.setItem(fixKey, JSON.stringify(nx)); } catch {}
  };
  const clues = useMemo(() => {
    const out: { id: string; label: string; group: Group }[] = [];
    for (const f of feed) {
      if (f.k !== "q" || f.by !== me.id) continue;
      const s = f.s ?? 0, n = f.n ?? 0, t = f.t ?? 0;
      if (s + n + t === 0) continue;
      const auto: Group = s > n && s >= t ? "y" : n > s && n >= t ? "n" : "t";
      const fx = fixes[f.id] ?? {};
      if (fx.hidden) continue;
      out.push({ id: f.id, label: fx.label || clueLabel(f.text), group: fx.group ?? auto });
    }
    return out;
  }, [feed, fixes, me.id]);
  const [openFicha, setOpenFicha] = useState(false);
  const [editClue, setEditClue] = useState<string | null>(null);

  // ---------- conversa: rola para o fim quando chega mensagem nova
  const feedRef = useRef<HTMLDivElement>(null);
  const lastLen = useRef(0);
  useEffect(() => {
    const el = feedRef.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 160;
    if (feed.length !== lastLen.current && (near || lastLen.current === 0)) el.scrollTop = el.scrollHeight;
    lastLen.current = feed.length;
  }, [feed.length, sending]);

  // ---------- foto ampliada e placar
  const [zoom, setZoom] = useState<Seat | null>(null);
  const [board, setBoard] = useState(false);
  const Photo = ({ s, size }: { s: Seat; size: number }) => (
    <button className="ph-btn" onClick={() => setZoom(s)} aria-label={`Ver foto de ${s.character ?? s.name}`}>
      <Avatar name={s.character ?? s.name} url={s.image_url} size={size} color={s.color} />
    </button>
  );

  const [text, setText] = useState("");
  const send = (kind: "ask" | "guess") => {
    const t = text.trim();
    if (!t) return;
    setSending(kind === "ask" ? t : `💡 ${t}`);
    setText("");
    act({ kind, text: t }, () => { setText(t); setSending(null); });
  };

  const q = st.question && turn && st.question.asker_id === turn.id ? st.question : null;
  const qAnswer = q ? myAns[q.id] ?? q.my_answer : null;
  const g = st.guess;
  const gPending = g && g.status === "pending" ? g : null;
  const gVote = gPending ? (gPending.id in myVote ? myVote[gPending.id] : gPending.my_vote) : null;
  const ranking = [...data.scores].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));

  const ficha = (compact: boolean) => {
    const grp = (k: Group) => clues.filter((c) => c.group === k);
    const counts = `✔ ${grp("y").length} · ✘ ${grp("n").length} · ? ${grp("t").length}`;
    if (compact && !openFicha) {
      return <button className="ficha-strip" onClick={() => setOpenFicha(true)}><span className="fs-l">📋 Minha ficha: <b>{counts}</b></span><span>abrir ▾</span></button>;
    }
    return (
      <div className="ficha">
        <div className="ficha-h"><b>📋 Minha ficha</b>{compact && <button className="link" onClick={() => setOpenFicha(false)}>fechar ▴</button>}</div>
        {!clues.length && <p className="mini">Suas perguntas respondidas viram pistas aqui.</p>}
        {(["y", "n", "t"] as Group[]).map((k) => grp(k).length > 0 && (
          <div key={k} className={`ficha-l l${k}`}>
            <b>{k === "y" ? "✔ Sou" : k === "n" ? "✘ Não sou" : "? Talvez"}</b>
            {grp(k).map((c) => <button key={c.id} className={`clue ${editClue === c.id ? "on" : ""}`} onClick={() => setEditClue(editClue === c.id ? null : c.id)}>{c.label}</button>)}
          </div>
        ))}
        {editClue && (() => {
          const c = clues.find((x) => x.id === editClue);
          if (!c) return null;
          return (
            <div className="clue-menu">
              <button onClick={() => { saveFix(c.id, { group: "y" }); setEditClue(null); }}>✔ Sou</button>
              <button onClick={() => { saveFix(c.id, { group: "n" }); setEditClue(null); }}>✘ Não sou</button>
              <button onClick={() => { saveFix(c.id, { group: "t" }); setEditClue(null); }}>? Talvez</button>
              <button onClick={() => { const v = prompt("Corrigir a pista:", c.label); if (v !== null && v.trim()) saveFix(c.id, { label: v.trim() }); setEditClue(null); }}>✏️</button>
              <button onClick={() => { saveFix(c.id, { hidden: true }); setEditClue(null); }} aria-label="Remover pista">🗑</button>
            </div>
          );
        })()}
      </div>
    );
  };

  const bubble = (f: FeedItem) => {
    const s = byId.get(f.by);
    if (f.k === "w") {
      return <div key={f.id} className="sys">{f.by === me.id ? `🎉 Você acertou! ${medal(f.place)} +${f.points}${f.character ? ` · era ${f.character}` : ""}` : `${medal(f.place)} ${f.name} acertou! +${f.points}${f.character ? ` · era ${f.character}` : ""}`}</div>;
    }
    if (f.k === "g") {
      const mine = f.by === me.id;
      const live = gPending && gPending.id === f.id;
      return (
        <div key={f.id} className="gcard">
          <span className="mini">💡 {mine ? "Seu palpite" : `${s?.name ?? "?"} deu um palpite`}</span>
          <b className="gtext">“{f.text}”</b>
          {f.status === "pending" && mine && <span className="mini">⏳ os outros estão conferindo…</span>}
          {f.status === "pending" && !mine && live && (
            <span className={`verdict ${gPending.auto_correct ? "ok" : "no"}`}>{gPending.auto_correct ? "✔ o jogo conferiu: CERTO" : "✘ o jogo conferiu: ERRADO"} · era {f.character}</span>
          )}
          {f.status === "correct" && <span className="verdict ok">🎉 Certo!{f.character && ` Era ${f.character}`}</span>}
          {f.status === "wrong" && <span className="verdict no">✘ Errado{!mine && f.character ? ` · era ${f.character}` : ""}</span>}
        </div>
      );
    }
    if (f.by === me.id) {
      const tot = (f.s ?? 0) + (f.n ?? 0) + (f.t ?? 0);
      return (
        <div key={f.id} className="b me">
          <small>Você</small>{f.text}
          <div className="tally">
            {!!f.s && <span className="chip s">✔ {f.s}</span>}
            {!!f.n && <span className="chip n">✘ {f.n}</span>}
            {!!f.t && <span className="chip t">? {f.t}</span>}
            {f.turn && tot < f.total && <span className="chip t">{tot} de {f.total} responderam</span>}
            {!f.turn && tot === 0 && <span className="chip t">sem respostas</span>}
          </div>
          {!!f.who?.length && <div className="who2">{(["s", "n", "t"] as const).filter((a) => f.who!.some((w) => w.a === a))
            .map((a) => `${a === "s" ? "✔" : a === "n" ? "✘" : "?"} ${f.who!.filter((w) => w.a === a).map((w) => w.name).join(", ")}`).join(" · ")}</div>}
        </div>
      );
    }
    const ans = myAns[f.id] ?? f.my_answer;
    const now = f.turn && q?.id === f.id;
    return (
      <div key={f.id} className="msg">
        {s ? <Photo s={s} size={34} /> : <span />}
        <div className={`b o ${now ? "now" : ""}`} style={{ ["--c" as string]: s?.color }}>
          <span className="nm">{s?.name}{s?.character && ` · ${s.character}`}{now && " · agora"}</span>
          {f.text}
          <div className="tally">
            {ans ? <span className={`chip ${ans}`}>você: {ANS[ans]}</span> : now ? <span className="chip t">aguardando você…</span> : <span className="chip t">sem sua resposta</span>}
            <span className="mini">{f.answered}/{f.total}</span>
          </div>
        </div>
      </div>
    );
  };

  return (
    <main className="ochat">
      <header className="o-top">
        {turn && !myTurn ? <Photo s={turn} size={44} /> : <span className="avatar initials o-me" style={{ width: 44, height: 44 }}>?</span>}
        <div className="who">
          {!turn ? <>Todos acertaram! 🎉<small>aguarde o host começar outra partida</small></>
            : myTurn ? <>Sua vez, {me.name}<small>{!st.action_done ? "pergunte ou dê um palpite"
              : st.question?.results && st.question.results.answered === 0 ? "sem respostas ainda: o tempo recomeça até alguém responder"
              : "aguardando os outros"}{next && next.id !== turn.id && ` · depois: ${next.isMe ? "você" : next.name}`}</small></>
            : <>{turn.name} é <span style={{ color: turn.color }}>{turn.character ?? "?"}</span><small>só {turn.name} não sabe · toque na foto</small></>}
        </div>
        {turn && <Clock st={st} />}
        <button className="o-icon" onClick={() => setBoard(true)} aria-label="Placar">🏆</button>
      </header>

      {/* todos os jogadores, na ordem: foto, nome e personagem (o meu é segredo) */}
      <div className="o-order" aria-label="Jogadores">
        {seats.map((s) => {
          const now = s.id === turn?.id;
          const inner = (
            <>
              <span className="o-pic">
                {s.isMe ? <span className="avatar initials o-me" style={{ width: 46, height: 46 }}>?</span>
                  : <Avatar name={s.character ?? s.name} url={s.image_url} size={46} color={s.color} />}
                {s.won && <i>{medal(s.won)}</i>}
              </span>
              <span className="o-nm" style={{ color: s.color }}>{s.isMe ? "Você" : s.name}</span>
              <span className="o-ch">{s.isMe ? (s.character ?? "segredo") : s.character ?? "—"}</span>
              {now && <span className="o-vez">VEZ</span>}
            </>
          );
          return s.isMe
            ? <div key={s.id} className={`o-seat me ${now ? "now" : ""}`}>{inner}</div>
            : <button key={s.id} className={`o-seat ${now ? "now" : ""}`} style={{ ["--c" as string]: s.color }}
                onClick={() => setZoom(s)} aria-label={`${s.name} é ${s.character ?? "?"}: ver foto`}>{inner}</button>;
        })}
      </div>

      {!myTurn && ficha(true)}

      <div className="o-feed" ref={feedRef}>
        <div className="sys">{room.name} · partida online</div>
        {feed.map(bubble)}
        {sending && <div className="b me sending"><small>Você · enviando…</small>{sending}</div>}
        {!feed.length && !sending && turn && <div className="sys">{myTurn ? "Sua vez. Faça a primeira pergunta!" : `Vez de ${turn.name}. Aguarde a primeira pergunta.`}</div>}
      </div>

      {myTurn && ficha(false)}

      <footer className="o-bar">
        {err && <p className="error" role="alert">{err}</p>}
        {myTurn && !st.action_done && !sending && (
          <>
            <input value={text} onChange={(e) => setText(e.target.value)} maxLength={140} placeholder="Escreva sua pergunta ou palpite…"
              aria-label="Pergunta ou palpite" onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} />
            <div className="o-two">
              <button className="bt bq" disabled={busy || !text.trim()} onClick={() => send("ask")}>❓ Perguntar</button>
              <button className="bt bg" disabled={busy || !text.trim()} onClick={() => send("guess")}>💡 É meu palpite</button>
            </div>
          </>
        )}
        {myTurn && (st.action_done || sending) && (
          <button className="bt by" disabled={busy || !!gPending || !!sending} onClick={() => act({ kind: "pass" })}>
            {gPending ? "⏳ Aguardando a conferência…" : "Passar a vez ➜"}
          </button>
        )}
        {!myTurn && gPending && gPending.asker_id !== me.id && (
          <>
            <span className="mini center">{gPending.asker_name} palpitou <b>“{gPending.text}”</b>. Está certo?</span>
            <div className="o-two">
              <button className={`bt vote ${gVote === true ? "on" : ""}`} disabled={busy} onClick={() => { setMyVote({ ...myVote, [gPending.id]: true }); act({ kind: "vote", guess: gPending.id, vote: true }); }}>👍 Está certo</button>
              <button className={`bt vote ${gVote === false ? "on-no" : ""}`} disabled={busy} onClick={() => { setMyVote({ ...myVote, [gPending.id]: false }); act({ kind: "vote", guess: gPending.id, vote: false }); }}>👎 Está errado</button>
            </div>
          </>
        )}
        {!myTurn && !gPending && turn && q && (
          <>
            <span className="mini center">{turn.name} (<b>{turn.character}</b>) pergunta: <b>{q.text}</b></span>
            <div className="big3">
              {(["s", "n", "t"] as const).map((a) => (
                <button key={a} className={`ans ${a === "s" ? "sim" : a === "n" ? "nao" : "talvez"} ${qAnswer === a ? "picked" : qAnswer ? "dim" : ""}`}
                  onClick={() => { setMyAns({ ...myAns, [q.id]: a }); act({ kind: "answer", question: q.id, answer: a }); }}>
                  {a === "s" ? "✔ Sim" : a === "n" ? "✘ Não" : "? Talvez"}
                </button>
              ))}
            </div>
          </>
        )}
        {!myTurn && !gPending && turn && !q && <span className="mini center">⏳ Aguardando {turn.name} perguntar ou dar um palpite…</span>}
      </footer>

      {zoom && (
        <div className="o-overlay" onClick={() => setZoom(null)} role="dialog" aria-label="Foto ampliada">
          <button className="o-x" aria-label="Fechar">✕</button>
          <Avatar name={zoom.character ?? zoom.name} url={zoom.image_url} size={260} color={zoom.color} />
          <div className="o-zname">{zoom.character}</div>
          <span className="mini">personagem de <b style={{ color: zoom.color }}>{zoom.name}</b></span>
          <span className="mini">toque para voltar ao chat</span>
        </div>
      )}

      {board && (
        <div className="o-overlay" onClick={() => setBoard(false)} role="dialog" aria-label="Placar">
          <button className="o-x" aria-label="Fechar">✕</button>
          <section className="board" style={{ width: "min(360px, 92vw)" }} onClick={(e) => e.stopPropagation()}>
            <h3>🏆 Placar da sala <small>{data.games} partida{data.games === 1 ? "" : "s"}</small></h3>
            {ranking.map((x) => {
              const pos = ranking.findIndex((y) => y.total === x.total);
              return (
                <div key={x.id} className={`rk ${x.id === me.id ? "me" : ""}`}>
                  <span className="pos">{x.total > 0 && pos < 3 ? MEDAL[pos] : pos + 1}</span>
                  <span className="nm">{x.name}{x.id === me.id && " (você)"}</span>
                  <span className="rd">{x.round_points ? `+${x.round_points} agora` : ""}</span>
                  <span className="pts">{x.total}<small>pt{x.total === 1 ? "" : "s"}</small></span>
                </div>
              );
            })}
          </section>
        </div>
      )}
    </main>
  );
}
