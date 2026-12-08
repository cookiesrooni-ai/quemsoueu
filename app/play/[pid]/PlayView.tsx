"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Avatar from "@/components/Avatar";
import { passTurnAction } from "./actions";

export type PlayerData = {
  me: { id: string; name: string; position: number };
  room: { name: string; status: "lobby" | "playing" | "finished"; round: number; category: string | null;
          turn_participant_id: string | null };
  others: { id: string; name: string; position: number; character: string | null; image_url: string | null }[];
};

const PALETTE = ["#ff6b6b", "#ffb84d", "#4dd4ac", "#5ab0ff", "#b388ff", "#ff7eb6", "#7ee081", "#ffd166"];

type Seat = { id: string; name: string; character: string | null; image_url: string | null; isMe: boolean; color: string };

export default function PlayView({ data }: { data: PlayerData }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [passing, setPassing] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState(() => new Date());
  const refresh = () => start(() => { router.refresh(); setUpdatedAt(new Date()); });

  // atualiza sozinho (novo sorteio, vez de outra pessoa…)
  useEffect(() => {
    if (data.room.status === "finished") return;
    const t = setInterval(() => { if (document.visibilityState === "visible") refresh(); }, 4000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.room.status]);

  const { room, me, others } = data;
  const playing = room.status === "playing";

  // Todos na ordem definida pelo host (eu incluído, mas sem personagem).
  const seats: Seat[] = [...others.map((o) => ({ ...o, isMe: false })), { id: me.id, name: me.name, position: me.position, character: null, image_url: null, isMe: true }]
    .sort((a, b) => a.position - b.position)
    .map((s, i) => ({ id: s.id, name: s.name, character: s.character, image_url: s.image_url, isMe: s.isMe, color: PALETTE[i % PALETTE.length] }));
  const turn = playing ? seats.find((s) => s.id === room.turn_participant_id) ?? null : null;
  const myTurn = turn?.isMe ?? false;

  async function pass() {
    setPassing(true);
    setErr(null);
    const r = await passTurnAction(me.id);
    setPassing(false);
    if (!r.ok) setErr(r.error);
    refresh();
  }

  return (
    <main className="play">
      <header className="play-head">
        <div className="brand small">Quem Sou Eu<span>?</span></div>
        <h1>{room.name}</h1>
        <p className="muted">
          {room.status === "lobby" && "Aguardando o host iniciar o sorteio…"}
          {playing && <>Partida em andamento{room.category && <> · {room.category}</>}</>}
          {room.status === "finished" && "Partida encerrada"}
        </p>
      </header>

      {turn && (
        <section className={`spotlight ${myTurn ? "mine" : ""}`} style={{ ["--c" as string]: turn.color }} aria-live="polite">
          <p className="spot-label">{myTurn ? "É a sua vez!" : "Vez de"}</p>
          {myTurn ? <div className="mystery-card big">?</div> : <Avatar name={turn.character ?? turn.name} url={turn.image_url} size={132} color={turn.color} />}
          <h2 className="spot-name">{turn.name}</h2>
          {myTurn
            ? <p className="spot-character muted">Faça suas perguntas para descobrir quem você é.</p>
            : <p className="spot-character">{turn.character ?? "sem personagem"}</p>}
          {myTurn && (
            <button className="btn primary big" onClick={pass} disabled={passing}>
              {passing ? "Passando…" : "Passar a vez ➜"}
            </button>
          )}
          {err && <p className="error">{err}</p>}
        </section>
      )}

      {!turn && (
        <section className="me-card">
          <div className="mystery-card">?</div>
          <div>
            <p className="muted small-text">Você é</p>
            <h2>{me.name}</h2>
            <p className="muted small-text">Seu personagem é segredo — nem este aparelho sabe. Descubra fazendo perguntas!</p>
          </div>
        </section>
      )}

      <div className="row between">
        <h3>{room.status === "lobby" ? "Jogadores (ordem)" : "Ordem dos jogadores"}</h3>
        <button className="btn small" onClick={refresh} disabled={pending}>{pending ? "Atualizando…" : "↻ Atualizar"}</button>
      </div>

      <ol className="cards">
        {seats.map((s, i) => (
          <li key={s.id} className={`player-card ${s.isMe ? "me" : ""} ${turn?.id === s.id ? "turn" : ""}`} style={{ ["--c" as string]: s.color }}>
            <span className="order">{i + 1}</span>
            {room.status !== "lobby" && (s.isMe
              ? <span className="avatar initials mystery" style={{ width: 56, height: 56, fontSize: 24 }}>?</span>
              : s.character && <Avatar name={s.character} url={s.image_url} size={56} color={s.color} />)}
            <span className="player-name">{s.name}{s.isMe && " (você)"}</span>
            <span className={`character ${s.character ? "" : "waiting"}`}>
              {s.isMe ? "segredo" : s.character ?? (room.status === "lobby" ? "aguardando sorteio" : "sem personagem")}
            </span>
          </li>
        ))}
      </ol>
      {!others.length && <p className="muted center">Ainda não há outros jogadores na sala.</p>}
      <p className="muted small-text center">Atualizado às {updatedAt.toLocaleTimeString("pt-BR")}</p>
    </main>
  );
}
