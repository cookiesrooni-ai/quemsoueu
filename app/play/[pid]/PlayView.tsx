"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Avatar from "@/components/Avatar";
import Notes, { useNotes } from "./Notes";
import { AnswerBox, GuessCard, History, MyTurn, Timer, type OnlineState } from "./Online";

export type PlayerData = {
  me: { id: string; name: string; position: number; drawn_at?: string | null;
        won_place?: number | null; revealed?: string | null };
  room: { name: string; status: "lobby" | "playing" | "finished"; round: number; category: string | null;
          turn_participant_id: string | null; play_mode?: "offline" | "online"; turn_seconds?: number };
  others: { id: string; name: string; position: number; character: string | null; image_url: string | null; won_place?: number | null }[];
  scores: { id: string; name: string; total: number; round_points: number | null }[];
  games: number;
  last_win: { participant_id: string; name: string; place: number; points: number; character: string | null; at: string } | null;
  online?: OnlineState | null;
};

const MEDAL = ["🥇", "🥈", "🥉"];
const medal = (n: number) => MEDAL[n - 1] ?? "✔";

const PALETTE = ["#ff6b6b", "#ffb84d", "#4dd4ac", "#5ab0ff", "#b388ff", "#ff7eb6", "#7ee081", "#ffd166"];

type Seat = { id: string; name: string; character: string | null; image_url: string | null; isMe: boolean; color: string; won: number | null };

export default function PlayView({ data }: { data: PlayerData }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [updatedAt, setUpdatedAt] = useState(() => new Date());
  const refresh = () => start(() => { router.refresh(); setUpdatedAt(new Date()); });

  // atualiza sozinho (novo sorteio, vez de outra pessoa…); no modo online, mais rápido
  const isOnline = data.room.play_mode === "online";
  useEffect(() => {
    if (data.room.status === "finished") return;
    const ms = isOnline && data.room.status === "playing" ? 2000 : 4000;
    const t = setInterval(() => { if (document.visibilityState === "visible") refresh(); }, ms);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.room.status, isOnline]);

  const { room, me, others } = data;
  const playing = room.status === "playing";

  // Todos na ordem definida pelo host (eu incluído, mas sem personagem).
  const seats: Seat[] = [...others.map((o) => ({ ...o, isMe: false })),
    { id: me.id, name: me.name, position: me.position, character: me.revealed ?? null, image_url: null, isMe: true, won_place: me.won_place ?? null }]
    .sort((a, b) => a.position - b.position)
    .map((s, i) => ({ id: s.id, name: s.name, character: s.character, image_url: s.image_url, isMe: s.isMe,
      color: PALETTE[i % PALETTE.length], won: s.won_place ?? null }));
  // A vez é acompanhada EM CADA APARELHO: "Próximo" avança só nesta tela.
  // Começa no 1º da ordem; se o host mudar a vez pelo painel, todos acompanham.
  const storeKey = `qse_turn_${me.id}_${room.round}`;
  const serverTurn = playing ? room.turn_participant_id : null;
  const [localTurn, setLocalTurn] = useState<string | null>(null);
  const lastServer = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (lastServer.current === undefined) {
      // primeira carga: retoma o que estava salvo neste aparelho
      let saved: { server: string | null; local: string } | null = null;
      try { saved = JSON.parse(localStorage.getItem(storeKey) ?? "null"); } catch {}
      setLocalTurn(saved && saved.server === serverTurn ? saved.local : serverTurn);
    } else if (lastServer.current !== serverTurn) {
      setLocalTurn(serverTurn); // host mudou a vez: sincroniza
    }
    lastServer.current = serverTurn;
  }, [serverTurn, storeKey]);
  function goTo(id: string) {
    setLocalTurn(id);
    try { localStorage.setItem(storeKey, JSON.stringify({ server: serverTurn, local: id })); } catch {}
  }
  // ONLINE: a vez é única para todos e controlada pelo servidor (tempo, "Passar a vez")
  const st = isOnline && playing ? data.online ?? null : null;
  const turnIdx = playing ? seats.findIndex((s) => s.id === (isOnline ? serverTurn : localTurn ?? serverTurn)) : -1;
  const turn = turnIdx >= 0 ? seats[turnIdx] : null;
  const myTurn = turn?.isMe ?? false;
  // anotações recomeçam quando ESTE jogador recebe um personagem novo
  // (novo sorteio ou re-sorteio só dele); sem a migração 3, por rodada.
  // aviso de acerto: aparece por 2 minutos depois que o host marca
  const lw = data.last_win;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 5000); return () => clearInterval(t); }, []);
  const recentWin = !!lw && now - new Date(lw.at).getTime() < 120_000;
  const ranking = [...data.scores].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  const showBoard = data.scores.some((x) => x.total > 0);
  const notes = useNotes(me.id, me.drawn_at ? `${room.round}_${me.drawn_at}` : String(room.round));
  const [showNotes, setShowNotes] = useState(false);
  const step = (d: 1 | -1) => turnIdx >= 0 && goTo(seats[(turnIdx + d + seats.length) % seats.length].id);
  const canPick = playing && !isOnline;

  return (
    <main className="play">
      <header className="play-head">
        <div className="brand small">Quem Sou Eu<span>?</span></div>
        <h1>{room.name}</h1>
        <p className="muted">
          {room.status === "lobby" && "Aguardando o host iniciar o sorteio…"}
          {playing && <>Partida {isOnline ? "online " : ""}em andamento{room.category && <> · {room.category}</>}</>}
          {room.status === "finished" && "Partida encerrada"}
        </p>
      </header>

      {recentWin && lw && (
        <section key={lw.at} className="win-banner" aria-live="polite">
          {lw.participant_id === me.id
            ? <><b>🎉 Você acertou! {medal(lw.place)}</b><span>+{lw.points} ponto{lw.points > 1 ? "s" : ""}{lw.character && <> · você era <strong>{lw.character}</strong></>}</span></>
            : <><b>🏆 {lw.name} acertou! {medal(lw.place)}</b><span>+{lw.points} ponto{lw.points > 1 ? "s" : ""}{lw.character && <> · era {lw.character}</>}</span></>}
        </section>
      )}

      {me.revealed && (
        <section className="me-won">
          <span className="big-medal">{medal(me.won_place ?? 0)}</span>
          <div><p className="muted small-text" style={{ margin: 0 }}>Você acertou! Você era</p><h2 style={{ margin: 0 }}>{me.revealed}</h2></div>
        </section>
      )}

      {st && st.guess && <GuessCard pid={me.id} st={st} meId={me.id} onDone={refresh} />}

      {st && turn && (
        <section key={turn.id} className={`spotlight online ${myTurn ? "mine" : ""}`} style={{ ["--c" as string]: turn.color }} aria-live="polite">
          {myTurn ? (
            <>
              <Timer st={st} />
              <p className="spot-label">É a sua vez, {me.name}!</p>
              <MyTurn key={st.turn_started_at} pid={me.id} st={st} onDone={refresh} />
            </>
          ) : (
            <>
              <div className="row between" style={{ width: "100%" }}>
                <p className="spot-label" style={{ margin: 0 }}>Vez de {turn.name}</p>
                <Timer st={st} />
              </div>
              <Avatar name={turn.character ?? turn.name} url={turn.image_url} size={132} color={turn.color} />
              <p className="spot-character">{turn.character ?? "sem personagem"}</p>
              <span className="mini">é o personagem de {turn.name} (só {turn.name} não sabe)</span>
              <AnswerBox key={st.question?.id ?? "none"} pid={me.id} st={st} askerName={turn.name} onDone={refresh} />
            </>
          )}
        </section>
      )}

      {st && !turn && (
        <section className="spotlight online"><p className="spot-label">Todos já acertaram! 🎉</p>
          <p className="muted">Aguarde o host começar uma nova partida.</p></section>
      )}

      {st && (
        <section className="notes-box">
          {myTurn ? <><h3 style={{ margin: ".2rem 0" }}>📝 Minhas perguntas</h3><History st={st} /></> : <>
            <button className="btn notes-toggle" onClick={() => setShowNotes((v) => !v)} aria-expanded={showNotes}>
              📝 Minhas perguntas ({st.history.length}) {showNotes ? "▲" : "▼"}
            </button>
            {showNotes && <History st={st} />}
          </>}
        </section>
      )}

      {!st && turn && (
        <section key={turn.id} className={`spotlight ${myTurn ? "mine" : ""}`} style={{ ["--c" as string]: turn.color }} aria-live="polite">
          <div className="spot-number">{turnIdx + 1}</div>
          <p className="spot-label">{myTurn ? "É a sua vez!" : "Vez de"}</p>
          {!myTurn && <Avatar name={turn.character ?? turn.name} url={turn.image_url} size={132} color={turn.color} />}
          <h2 className="spot-name">{turn.name}</h2>
          {myTurn
            ? <><p className="muted" style={{ margin: "0 0 .3rem" }}>Pergunte aos outros e anote as respostas.</p><Notes notes={notes} myTurn /></>
            : <p className="spot-character">{turn.character ?? "sem personagem"}</p>}
          <div className="row spot-nav">
            <button className="btn" onClick={() => step(-1)} aria-label="Vez anterior">‹ Anterior</button>
            <button className="btn primary big" onClick={() => step(1)}>Próximo ➜</button>
          </div>
        </section>
      )}

      {playing && !isOnline && !myTurn && (
        <section className="notes-box">
          <button className="btn notes-toggle" onClick={() => setShowNotes((v) => !v)} aria-expanded={showNotes}>
            📝 Minhas perguntas ({notes.data.qs.length}) {showNotes ? "▲" : "▼"}
          </button>
          {showNotes && <Notes notes={notes} myTurn={false} />}
        </section>
      )}

      {!turn && !st && (
        <section className="me-card">
          <div className="mystery-card">?</div>
          <div>
            <p className="muted small-text">Você é</p>
            <h2>{me.name}</h2>
            <p className="muted small-text">Seu personagem é segredo — nem este aparelho sabe. Descubra fazendo perguntas!</p>
          </div>
        </section>
      )}

      {showBoard && (
        <section className="board">
          <h3>🏆 Placar da sala <small>{data.games} partida{data.games === 1 ? "" : "s"} com pontos</small></h3>
          {ranking.map((x, i) => {
            const pos = ranking.findIndex((y) => y.total === x.total); // empate divide a posição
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
      )}

      <div className="row between">
        <h3>{room.status === "lobby" ? "Jogadores (ordem)" : "Ordem dos jogadores"}{canPick && <small className="muted small-text"> · toque num cartão para destacar</small>}</h3>
        <button className="btn small" onClick={refresh} disabled={pending}>{pending ? "Atualizando…" : "↻ Atualizar"}</button>
      </div>

      <ol className="cards">
        {seats.map((s, i) => (
          <li key={s.id} className={`player-card ${s.isMe ? "me" : ""} ${turn?.id === s.id ? "turn" : ""} ${canPick ? "clickable" : ""}`}
            style={{ ["--c" as string]: s.color }} onClick={canPick ? () => goTo(s.id) : undefined}
            title={canPick ? "Tocar para destacar a vez deste jogador" : undefined}>
            <span className="order">{i + 1}</span>
            {s.won && <span className="medal" title="Acertou">{medal(s.won)}</span>}
            {room.status !== "lobby" && (s.isMe
              ? <span className="avatar initials mystery" style={{ width: 56, height: 56, fontSize: 24 }}>?</span>
              : s.character && <Avatar name={s.character} url={s.image_url} size={56} color={s.color} />)}
            <span className="player-name">{s.name}{s.isMe && " (você)"}</span>
            <span className={`character ${s.character ? "" : "waiting"}`}>
              {s.isMe ? (s.character ? `você era ${s.character}` : "segredo") : s.character ?? (room.status === "lobby" ? "aguardando sorteio" : "sem personagem")}
            </span>
          </li>
        ))}
      </ol>
      {!others.length && <p className="muted center">Ainda não há outros jogadores na sala.</p>}
      <p className="muted small-text center">Atualizado às {updatedAt.toLocaleTimeString("pt-BR")}</p>
    </main>
  );
}
