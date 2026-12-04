import "server-only";
import { createClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";

/**
 * Cliente com a chave service_role. Usado SOMENTE no servidor e SOMENTE para
 * chamar as funções player_* e srv_*. Nunca lê a tabela de atribuições
 * diretamente: a única leitura de identidades é player_view(), que exclui
 * o próprio participante.
 */
export function createServiceClient() {
  return createClient(env.supabaseUrl, env.serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
