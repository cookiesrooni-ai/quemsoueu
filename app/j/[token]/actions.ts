"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createServiceClient } from "@/lib/supabase/service";
import { playerCookieName } from "@/lib/player-session";

// Vincula o link a ESTE aparelho (uso único) e grava o segredo de sessão
// num cookie httpOnly. Feito por POST (botão) para que pré-visualizações de
// link (WhatsApp etc.) não "gastem" o link.
export async function claimAction(formData: FormData) {
  const token = String(formData.get("token") ?? "");
  const svc = createServiceClient();
  const { data, error } = await svc.rpc("player_claim", { p_token: token });
  if (error || !data) redirect(`/j/${encodeURIComponent(token)}?erro=1`);
  const { participant_id, session_secret } = data as { participant_id: string; session_secret: string };
  const jar = await cookies();
  jar.set(playerCookieName(participant_id), session_secret, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 60,
  });
  redirect(`/play/${participant_id}`);
}
