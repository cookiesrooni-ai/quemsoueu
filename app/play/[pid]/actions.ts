"use server";

import { cookies } from "next/headers";
import { createServiceClient } from "@/lib/supabase/service";
import { playerCookieName, UUID_RE } from "@/lib/player-session";
import { friendlyError, type ActionResult } from "@/lib/errors";

// Ações do modo ONLINE. O segredo da sessão fica no cookie httpOnly e cada
// função confere, DENTRO do banco, a sessão, a vez e as regras.
type Op =
  | { kind: "ask"; text: string }
  | { kind: "guess"; text: string }
  | { kind: "answer"; question: string; answer: "s" | "n" | "t" }
  | { kind: "vote"; guess: string; vote: boolean }
  | { kind: "pass" };

export async function onlineAction(pid: string, op: Op): Promise<ActionResult<null>> {
  if (!UUID_RE.test(pid)) return { ok: false, error: "Sessão inválida" };
  const secret = (await cookies()).get(playerCookieName(pid))?.value;
  if (!secret) return { ok: false, error: "Sessão inválida. Abra seu link novamente." };
  const base = { p_participant: pid, p_secret: secret };
  const call =
    op.kind === "ask" ? ["player_ask", { ...base, p_text: String(op.text ?? "").slice(0, 200) }] :
    op.kind === "guess" ? ["player_guess", { ...base, p_text: String(op.text ?? "").slice(0, 200) }] :
    op.kind === "answer" && UUID_RE.test(op.question) ? ["player_answer", { ...base, p_question: op.question, p_answer: op.answer }] :
    op.kind === "vote" && UUID_RE.test(op.guess) ? ["player_vote_guess", { ...base, p_guess: op.guess, p_vote: !!op.vote }] :
    op.kind === "pass" ? ["player_online_pass", base] : null;
  if (!call) return { ok: false, error: "Operação inválida" };
  try {
    const { error } = await createServiceClient().rpc(call[0] as string, call[1] as Record<string, unknown>);
    if (error) return { ok: false, error: friendlyError(error) };
    return { ok: true, data: null };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}
