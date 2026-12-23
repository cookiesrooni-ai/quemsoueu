"use client";

import { useEffect, useState } from "react";

export type FeedItem =
  | { k: "q"; id: string; by: string; text: string; at: string; turn: boolean; answered: number; total: number;
      my_answer: "s" | "n" | "t" | null; s: number | null; n: number | null; t: number | null;
      who: { name: string; a: "s" | "n" | "t" }[] | null }
  | { k: "g"; id: string; by: string; text: string; at: string; status: "pending" | "correct" | "wrong"; character: string | null }
  | { k: "w"; id: string; by: string; at: string; name: string; place: number; points: number; character: string | null };

export type OnlineState = {
  turn_started_at: string;
  turn_ends_at: string | null; // null = sem limite de tempo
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
  feed?: FeedItem[];
  history: ({ kind: "q"; text: string; at: string; s: number; n: number; t: number }
          | { kind: "g"; text: string; at: string; status: "pending" | "correct" | "wrong" })[];
};

// relógio da vez, corrigido pela diferença entre o relógio do servidor e o do aparelho
export function useCountdown(st: OnlineState | null) {
  const [now, setNow] = useState(() => Date.now());
  const [skew, setSkew] = useState(0);
  useEffect(() => { if (st) setSkew(new Date(st.server_now).getTime() - Date.now()); }, [st?.server_now]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 250); return () => clearInterval(t); }, []);
  if (!st || !st.turn_ends_at) return { left: null as number | null, frac: 1 };
  const end = new Date(st.turn_ends_at).getTime();
  const total = end - new Date(st.turn_started_at).getTime();
  const left = Math.max(0, end - (now + skew));
  return { left, frac: total > 0 ? left / total : 0 };
}

export const fmt = (ms: number) => { const s = Math.ceil(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

export function Clock({ st }: { st: OnlineState }) {
  const { left } = useCountdown(st);
  if (left === null) return <span className="clock" title="Sem limite de tempo">∞</span>;
  return <span className={`clock ${left < 15000 ? "low" : ""}`} aria-label="Tempo restante">{fmt(left)}</span>;
}
