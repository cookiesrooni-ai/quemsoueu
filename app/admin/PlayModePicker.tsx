"use client";

import { useState } from "react";

export const TURN_OPTIONS = [45, 60, 90, 120, 180, 0]; // 0 = sem limite
export const fmtSecs = (s: number) => !s ? "Sem limite" : (s % 60 ? `${Math.floor(s / 60) ? `${Math.floor(s / 60)}min` : ""}${s % 60}s` : `${s / 60}min`);

// Offline (todos juntos, como sempre foi) ou Online (cada um no seu celular, vez com tempo)
export default function PlayModePicker({ initialMode = "offline", initialSeconds = 90, onChange }: {
  initialMode?: "offline" | "online"; initialSeconds?: number;
  onChange?: (mode: "offline" | "online", seconds: number) => void;
}) {
  const [mode, setMode] = useState(initialMode);
  const [secs, setSecs] = useState(initialSeconds);
  const set = (m: "offline" | "online", s: number) => { setMode(m); setSecs(s); onChange?.(m, s); };
  const opts = TURN_OPTIONS.includes(secs) ? TURN_OPTIONS : [...TURN_OPTIONS.filter(Boolean), secs].sort((a, b) => a - b).concat(0);
  return (
    <div className="stack">
      <span className="muted small-text" style={{ fontWeight: 700 }}>Modo de jogo</span>
      <div className="mode-cards" role="radiogroup" aria-label="Modo de jogo">
        <label className={`mode-card ${mode === "offline" ? "on" : ""}`}>
          <input type="radio" name="play_mode" value="offline" checked={mode === "offline"} onChange={() => set("offline", secs)} />
          <b>🏠 Offline</b>
          <span>Todos juntos no mesmo lugar. Perguntas em voz alta, o host marca quem acertou.</span>
        </label>
        <label className={`mode-card ${mode === "online" ? "on" : ""}`}>
          <input type="radio" name="play_mode" value="online" checked={mode === "online"} onChange={() => set("online", secs)} />
          <b>🌐 Online</b>
          <span>Cada um no seu celular, à distância. Perguntas e respostas pelo app, palpite conferido pelo jogo.</span>
        </label>
      </div>
      {mode === "online" && (
        <label className="field"><span>Tempo de cada vez</span>
          <select name="turn_seconds" value={secs} onChange={(e) => set(mode, Number(e.target.value))}>
            {opts.map((s) => <option key={s} value={s}>{fmtSecs(s)}</option>)}
          </select>
        </label>
      )}
    </div>
  );
}
