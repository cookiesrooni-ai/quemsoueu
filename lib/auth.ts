import "server-only";
import { redirect } from "next/navigation";
import { createHostClient } from "@/lib/supabase/server";

export async function getHost() {
  const supabase = await createHostClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { supabase, user: null, isHost: false } as const;
  const { data } = await supabase.rpc("admin_whoami");
  return { supabase, user, isHost: Boolean((data as { is_host?: boolean } | null)?.is_host) } as const;
}

/** Para páginas: redireciona se não for host. */
export async function requireHostPage() {
  const h = await getHost();
  if (!h.user) redirect("/login");
  if (!h.isHost) redirect("/login?erro=nao-host");
  return h;
}
