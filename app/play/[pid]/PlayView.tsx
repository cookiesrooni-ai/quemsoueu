"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

export type PlayerData = {
  me: { id: string; name: string };
  room: { name: string; status: "lobby" | "playing" | "finished"; round: number; category: string | null };
  others: { id: string; name: string; character: string | null }[];
};

const PALETTE = ["#ff6b6b", "#ffb84d", "#4dd4ac", "#5ab0ff", "#b388ff", "#ff7eb6", "#7ee081", "#ffd166"];

export default function PlayView({ data }: { data: PlayerData }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [updatedAt, setUpdatedAt] = useState(() => new Date());
  const refresh = () => start(() => { router.refresh(); setUpdatedAt(new Date()); });

  // enquanto o sorteio não acontece, atualiza sozinho
  useEffect(() => {
    if (data.room.status !== "lobby") return;
    const t = setInterval(refresh, 8000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.room.status]);

  const { room, me, others } = data;

  return (
    <main className="play">
      <header className="play-head">
        <div className="brand small">Quem Sou Eu<span>?</span></div>
        <h1>{room.name}</h1>
        <p className="muted">
          {room.status === "lobby" && "Aguardando o host iniciar o sorteio…"}
          {room.status === "playing" && <>Partida em andamento{room.category && <> · {room.category}</>}</>}
          {room.status === "finished" && "Partida encerrada"}
        </p>
      </header>

      <section className="me-card">
        <div className="mystery-card">?</div>
        <div>
          <p className="muted small-text">Você é</p>
          <h2>{me.name}</h2>
          <p className="muted small-text">Seu personagem é segredo — nem este aparelho sabe. Descubra fazendo perguntas!</p>
        </div>
      </section>

      <div className="row between">
        <h3>Os outros jogadores</h3>
        <button className="btn small" onClick={refresh} disabled={pending}>{pending ? "Atualizando…" : "↻ Atualizar"}</button>
      </div>

      <ul className="cards">
        {others.map((o, i) => (
          <li key={o.id} className="player-card" style={{ ["--c" as string]: PALETTE[i % PALETTE.length] }}>
            <span className="player-name">{o.name}</span>
            <span className={`character ${o.character ? "" : "waiting"}`}>
              {o.character ?? (room.status === "lobby" ? "aguardando sorteio" : "sem personagem")}
            </span>
          </li>
        ))}
      </ul>
      {!others.length && <p className="muted center">Ainda não há outros jogadores na sala.</p>}
      <p className="muted small-text center">Atualizado às {updatedAt.toLocaleTimeString("pt-BR")}</p>
    </main>
  );
}
