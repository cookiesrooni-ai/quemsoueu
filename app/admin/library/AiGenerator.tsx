"use client";

import { useRef, useState } from "react";
import type { Cat } from "./LibraryClient";

const SIZES = [50, 100, 200, 500];
const BATCH = 100;

async function call(body: unknown) {
  const res = await fetch("/api/admin/ai", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erro ${res.status}`);
  return data;
}

export default function AiGenerator({ category, onDone }: { category: Cat; onDone: () => void }) {
  const [size, setSize] = useState(100);
  const [mode, setMode] = useState<"review" | "surprise">("surprise");
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState<string[] | null>(null);
  const [editIdx, setEditIdx] = useState<number | null>(null);
  const cancel = useRef(false);

  async function generate() {
    setRunning(true); setError(null); setStatus(null); setProgress(0); setReview(mode === "review" ? [] : null);
    cancel.current = false;
    let got = 0, dupes = 0, emptyRounds = 0;
    const pending: string[] = [];
    const maxCalls = Math.ceil(size / BATCH) + 3;
    try {
      for (let i = 0; i < maxCalls && got < size && !cancel.current; i++) {
        const count = Math.min(BATCH, size - got);
        setStatus(`Gerando lote ${i + 1}…`);
        if (mode === "surprise") {
          const r = await call({ action: "generate", mode, categoryId: category.id, count });
          got += r.inserted; dupes += r.duplicates;
          if (r.inserted === 0) emptyRounds++; else emptyRounds = 0;
        } else {
          const r = await call({ action: "generate", mode, categoryId: category.id, count, pending });
          const fresh: string[] = r.names.slice(0, size - got);
          pending.push(...fresh);
          got += fresh.length; dupes += r.removed_duplicates;
          setReview([...pending]);
          if (fresh.length === 0) emptyRounds++; else emptyRounds = 0;
        }
        setProgress(Math.min(100, Math.round((got / size) * 100)));
        if (emptyRounds >= 2) break; // a IA não está encontrando nomes novos
      }
      if (mode === "surprise") {
        setStatus(`🎁 ${got} personagens surpresa adicionados à biblioteca${dupes ? ` (${dupes} duplicados descartados)` : ""}. Os nomes não foram exibidos.`);
        onDone();
      } else {
        setStatus(`${got} nomes gerados${dupes ? ` (${dupes} duplicados descartados)` : ""}. Revise e aprove abaixo.`);
      }
      if (got < size && !cancel.current) setError(`A IA encontrou apenas ${got} nomes novos para esta categoria.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Falha na geração");
      if (mode === "surprise" && got > 0) onDone();
    } finally {
      setRunning(false);
    }
  }

  async function approve() {
    if (!review?.length) return;
    setRunning(true); setError(null);
    try {
      let inserted = 0, duplicates = 0;
      for (let i = 0; i < review.length; i += 1000) {
        const r = await call({ action: "save", categoryId: category.id, names: review.slice(i, i + 1000) });
        inserted += r.inserted; duplicates += r.duplicates;
      }
      setStatus(`${inserted} personagens adicionados${duplicates ? ` · ${duplicates} já existiam` : ""}.`);
      setReview(null);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Falha ao salvar");
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="stack ai">
      <p className="muted small-text">
        A IA sugere nomes conhecidos para <strong>{category.name}</strong>, misturando brasileiros e internacionais de várias épocas,
        sem repetir o que já está na biblioteca. Os nomes vêm do conhecimento do modelo — <strong>não são pesquisados nem verificados
        na internet</strong>.
      </p>
      <div className="row wrap">
        <div className="segmented">
          {SIZES.map((s) => (
            <label key={s} className={size === s ? "on" : ""}>
              <input type="radio" name="size" checked={size === s} onChange={() => setSize(s)} disabled={running} />{s}
            </label>
          ))}
        </div>
      </div>
      <div className="mode-cards">
        <label className={`mode-card ${mode === "surprise" ? "on" : ""}`}>
          <input type="radio" name="aimode" checked={mode === "surprise"} onChange={() => setMode("surprise")} disabled={running} />
          <strong>🎁 Surpresa</strong>
          <span>Salva direto, sem mostrar os nomes. Ideal se você também vai jogar.</span>
        </label>
        <label className={`mode-card ${mode === "review" ? "on" : ""}`}>
          <input type="radio" name="aimode" checked={mode === "review"} onChange={() => setMode("review")} disabled={running} />
          <strong>👀 Revisão</strong>
          <span>Mostra a lista para você editar, remover e aprovar.</span>
        </label>
      </div>
      <div className="row">
        <button className="btn primary" onClick={generate} disabled={running}>{running ? "Gerando…" : `Gerar ${size} personagens`}</button>
        {running && <button className="btn ghost" onClick={() => { cancel.current = true; }}>Parar</button>}
      </div>
      {(running || progress > 0) && <div className="progress"><div style={{ width: `${progress}%` }} /></div>}
      {status && <p className="success">{status}</p>}
      {error && <p className="error">{error}</p>}

      {review && review.length > 0 && (
        <div className="stack">
          <div className="row between">
            <h3>Revisão ({review.length})</h3>
            <div className="row">
              <button className="btn ghost" onClick={() => setReview(null)} disabled={running}>Descartar tudo</button>
              <button className="btn primary" onClick={approve} disabled={running}>Aprovar e salvar</button>
            </div>
          </div>
          <ul className="review-list">
            {review.map((n, i) => (
              <li key={i}>
                {editIdx === i ? (
                  <input autoFocus defaultValue={n} maxLength={120}
                    onBlur={(e) => { const v = e.target.value.trim(); setReview(review.map((x, j) => (j === i ? v : x)).filter(Boolean)); setEditIdx(null); }}
                    onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
                ) : (
                  <span onClick={() => setEditIdx(i)} title="Clique para editar">{n}</span>
                )}
                <button className="x" aria-label={`Remover ${n}`} onClick={() => setReview(review.filter((_, j) => j !== i))}>×</button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
