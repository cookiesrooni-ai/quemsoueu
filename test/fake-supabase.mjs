// Emulador MÍNIMO da API do Supabase para testes locais de ponta a ponta:
//   * /auth/v1/token (password, refresh_token), /auth/v1/user, /auth/v1/logout  (GoTrue)
//   * /rest/v1/rpc/<função>                                                       (PostgREST)
// As RPCs são executadas exatamente como o PostgREST faz: conexão como
// "authenticator", SET LOCAL ROLE <role do JWT> e request.jwt.claims.
// Não use em produção.
import http from "node:http";
import crypto from "node:crypto";
import pg from "pg";

const PORT = Number(process.env.FAKE_SUPABASE_PORT ?? 54321);
export const JWT_SECRET = "test-secret-test-secret-test-secret-123";
const pool = new pg.Pool({ host: "127.0.0.1", user: "authenticator", password: "authenticator", database: process.env.TEST_DB ?? "qse" });

const b64u = (b) => Buffer.from(b).toString("base64url");
export function signJwt(payload) {
  const h = b64u(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const p = b64u(JSON.stringify(payload));
  const s = crypto.createHmac("sha256", JWT_SECRET).update(`${h}.${p}`).digest("base64url");
  return `${h}.${p}.${s}`;
}
function verifyJwt(token) {
  const [h, p, s] = String(token).split(".");
  if (!h || !p || !s) return null;
  const exp = crypto.createHmac("sha256", JWT_SECRET).update(`${h}.${p}`).digest("base64url");
  if (exp.length !== s.length || !crypto.timingSafeEqual(Buffer.from(exp), Buffer.from(s))) return null;
  const payload = JSON.parse(Buffer.from(p, "base64url").toString());
  if (payload.exp && payload.exp < Date.now() / 1000) return null;
  return payload;
}

export const ANON_KEY = signJwt({ role: "anon", iss: "fake" });
export const SERVICE_KEY = signJwt({ role: "service_role", iss: "fake" });

// usuários do Auth (id, email, senha)
const USERS = [
  { id: "11111111-1111-1111-1111-111111111111", email: "host@teste.com", password: "senha-do-host" },
  { id: "22222222-2222-2222-2222-222222222222", email: "intruso@teste.com", password: "senha-intruso" },
];
const refreshTokens = new Map();

function userObj(u) {
  return { id: u.id, aud: "authenticated", role: "authenticated", email: u.email, app_metadata: { provider: "email" },
    user_metadata: {}, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" };
}
function session(u) {
  const now = Math.floor(Date.now() / 1000);
  const access_token = signJwt({ sub: u.id, role: "authenticated", aud: "authenticated", email: u.email, exp: now + 3600, iat: now });
  const refresh_token = crypto.randomBytes(16).toString("hex");
  refreshTokens.set(refresh_token, u);
  return { access_token, token_type: "bearer", expires_in: 3600, expires_at: now + 3600, refresh_token, user: userObj(u) };
}

const argCache = new Map();
async function fnArgs(name) {
  if (argCache.has(name)) return argCache.get(name);
  const r = await pool.query(
    "select pg_get_function_identity_arguments(p.oid) a from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=$1",
    [name]);
  if (!r.rows.length) return null;
  const args = r.rows[0].a ? r.rows[0].a.split(", ").map((s) => { const i = s.indexOf(" "); return { name: s.slice(0, i), type: s.slice(i + 1) }; }) : [];
  argCache.set(name, args);
  return args;
}

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(body === undefined ? "" : JSON.stringify(body));
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const s = Buffer.concat(chunks).toString();
  return s ? JSON.parse(s) : {};
}

async function rpc(req, res, name) {
  const auth = (req.headers.authorization ?? "").replace(/^Bearer /i, "") || req.headers.apikey;
  const claims = verifyJwt(auth);
  if (!claims) return send(res, 401, { code: "PGRST301", message: "JWT inválido" });
  const role = claims.role;
  if (!["anon", "authenticated", "service_role"].includes(role)) return send(res, 401, { message: "role inválido" });
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) return send(res, 404, { message: "função inexistente" });
  const args = await fnArgs(name);
  if (!args) return send(res, 404, { code: "PGRST202", message: `Could not find the function public.${name}` });
  const body = await readBody(req);
  const used = args.filter((a) => a.name in body);
  const extra = Object.keys(body).filter((k) => !args.some((a) => a.name === k));
  if (extra.length) return send(res, 404, { code: "PGRST202", message: `parâmetros desconhecidos: ${extra.join(",")}` });
  const sql = `select to_jsonb(public.${name}(${used.map((a, i) => `${a.name} => $${i + 1}::${a.type}`).join(", ")})) as r`;
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query(`set local role ${role}`);
    await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
    const r = await c.query(sql, used.map((a) => (/^jsonb?$/.test(a.type) && body[a.name] !== null ? JSON.stringify(body[a.name]) : body[a.name])));
    await c.query("commit");
    send(res, 200, r.rows[0].r);
  } catch (e) {
    await c.query("rollback").catch(() => {});
    const status = e.code === "42501" ? (role === "anon" ? 401 : 403) : 400;
    send(res, status, { code: e.code, message: e.message, details: e.detail ?? null, hint: e.hint ?? null });
  } finally {
    c.release();
  }
}

export function startFakeSupabase() {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://x");
      const p = url.pathname;
      if (p.startsWith("/rest/v1/rpc/") && req.method === "POST") return await rpc(req, res, p.slice("/rest/v1/rpc/".length));
      if (p.startsWith("/rest/v1/")) {
        // acesso direto a tabelas (como o PostgREST permitiria): executa SELECT com o papel do JWT
        const auth = (req.headers.authorization ?? "").replace(/^Bearer /i, "") || req.headers.apikey;
        const claims = verifyJwt(auth);
        if (!claims) return send(res, 401, { message: "JWT inválido" });
        const table = p.slice("/rest/v1/".length);
        if (!/^[a-z_]+$/.test(table)) return send(res, 404, {});
        const c = await pool.connect();
        try {
          await c.query("begin");
          await c.query(`set local role ${claims.role}`);
          await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
          const r = await c.query(`select * from public.${table}`);
          await c.query("commit");
          return send(res, 200, r.rows);
        } catch (e) {
          await c.query("rollback").catch(() => {});
          return send(res, e.code === "42501" ? 401 : 400, { code: e.code, message: e.message });
        } finally { c.release(); }
      }
      if (p === "/auth/v1/token" && req.method === "POST") {
        const body = await readBody(req);
        const gt = url.searchParams.get("grant_type");
        if (gt === "password") {
          const u = USERS.find((x) => x.email === body.email && x.password === body.password);
          if (!u) return send(res, 400, { error: "invalid_grant", error_description: "Invalid login credentials", code: "invalid_credentials", msg: "Invalid login credentials" });
          return send(res, 200, session(u));
        }
        if (gt === "refresh_token") {
          const u = refreshTokens.get(body.refresh_token);
          if (!u) return send(res, 400, { error: "invalid_grant", code: "refresh_token_not_found" });
          return send(res, 200, session(u));
        }
        return send(res, 400, { error: "unsupported_grant_type" });
      }
      if (p === "/auth/v1/user" && req.method === "GET") {
        const claims = verifyJwt((req.headers.authorization ?? "").replace(/^Bearer /i, ""));
        const u = claims && USERS.find((x) => x.id === claims.sub);
        if (!u) return send(res, 401, { code: "bad_jwt", message: "invalid JWT" });
        return send(res, 200, userObj(u));
      }
      if (p === "/auth/v1/logout") { res.writeHead(204); return res.end(); }
      send(res, 404, { message: `não emulado: ${req.method} ${p}` });
    } catch (e) {
      send(res, 500, { message: String(e) });
    }
  });
  return new Promise((resolve) => server.listen(PORT, () => resolve(server)));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await startFakeSupabase();
  console.log(`fake supabase em http://127.0.0.1:${PORT}`);
  console.log(`SUPABASE_ANON_KEY=${ANON_KEY}`);
  console.log(`SUPABASE_SERVICE_ROLE_KEY=${SERVICE_KEY}`);
}
