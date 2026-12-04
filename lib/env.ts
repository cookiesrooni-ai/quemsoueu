import "server-only";

function req(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Variável de ambiente ausente: ${name}`);
  return v;
}

export const env = {
  get supabaseUrl() { return req("SUPABASE_URL"); },
  get anonKey() { return req("SUPABASE_ANON_KEY"); },
  get serviceKey() { return req("SUPABASE_SERVICE_ROLE_KEY"); },
};
