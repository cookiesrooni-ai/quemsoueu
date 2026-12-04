import "server-only";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import { env } from "@/lib/env";

/** Cliente Supabase com a sessão do HOST (JWT do usuário). Tudo passa por RPC com checagem is_host(). */
export async function createHostClient() {
  const cookieStore = await cookies();
  return createServerClient(env.supabaseUrl, env.anonKey, {
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll: (list) => {
        try {
          list.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
        } catch {
          // chamado de Server Component: o middleware cuida da renovação
        }
      },
    },
  });
}
