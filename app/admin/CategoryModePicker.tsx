"use client";

import { useState } from "react";

type Cat = { id: string; name: string; active: boolean; active_count: number };

export default function CategoryModePicker({
  categories, initialMode = "all", initialSelected = [], disabled = false,
  onChange,
}: {
  categories: Cat[];
  initialMode?: string;
  initialSelected?: string[];
  disabled?: boolean;
  onChange?: (mode: string, selected: string[]) => void;
}) {
  const [mode, setMode] = useState(initialMode);
  const [selected, setSelected] = useState<string[]>(initialSelected);
  const update = (m: string, s: string[]) => { setMode(m); setSelected(s); onChange?.(m, s); };

  return (
    <fieldset className="field" disabled={disabled}>
      <span>Categorias do sorteio</span>
      <div className="segmented">
        {[
          ["all", "Todas"],
          ["selected", "Selecionadas"],
          ["random", "Aleatória"],
        ].map(([v, label]) => (
          <label key={v} className={mode === v ? "on" : ""}>
            <input type="radio" name="mode" value={v} checked={mode === v} onChange={() => update(v, selected)} />
            {label}
          </label>
        ))}
      </div>
      <p className="muted small-text">
        {mode === "all" && "Todos os personagens ativos de todas as categorias ativas — inclusive categorias criadas depois."}
        {mode === "selected" && "Escolha uma ou mais categorias para formar o conjunto do sorteio."}
        {mode === "random" && "No sorteio, o sistema escolhe uma categoria ativa (com personagens suficientes) para a partida inteira."}
      </p>
      {mode === "selected" && (
        <div className="chips">
          {categories.map((c) => {
            const on = selected.includes(c.id);
            return (
              <label key={c.id} className={`chip ${on ? "on" : ""} ${!c.active ? "off" : ""}`}>
                <input
                  type="checkbox" name="categories" value={c.id} checked={on}
                  onChange={() => update(mode, on ? selected.filter((x) => x !== c.id) : [...selected, c.id])}
                />
                {c.name} <small>{c.active ? c.active_count : "inativa"}</small>
              </label>
            );
          })}
        </div>
      )}
    </fieldset>
  );
}
