// Teste de ponta a ponta + ataques de manipulação de requisições.
// Sobe: Postgres local (já instalado) + emulador da API Supabase + `next start`.
// Uso:  npm run build && node test/e2e.mjs
import { spawn, execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs";
import pg from "pg";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright"); // Playwright instalado globalmente
import { startFakeAnthropic, generated as aiGenerated } from "./fake-anthropic.mjs";
import { startFakeWiki, photoUrl, sparqlCalls, commonsCalls } from "./fake-wiki.mjs";
import { startFakeSupabase, ANON_KEY, SERVICE_KEY, signJwt } from "./fake-supabase.mjs";

const APP = "http://127.0.0.1:3100";
const SUPA = "http://127.0.0.1:54321";
const SHOTS = process.env.SHOTS_DIR ?? "test-results";
fs.mkdirSync(SHOTS, { recursive: true });
const HOST_ID = "11111111-1111-1111-1111-111111111111";

const log = (...a) => console.log("•", ...a);
// nome aparece como valor (texto de elemento ou string JSON/RSC)? Evita falsos positivos de nomes curtos.
const esc = (n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const contains = (text, name) => new RegExp(`(>\\s*${esc(name)}\\s*<)|("${esc(name)}")|(\\\\"${esc(name)}\\\\")`).test(text);
let passed = 0;
async function check(name, fn) { await fn(); passed++; console.log(`  ✓ ${name}`); }

execFileSync("bash", ["test/reset-db.sh"], { stdio: "inherit" });
const db = new pg.Pool({ host: "127.0.0.1", user: "postgres", password: "postgres", database: process.env.TEST_DB ?? "qse" });
await db.query("insert into auth.users(id,email) values ($1,'host@teste.com') on conflict do nothing", [HOST_ID]);
await db.query("insert into public.hosts(user_id) values ($1)", [HOST_ID]);

const fake = await startFakeSupabase();
const fakeAi = await startFakeAnthropic(54322);
const fakeWiki = await startFakeWiki(54323);
const next = spawn("npx", ["next", "start", "-p", "3100", "-H", "127.0.0.1"], {
  env: { ...process.env, SUPABASE_URL: SUPA, SUPABASE_ANON_KEY: ANON_KEY, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY, NEXT_TELEMETRY_DISABLED: "1",
    ANTHROPIC_API_KEY: "sk-ant-fake", ANTHROPIC_BASE_URL: "http://127.0.0.1:54322",
    WIKI_API_BASE: "http://127.0.0.1:54323", WIKIDATA_SPARQL: "http://127.0.0.1:54323/sparql" },
  stdio: ["ignore", "pipe", "pipe"],
});
let nextLog = "";
next.stdout.on("data", (d) => (nextLog += d));
next.stderr.on("data", (d) => (nextLog += d));
for (let i = 0; i < 60; i++) {
  try { if ((await fetch(APP)).ok) break; } catch {}
  await new Promise((r) => setTimeout(r, 500));
}

const browser = await chromium.launch();
const cleanup = async () => { await browser.close(); next.kill(); fake.close(); fakeAi.close(); fakeWiki.close(); await db.end(); };

/** contexto que grava TODAS as respostas recebidas pelo navegador */
async function recordingContext(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, ...opts });
  const bodies = [];
  // documentos, fetch/XHR e payloads RSC (bundles JS/CSS são estáticos e não contêm dados do banco)
  ctx.on("response", async (r) => {
    if (!["document", "fetch", "xhr"].includes(r.request().resourceType())) return;
    try { bodies.push(await r.text()); } catch {}
  });
  return { ctx, bodies, all: () => bodies.join("\n") };
}

try {
  // ------------------------------------------------------------------ host
  const H = await recordingContext({ viewport: { width: 1280, height: 900 } });
  await H.ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: APP });
  const hp = await H.ctx.newPage();
  hp.on("dialog", (d) => d.accept());

  await check("página inicial sem login não mostra a biblioteca", async () => {
    await hp.goto(APP);
    await hp.screenshot({ path: `${SHOTS}/01-inicio.png` });
    assert.equal(await hp.getByRole("link", { name: "Biblioteca" }).count(), 0);
    await hp.goto(`${APP}/admin/library`);
    assert.match(hp.url(), /\/login/);
  });

  await check("usuário que não é host é barrado", async () => {
    const c = await browser.newContext();
    const p = await c.newPage();
    await p.goto(`${APP}/login`);
    await p.fill("input[name=email]", "intruso@teste.com");
    await p.fill("input[name=password]", "senha-intruso");
    await p.click("button:has-text('Entrar')");
    await p.waitForURL(/login/);
    await p.getByText("não está cadastrada como host").waitFor();
    await c.close();
  });

  await check("host faz login", async () => {
    await hp.goto(`${APP}/login`);
    await hp.fill("input[name=email]", "host@teste.com");
    await hp.fill("input[name=password]", "senha-do-host");
    await hp.click("button:has-text('Entrar')");
    await hp.waitForURL(`${APP}/admin`);
  });

  await check("biblioteca abre e esconde nomes do modo surpresa", async () => {
    await hp.goto(`${APP}/admin/library`);
    await hp.getByText("personagens surpresa").first().waitFor();
    await hp.screenshot({ path: `${SHOTS}/02-biblioteca.png`, fullPage: false });
    // cadastro manual + importação + busca
    await hp.getByRole("button", { name: "+ Nova" }).click();
    await hp.locator("form.box input").first().fill("Amigos");
    await hp.getByRole("button", { name: "Salvar" }).click();
    await hp.getByText("Categoria salva").waitFor();
    await hp.getByRole("button", { name: "Importar lista" }).click();
    await hp.fill("textarea", "Tio Zé\ntio ze\nVó Maria\nPrimo Léo");
    await hp.getByRole("button", { name: "Importar", exact: true }).click();
    await hp.getByText("3 adicionados · 1 duplicados").waitFor();
    await hp.getByRole("button", { name: "Personagens", exact: true }).click();
    await hp.getByText("Vó Maria").waitFor();
    await hp.screenshot({ path: `${SHOTS}/03-biblioteca-categoria.png` });
    // busca automática de fotos ao abrir a biblioteca (inclusive surpresa, sem nomes no navegador)
    await hp.getByText(/Fotos: \d+ verificados/).waitFor({ timeout: 60000 });
    // (a categoria "Amigos" foi criada depois que a busca começou)
    const left = (await db.query(`select count(*)::int n from characters c join categories k on k.id=c.category_id
                                  where c.image_checked_at is null and k.name <> 'Amigos'`)).rows[0].n;
    assert.equal(left, 0, "busca automática não verificou tudo");
  });

  const hidden = (await db.query("select name from characters where hidden")).rows.map((r) => r.name);
  await check("nenhum nome surpresa chegou ao navegador do host", async () => {
    const all = H.all();
    const leaked = hidden.filter((n) => contains(all, n));
    assert.deepEqual(leaked, []);
  });

  await check("IA modo SURPRESA: 50 nomes salvos sem chegar ao navegador", async () => {
    await hp.getByRole("button", { name: /Gerar com IA/ }).click();
    await hp.locator(".ai .segmented label", { hasText: /^50$/ }).click();
    await hp.getByRole("button", { name: "Gerar 50 personagens" }).click();
    await hp.getByText("50 personagens surpresa adicionados").waitFor({ timeout: 20000 });
    await hp.screenshot({ path: `${SHOTS}/03b-ia-surpresa.png` });
    const seen = H.all() + (await hp.content());
    const leaked = aiGenerated.filter((n) => contains(seen, n));
    assert.deepEqual(leaked, []);
    const r = await db.query("select count(*)::int n from characters where source='ai' and hidden");
    assert.equal(r.rows[0].n, 50);
  });
  await check("IA modo REVISÃO: lista editável, remove 1 e aprova", async () => {
    await hp.locator("label.mode-card", { hasText: "Revisão" }).click();
    await hp.getByRole("button", { name: "Gerar 50 personagens" }).click();
    await hp.getByText("Revise e aprove abaixo").waitFor({ timeout: 20000 });
    assert.equal(await hp.locator(".review-list li").count(), 50);
    assert.equal(await hp.locator(".review-list li", { hasText: /^Tio Zé/ }).count(), 0); // duplicado descartado no servidor
    await hp.locator(".review-list li").first().getByRole("button").click();
    await hp.screenshot({ path: `${SHOTS}/03c-ia-revisao.png` });
    await hp.getByRole("button", { name: "Aprovar e salvar" }).click();
    await hp.getByText("49 personagens adicionados").waitFor();
    const r = await db.query("select count(*)::int n from characters where source='ai' and not hidden");
    assert.equal(r.rows[0].n, 49);
  });

  // ------------------------------------------------------------------ sala
  let roomUrl;
  await check("host cria sala e adiciona participantes (inclusive ele mesmo)", async () => {
    await hp.goto(`${APP}/admin`);
    await hp.fill("input[name=name]", "Festa de Teste");
    await hp.click("button:has-text('Criar sala')");
    await hp.waitForURL(/\/admin\/rooms\//);
    roomUrl = hp.url();
    for (const n of ["Host", "Ana", "Bruno", "Carla"]) {
      await hp.fill("input[placeholder='Nome do participante']", n);
      await hp.click("button:has-text('Adicionar')");
      await hp.locator(".people strong", { hasText: n }).waitFor();
    }
  });

  await check("host define a ordem: Carla sobe para 1º", async () => {
    for (let i = 0; i < 3; i++) {
      const li = hp.locator(".people li", { hasText: "Carla" });
      await li.getByRole("button", { name: "Subir Carla" }).click();
      await hp.waitForTimeout(300);
    }
    await hp.waitForFunction(() => document.querySelector(".people li strong")?.textContent === "Carla");
    const order = (await db.query("select name from participants order by position")).rows.map((r) => r.name);
    assert.deepEqual(order, ["Carla", "Host", "Ana", "Bruno"]);
  });

  const links = {};
  for (const [i, n] of ["Carla", "Host", "Ana", "Bruno"].entries()) {
    await hp.locator(".people li").nth(i).getByRole("button", { name: "Copiar link" }).click();
    links[n] = await hp.evaluate(() => navigator.clipboard.readText());
  }
  await check("links individuais com token aleatório de 256 bits", async () => {
    for (const l of Object.values(links)) assert.match(l, /\/j\/[A-Za-z0-9_-]{43}$/);
  });
  await hp.screenshot({ path: `${SHOTS}/04-sala-lobby.png` });

  // ------------------------------------------------------------------ jogadores
  const players = {};
  for (const n of ["Carla", "Host", "Ana", "Bruno"]) {
    const R = await recordingContext();
    const p = await R.ctx.newPage();
    await p.goto(links[n]);
    if (n === "Ana") await p.screenshot({ path: `${SHOTS}/05-convite.png` });
    await p.click("button:has-text('Entrar no jogo')");
    await p.waitForURL(/\/play\//);
    players[n] = { ...R, page: p, id: p.url().split("/play/")[1] };
  }
  await check("jogador vê lobby aguardando sorteio", async () => {
    await players.Ana.page.getByText("aguardando sorteio").first().waitFor();
  });

  await check("link já usado não abre em outro aparelho", async () => {
    const c = await browser.newContext();
    const p = await c.newPage();
    await p.goto(links.Ana);
    await p.getByText("Link já utilizado").waitFor();
    await c.close();
  });

  const drawMark = H.bodies.length; // daqui em diante, nada do painel pode conter personagens sorteados
  const sinceDraw = () => H.bodies.slice(drawMark).join("\n");
  await check("host inicia o sorteio", async () => {
    await hp.goto(roomUrl);
    await hp.getByRole("button", { name: /Iniciar sorteio/ }).click();
    await hp.getByText("Sorteio realizado").waitFor();
    await hp.screenshot({ path: `${SHOTS}/06-sala-em-andamento.png` });
  });

  const assigned = Object.fromEntries((await db.query(
    "select a.participant_id, c.name from assignments a join characters c on c.id=a.character_id")).rows.map((r) => [r.participant_id, r.name]));
  log("sorteio:", Object.entries(players).map(([n, p]) => `${n}=${assigned[p.id]}`).join(", "));

  for (const [n, P] of Object.entries(players)) {
    await check(`${n} vê os outros e NÃO recebe a própria identidade (HTML, RSC, respostas)`, async () => {
      await P.page.getByRole("button", { name: /Atualizar/ }).click();
      const others = Object.entries(players).filter(([m]) => m !== n);
      for (const [, o] of others) await P.page.locator(".cards").getByText(assigned[o.id], { exact: true }).waitFor();
      await P.page.reload();
      const html = await P.page.content();
      for (const [, o] of others) assert.ok(contains(html, assigned[o.id]));
      // controle positivo: o gravador captura de fato os personagens dos outros
      for (const [, o] of others) assert.ok(contains(P.all(), assigned[o.id]), "gravador não capturou respostas");
      const mine = assigned[P.id];
      assert.ok(!contains(html, mine), `HTML contém ${mine}`);
      assert.ok(!contains(P.all(), mine), `alguma resposta HTTP continha ${mine}`);
      const storage = await P.page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + document.cookie);
      assert.ok(!storage.includes(mine));
    });
  }
  await players.Ana.page.screenshot({ path: `${SHOTS}/07-jogador.png`, fullPage: true });

  await check("fotos: os outros têm foto e a PRÓPRIA foto nunca chega ao jogador", async () => {
    for (const [n, P] of Object.entries(players)) {
      await P.page.reload();
      const others = Object.entries(players).filter(([m]) => m !== n);
      for (const [, o] of others) {
        assert.ok(P.all().includes(photoUrl(assigned[o.id])), `${n} não recebeu a foto de ${assigned[o.id]}`);
      }
      assert.ok(!P.all().includes(photoUrl(assigned[P.id])), `${n} recebeu a própria foto`);
      assert.ok(!(await P.page.content()).includes(photoUrl(assigned[P.id])));
    }
    const stored = (await db.query("select count(*)::int n from characters where image_url like 'https://upload.wikimedia.org/fake/%'")).rows[0].n;
    assert.ok(stored >= 4);
    assert.ok(sparqlCalls.length > 0, "Wikidata não foi consultado");
    assert.ok(commonsCalls.length > 0, "Commons não foi consultado");
  });

  await check("vez: começa na Carla (nº 1), em destaque para todos", async () => {
    await players.Ana.page.locator(".spotlight .spot-name", { hasText: "Carla" }).waitFor();
    await players.Ana.page.locator(".spotlight .spot-character", { hasText: assigned[players.Carla.id] }).waitFor();
    assert.equal(await players.Ana.page.locator(".spot-number").textContent(), "1");
    await players.Ana.page.screenshot({ path: `${SHOTS}/07b-vez-de-outro.png`, fullPage: true });
    await players.Carla.page.getByText("É a sua vez!").waitFor();
    await players.Carla.page.screenshot({ path: `${SHOTS}/07c-sua-vez.png`, fullPage: true });
  });
  await check("anotações: na própria vez, pergunta sim/não fica salva só no aparelho", async () => {
    const pg = players.Carla.page;
    await pg.fill("input[aria-label='Nova pergunta']", "Sou jogador de tênis?");
    await pg.getByRole("button", { name: "✔ Sim" }).click();
    await pg.getByRole("button", { name: "+ Sou homem?" }).click();
    await pg.getByRole("button", { name: "✘ Não" }).click();
    await pg.locator(".qtable tbody tr").nth(1).getByRole("button", { name: /talvez/ }).click();
    await pg.fill("input[aria-label='Meu palpite']", "Federer");
    await pg.screenshot({ path: `${SHOTS}/07d-anotacoes.png`, fullPage: true });
    await pg.reload();
    await pg.locator(".qtable tbody tr").nth(1).locator(".dot.t.on").waitFor();
    assert.equal(await pg.locator(".qtable tbody tr").count(), 2);
    assert.equal(await pg.inputValue("input[aria-label='Meu palpite']"), "Federer");
    await pg.getByText("jogador de tênis").last().waitFor();
    assert.ok(!players.Carla.all().includes("Sou jogador de tênis"), "anotação foi enviada ao servidor");
  });
  await check("vez: \"Próximo\" avança só no próprio aparelho e sobrevive a recarregar", async () => {
    await players.Ana.page.getByRole("button", { name: /Próximo/ }).click();
    await players.Ana.page.locator(".spotlight .spot-name", { hasText: "Host" }).waitFor();
    assert.equal(await players.Ana.page.locator(".spot-number").textContent(), "2");
    await players.Ana.page.waitForTimeout(4500); // atualização automática não desfaz
    await players.Ana.page.reload();
    await players.Ana.page.locator(".spotlight .spot-name", { hasText: "Host" }).waitFor();
    // Bruno não clicou: continua na Carla
    await players.Bruno.page.locator(".spotlight .spot-name", { hasText: "Carla" }).waitFor();
    // tocar no cartão destaca o jogador
    await players.Bruno.page.locator(".cards li", { hasText: "Ana" }).click();
    await players.Bruno.page.locator(".spotlight .spot-name", { hasText: "Ana" }).waitFor();
    const r = await db.query("select turn_participant_id from rooms");
    assert.equal(r.rows[0].turn_participant_id, players.Carla.id);
  });
  await check("vez: na vez do próprio Host, o personagem dele continua oculto", async () => {
    await players.Host.page.getByRole("button", { name: /Próximo/ }).click();
    await players.Host.page.getByText("É a sua vez!").waitFor();
    assert.ok(!contains(await players.Host.page.content(), assigned[players.Host.id]));
  });

  const notesCount = (pg) => pg.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("qse_notes_"))
    .reduce((n, k) => n + (JSON.parse(localStorage.getItem(k)).qs?.length ?? 0), 0));
  await check("re-sorteio parcial: só a Ana troca, os outros mantêm", async () => {
    // Ana anota uma pergunta fora da vez
    await players.Ana.page.getByRole("button", { name: /Minhas perguntas/ }).click();
    await players.Ana.page.fill("input[aria-label='Nova pergunta']", "Sou cantora?");
    await players.Ana.page.getByRole("button", { name: "✘ Não" }).click();
    assert.equal(await notesCount(players.Ana.page), 1);
    const carlaNotes = await notesCount(players.Carla.page);
    assert.ok(carlaNotes > 0);
    await hp.goto(roomUrl);
    await hp.locator(".people li", { hasText: "Ana" }).getByRole("checkbox").check();
    await hp.getByRole("button", { name: /Sortear novamente \(1\)/ }).click();
    await hp.getByText("Novo personagem sorteado para: Ana").waitFor();
    await hp.screenshot({ path: `${SHOTS}/06b-sala-vez-resorteio.png` });
    const now = Object.fromEntries((await db.query(
      "select a.participant_id, c.name from assignments a join characters c on c.id=a.character_id")).rows.map((r) => [r.participant_id, r.name]));
    assert.notEqual(now[players.Ana.id], assigned[players.Ana.id]);
    for (const n of ["Carla", "Host", "Bruno"]) assert.equal(now[players[n].id], assigned[players[n].id]);
    assigned[players.Ana.id] = now[players.Ana.id];
    await players.Bruno.page.getByText(now[players.Ana.id], { exact: true }).first().waitFor({ timeout: 10000 });
    await players.Ana.page.reload();
    assert.ok(!contains(await players.Ana.page.content(), now[players.Ana.id]));
    assert.ok(!contains(players.Ana.all(), now[players.Ana.id]));
    assert.ok(!players.Ana.all().includes(photoUrl(now[players.Ana.id])));
    // personagem novo -> anotações da Ana zeram; as da Carla continuam
    await players.Ana.page.getByRole("button", { name: "📝 Minhas perguntas (0) ▼" }).waitFor({ timeout: 10000 });
    assert.equal(await notesCount(players.Ana.page), 0);
    await players.Carla.page.reload();
    assert.equal(await notesCount(players.Carla.page), carlaNotes);
  });

  await check("placar: host marca acertos, todos veem; só o vencedor vê o próprio personagem", async () => {
    await hp.goto(roomUrl);
    await hp.locator(".people li", { hasText: "Bruno" }).getByRole("button", { name: "🏆 Acertou!" }).click();
    await hp.getByText("🏆 Bruno acertou!").waitFor();
    await hp.locator(".people li", { hasText: "Carla" }).getByRole("button", { name: "🏆 Acertou!" }).click();
    await hp.locator(".people li", { hasText: "Carla" }).getByRole("button", { name: /Acertou · desfazer/ }).waitFor();
    await hp.screenshot({ path: `${SHOTS}/06c-sala-placar.png` });
    // Bruno (1º) vê o banner e o próprio personagem
    await players.Bruno.page.reload();
    await players.Bruno.page.getByText(`você era ${assigned[players.Bruno.id]}`).first().waitFor();
    await players.Bruno.page.screenshot({ path: `${SHOTS}/07e-placar-vencedor.png`, fullPage: true });
    // Ana (não acertou) vê o placar e as medalhas, mas não o próprio personagem
    await players.Ana.page.reload();
    await players.Ana.page.locator(".board .rk", { hasText: "Bruno" }).locator(".pts", { hasText: /^3pts$/ }).waitFor();
    await players.Ana.page.locator(".board .rk", { hasText: "Carla" }).locator(".pts", { hasText: /^2pts$/ }).waitFor();
    await players.Ana.page.screenshot({ path: `${SHOTS}/07f-placar-jogador.png`, fullPage: true });
    assert.ok(!contains(await players.Ana.page.content(), assigned[players.Ana.id]));
    assert.ok(!contains(players.Ana.all(), assigned[players.Ana.id]), "Ana recebeu o próprio personagem");
    const pts = (await db.query("select sum(points)::int s from room_wins")).rows[0].s;
    assert.equal(pts, 5);
  });

  await check("host passa a vez pelo painel → todos os aparelhos sincronizam", async () => {
    await hp.getByRole("button", { name: /Passar a vez/ }).click();
    await hp.locator(".people li", { hasText: "Host" }).locator(".turn-badge").waitFor();
    for (const n of ["Ana", "Bruno", "Carla"]) {
      await players[n].page.locator(".spotlight .spot-name", { hasText: "Host" }).waitFor({ timeout: 10000 });
    }
    for (const name of Object.values(assigned)) assert.ok(!sinceDraw().includes(photoUrl(name)), `painel recebeu a foto de ${name}`);
  });

  await check("o host (logado no painel) não recebeu nenhuma identidade", async () => {
    await hp.goto(roomUrl);
    await hp.waitForTimeout(500);
    const all = sinceDraw() + (await hp.content());
    for (const name of Object.values(assigned)) assert.ok(!all.includes(photoUrl(name)), `painel recebeu a foto de ${name}`);
    for (const name of Object.values(assigned)) assert.ok(!contains(all, name), `painel vazou ${name}`);
  });

  // ------------------------------------------------------------------ ataques
  const anaCookie = (await players.Ana.ctx.cookies()).find((c) => c.name.startsWith("qse_"));
  await check("ataque: cookie da Ana renomeado para o id do Host → negado", async () => {
    const r = await fetch(`${APP}/play/${players.Host.id}`, { headers: { cookie: `qse_${players.Host.id}=${anaCookie.value}` } });
    const t = await r.text();
    assert.match(t, /Acesso não encontrado/);
    assert.ok(!contains(t, assigned[players.Host.id]));
  });
  await check("ataque: token do link (já usado) como segredo de sessão → negado", async () => {
    const token = links.Host.split("/j/")[1];
    const t = await (await fetch(`${APP}/play/${players.Host.id}`, { headers: { cookie: `qse_${players.Host.id}=${token}` } })).text();
    assert.match(t, /Acesso não encontrado/);
  });
  await check("ataque: id de participante malformado / injeção → negado", async () => {
    for (const id of ["' or 1=1 --", "../admin", "00000000-0000-0000-0000-000000000000"]) {
      const t = await (await fetch(`${APP}/play/${encodeURIComponent(id)}`, { headers: { cookie: `qse_${id}=x` } })).text();
      assert.match(t, /Acesso não encontrado/);
    }
  });
  await check("ataque: API Supabase com a chave anon (pública) → tabelas e RPCs negadas", async () => {
    const h = { apikey: ANON_KEY, authorization: `Bearer ${ANON_KEY}`, "content-type": "application/json" };
    for (const t of ["assignments", "participants", "characters", "rooms"]) {
      const r = await fetch(`${SUPA}/rest/v1/${t}`, { headers: h });
      assert.equal(r.status, 401, t);
    }
    const r = await fetch(`${SUPA}/rest/v1/rpc/player_view`, { method: "POST", headers: h,
      body: JSON.stringify({ p_participant: players.Ana.id, p_secret: anaCookie.value }) });
    assert.equal(r.status, 401);
  });
  await check("ataque: host usa o próprio JWT na API Supabase → não lê atribuições nem player_view", async () => {
    const jwt = signJwt({ sub: HOST_ID, role: "authenticated", exp: Math.floor(Date.now() / 1000) + 600 });
    const h = { apikey: ANON_KEY, authorization: `Bearer ${jwt}`, "content-type": "application/json" };
    assert.equal((await fetch(`${SUPA}/rest/v1/assignments`, { headers: h })).status, 401);
    const hostCookie = (await players.Host.ctx.cookies()).find((c) => c.name.startsWith("qse_"));
    const r = await fetch(`${SUPA}/rest/v1/rpc/player_view`, { method: "POST", headers: h,
      body: JSON.stringify({ p_participant: players.Host.id, p_secret: hostCookie.value }) });
    assert.equal(r.status, 403);
    const room = await (await fetch(`${SUPA}/rest/v1/rpc/admin_get_room`, { method: "POST", headers: h,
      body: JSON.stringify({ p_room: roomUrl.split("/rooms/")[1] }) })).json();
    for (const name of Object.values(assigned)) assert.ok(!contains(JSON.stringify(room), name));
  });
  await check("ataque: passar a vez de outro jogador / rota de fotos sem login → negado", async () => {
    const r = await fetch(`${APP}/api/admin/images`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ categoryId: "00000000-0000-0000-0000-000000000000" }) });
    assert.equal(r.status, 403);
    const before = (await db.query("select turn_participant_id from rooms")).rows[0].turn_participant_id;
    const brunoCookie = (await players.Bruno.ctx.cookies()).find((c) => c.name.startsWith("qse_"));
    const h = { apikey: ANON_KEY, authorization: `Bearer ${ANON_KEY}`, "content-type": "application/json" };
    const x = await fetch(`${SUPA}/rest/v1/rpc/player_next_turn`, { method: "POST", headers: h,
      body: JSON.stringify({ p_participant: players.Bruno.id, p_secret: brunoCookie.value }) });
    assert.equal(x.status, 401);
    assert.equal((await db.query("select turn_participant_id from rooms")).rows[0].turn_participant_id, before);
  });
  await check("ataque: rota de IA sem login → 403", async () => {
    const r = await fetch(`${APP}/api/admin/ai`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "save", categoryId: "00000000-0000-0000-0000-000000000000", names: ["x"] }) });
    assert.equal(r.status, 403);
  });

  // ------------------------------------------------------------------ modo ONLINE
  await check("ONLINE: host cria sala online (45s por vez) e o sorteio começa", async () => {
    await hp.goto(`${APP}/admin`);
    await hp.fill("input[name=name]", "Online de Teste");
    await hp.locator(".mode-card", { hasText: "Online" }).click();
    await hp.selectOption("select[name=turn_seconds]", "45");
    await hp.screenshot({ path: `${SHOTS}/09-criar-online.png` });
    await hp.click("button:has-text('Criar sala')");
    await hp.waitForURL(/\/admin\/rooms\//);
    await hp.getByText("🌐 Online · 45s por vez").waitFor();
  });
  const onlineUrl = hp.url();
  for (const n of ["Xavier", "Yara", "Zeca"]) {
    await hp.fill("input[placeholder='Nome do participante']", n);
    await hp.click("button:has-text('Adicionar')");
    await hp.locator(".people strong", { hasText: n }).waitFor();
  }
  const on = {};
  for (const [i, n] of ["Xavier", "Yara", "Zeca"].entries()) {
    await hp.locator(".people li").nth(i).getByRole("button", { name: "Copiar link" }).click();
    const link = await hp.evaluate(() => navigator.clipboard.readText());
    const R = await recordingContext();
    const p = await R.ctx.newPage();
    await p.goto(link);
    await p.click("button:has-text('Entrar no jogo')");
    await p.waitForURL(/\/play\//);
    on[n] = { ...R, page: p, id: p.url().split("/play/")[1] };
  }
  await hp.goto(onlineUrl);
  await hp.getByRole("button", { name: /Iniciar sorteio/ }).click();
  await hp.getByText("Sorteio realizado").waitFor();
  const oa = Object.fromEntries((await db.query(
    "select a.participant_id, c.name from assignments a join characters c on c.id=a.character_id where a.participant_id = any($1)",
    [Object.values(on).map((x) => x.id)])).rows.map((r) => [r.participant_id, r.name]));
  const X = on.Xavier, Y = on.Yara, Z = on.Zeca;

  await check("ONLINE (chat): Xavier pergunta; Yara e Zeca respondem; só Xavier vê quem respondeu o quê", async () => {
    await X.page.reload();
    await X.page.getByText("Sua vez, Xavier").waitFor();
    // antes de qualquer mensagem, já dá para ver o personagem dos outros
    for (const o of [Y, Z]) await X.page.locator(".o-seat", { hasText: oa[o.id] }).waitFor();
    await X.page.screenshot({ path: `${SHOTS}/10b-online-inicio.png` });
    await X.page.fill("input[aria-label='Pergunta ou palpite']", "Sou homem?");
    await X.page.getByRole("button", { name: "❓ Perguntar" }).click();
    await X.page.locator(".b.me", { hasText: "Sou homem?" }).waitFor();
    await X.page.getByRole("button", { name: /Passar a vez/ }).waitFor();
    for (const [P, btn, chip] of [[Y, "✔ Sim", "você: Sim"], [Z, "✘ Não", "você: Não"]]) {
      await P.page.reload();
      await P.page.locator(".o-bar", { hasText: "Sou homem?" }).waitFor();
      await P.page.locator(".o-top", { hasText: oa[X.id] }).waitFor();
      for (const o of [X, Y, Z].filter((o) => o !== P)) await P.page.locator(".o-seat", { hasText: oa[o.id] }).waitFor();
      assert.equal(await P.page.locator(".o-seat.me", { hasText: "segredo" }).count(), 1);
      await P.page.getByRole("button", { name: btn }).click();
      await P.page.locator(".b.o", { hasText: "Sou homem?" }).getByText(chip).waitFor();
      assert.equal(await P.page.locator(".who2").count(), 0, "outro jogador viu quem respondeu o quê");
    }
    await Y.page.screenshot({ path: `${SHOTS}/10-online-responde.png` });
    await X.page.locator(".b.me .who2", { hasText: "✔ Yara" }).waitFor({ timeout: 10000 });
    await X.page.locator(".b.me .who2", { hasText: "✘ Zeca" }).waitFor();
    await X.page.locator(".ficha-l.lt", { hasText: "homem" }).waitFor(); // empate 1×1 vai para "Talvez"
    await X.page.screenshot({ path: `${SHOTS}/11-online-minha-vez.png` });
    assert.ok(!contains(await X.page.content(), oa[X.id]));
  });

  await check("ONLINE (chat): foto ampliada ao tocar na mini foto", async () => {
    await Y.page.locator(".o-top .ph-btn").click();
    await Y.page.locator(".o-overlay .o-zname", { hasText: oa[X.id] }).waitFor();
    await Y.page.screenshot({ path: `${SHOTS}/12a-online-foto.png` });
    await Y.page.locator(".o-overlay").click();
    await Y.page.locator(".o-overlay").waitFor({ state: "detached" });
  });

  await check("ONLINE (chat): Xavier passa; Yara dá palpite certo, a turma confirma e vai para o placar", async () => {
    await X.page.getByRole("button", { name: /Passar a vez/ }).click();
    await Y.page.getByText("Sua vez, Yara").waitFor({ timeout: 10000 });
    const guess = oa[Y.id].toLowerCase(); // em minúsculas: o jogo ignora maiúsculas
    await Y.page.fill("input[aria-label='Pergunta ou palpite']", guess);
    await Y.page.getByRole("button", { name: "💡 É meu palpite" }).click();
    await Y.page.getByText(/estão conferindo/).waitFor();
    assert.ok(!contains(await Y.page.content(), oa[Y.id]), "Yara viu o próprio personagem antes da conferência");
    assert.ok(!contains(Y.all(), oa[Y.id]), "Yara recebeu o próprio personagem antes da conferência");
    for (const P of [X, Z]) {
      await P.page.reload();
      await P.page.getByText("✔ o jogo conferiu: CERTO", { exact: false }).waitFor();
    }
    await Z.page.screenshot({ path: `${SHOTS}/12-online-confere.png` });
    for (const P of [X, Z]) await P.page.getByRole("button", { name: /Está certo/ }).click();
    await Y.page.locator(".sys", { hasText: `era ${oa[Y.id]}` }).waitFor({ timeout: 10000 });
    await Y.page.screenshot({ path: `${SHOTS}/13-online-acertou.png` });
    const w = (await db.query("select points from room_wins where participant_id=$1", [Y.id])).rows[0];
    assert.equal(w.points, 3);
  });

  await check("ONLINE (chat): tempo esgotado passa a vez sozinho (e pula quem já acertou)", async () => {
    await Z.page.getByText("Sua vez, Zeca").waitFor({ timeout: 10000 });
    assert.ok(!contains(await Z.page.content(), oa[Z.id]));
    await db.query("update rooms set turn_started_at = now() - interval '46 seconds' where play_mode='online'");
    await X.page.getByText("Sua vez, Xavier").waitFor({ timeout: 10000 });
    await X.page.locator(".ficha", { hasText: "homem" }).waitFor();
    for (const P of [X, Z]) assert.ok(!contains(P.all(), oa[P.id]), "jogador online recebeu o próprio personagem");
  });

  // ------------------------------------------------------------------ ciclo
  await check("regenerar link derruba o aparelho antigo", async () => {
    await hp.goto(roomUrl);
    await hp.locator(".people li", { hasText: "Bruno" }).getByRole("button", { name: "Novo link" }).click();
    await hp.getByText("Novo link gerado").waitFor();
    await players.Bruno.page.reload();
    await players.Bruno.page.getByText("Acesso não encontrado").waitFor();
  });
  await check("reiniciar e sortear de novo", async () => {
    await hp.getByRole("button", { name: /Reiniciar/ }).click();
    await hp.getByText("Partida reiniciada").waitFor();
    await hp.getByRole("button", { name: /Iniciar sorteio/ }).click();
    await hp.getByText("Sorteio realizado").waitFor();
    await hp.getByRole("button", { name: "Encerrar partida" }).click();
    await hp.getByText("Partida encerrada.").waitFor();
  });

  console.log(`\n${passed} verificações passaram.`);
} catch (e) {
  console.error("\nFALHOU:", e);
  for (const c of browser.contexts()) for (const [i, pg2] of c.pages().entries()) await pg2.screenshot({ path: `${SHOTS}/falha-${i}.png` }).catch(() => {});
  console.error(nextLog.split("\n").slice(-30).join("\n"));
  process.exitCode = 1;
} finally {
  await cleanup().catch(() => {});
  process.exit(process.exitCode ?? 0);
}
