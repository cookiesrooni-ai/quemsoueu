"use client";

import { useState } from "react";

function initials(name: string) {
  const parts = name.replace(/\(.*?\)/g, "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return ((parts[0][0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

/** Foto do personagem; sem foto (ou se falhar), mostra as iniciais. */
export default function Avatar({ name, url, size = 56, color }: { name: string; url?: string | null; size?: number; color?: string }) {
  const [failed, setFailed] = useState(false);
  const style = { width: size, height: size, fontSize: Math.round(size * 0.38), ["--c" as string]: color };
  if (url && !failed) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img className="avatar" src={url} alt={name} style={style} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />;
  }
  return <span className="avatar initials" style={style} aria-hidden>{initials(name)}</span>;
}
