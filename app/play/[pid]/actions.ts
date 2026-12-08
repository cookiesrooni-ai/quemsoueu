"use server";

import { cookies } from "next/headers";
import { createServiceClient } from "@/lib/supabase/service";
import { playerCookieName, UUID_RE } from "@/lib/player-session";
import { friendlyError, type ActionResult } from "@/lib/errors";

/** O jogador da vez passa a vez para o próximo (validado no banco). */
export async function passTurnAction(pid: string): Promise<ActionResult<null>> {
  if (!UUID_RE.test(pid)) return { ok: false, error: "Sessão inválida" };
  const secret = (await cookies()).get(playerCookieName(pid))?.value;
  if (!secret) return { ok: false, error: "Sessão inválida" };
  const { error } = await createServiceClient().rpc("player_next_turn", { p_participant: pid, p_secret: secret });
  if (error) return { ok: false, error: friendlyError(error) };
  return { ok: true, data: null };
}
