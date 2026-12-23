// Testes de segurança no nível do banco.
// Simula exatamente o que o PostgREST (API do Supabase) faz em cada requisição:
// conecta como "authenticator", troca para o papel do JWT (anon / authenticated /
// service_role) e define request.jwt.claims.
//
// Executar:  node --test test/db-security.test.mjs
// Requer um Postgres local preparado por  test/reset-db.sh
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";

const DB = process.env.TEST_DB ?? "qse";
const superPool = new pg.Pool({ host: "127.0.0.1", user: "postgres", password: "postgres", database: DB });
const apiPool = new pg.Pool({ host: "127.0.0.1", user: "authenticator", password: "authenticator", database: DB });

const HOST = "11111111-1111-1111-1111-111111111111";
const OTHER_USER = "22222222-2222-2222-2222-222222222222"; // logado, mas não é host

/** Executa SQL como um papel da API, dentro de uma transação (como o PostgREST). */
async function as(role, sub, sql, params = []) {
  const c = await apiPool.connect();
  try {
    await c.query("begin");
    await c.query(`set local role ${role}`);
    await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(sub ? { sub, role } : { role })]);
    const r = await c.query(sql, params);
    await c.query("commit");
    return r;
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
const host = (sql, p) => as("authenticated", HOST, sql, p);
const server = (sql, p) => as("service_role", null, sql, p);
const one = async (pr) => Object.values((await pr).rows[0])[0];

const TABLES = ["hosts", "categories", "characters", "rooms", "room_categories", "room_excluded_characters", "participants", "assignments", "room_wins"];

let roomId;
const people = {}; // nome -> { id, token, secret }

before(async () => {
  await superPool.query("insert into auth.users(id,email) values ($1,'host@x'),($2,'outro@x') on conflict do nothing", [HOST, OTHER_USER]);
  await superPool.query("insert into public.hosts(user_id) values ($1) on conflict do nothing", [HOST]);
});
after(async () => { await superPool.end(); await apiPool.end(); });

test("anon não lê nem escreve nenhuma tabela", async () => {
  for (const t of TABLES) {
    await assert.rejects(as("anon", null, `select * from public.${t}`), /permission denied/, t);
    await assert.rejects(as("anon", null, `delete from public.${t}`), /permission denied/, t);
  }
});

test("usuário logado (host ou não) não lê nenhuma tabela diretamente", async () => {
  for (const sub of [HOST, OTHER_USER]) {
    for (const t of TABLES) {
      await assert.rejects(as("authenticated", sub, `select * from public.${t}`), /permission denied/, t);
    }
  }
});

test("anon/authenticated não executam funções do participante nem do servidor", async () => {
  for (const [role, sub] of [["anon", null], ["authenticated", HOST], ["authenticated", OTHER_USER]]) {
    await assert.rejects(as(role, sub, "select public.player_view(gen_random_uuid(), 'x')"), /permission denied/);
    await assert.rejects(as(role, sub, "select public.player_claim('x')"), /permission denied/);
    await assert.rejects(as(role, sub, "select public.player_preview('x')"), /permission denied/);
    await assert.rejects(as(role, sub, "select public.srv_category_context(gen_random_uuid())"), /permission denied/);
    await assert.rejects(as(role, sub, "select public.srv_import_ai(gen_random_uuid(), '{}', false)"), /permission denied/);
    await assert.rejects(as(role, sub, "select public.import_characters_internal(gen_random_uuid(), '{}', 'ai', false)"), /permission denied/);
    await assert.rejects(as(role, sub, "select public.new_link_for(gen_random_uuid())"), /permission denied/);
  }
});

test("anon não executa funções administrativas; logado sem ser host é barrado", async () => {
  await assert.rejects(as("anon", null, "select public.admin_list_categories()"), /permission denied/);
  await assert.rejects(as("authenticated", OTHER_USER, "select public.admin_list_categories()"), /restrito ao host/);
  await assert.rejects(as("authenticated", OTHER_USER, "select public.admin_create_room('x','all',null,5)"), /restrito ao host/);
});

test("biblioteca: personagens do modo surpresa nunca aparecem por nome para o host", async () => {
  const res = await one(host("select public.admin_list_characters(null, null, 500, 0, false)"));
  const hiddenNames = (await superPool.query("select name from characters where hidden")).rows.map((r) => r.name);
  assert.ok(hiddenNames.length > 100);
  const json = JSON.stringify(res);
  for (const n of hiddenNames) assert.ok(!json.includes(JSON.stringify(n)), `vazou ${n}`);
  assert.equal(res.hidden_count, hiddenNames.length);
});

test("importação em lote impede duplicidades (acentos/maiúsculas/espaços)", async () => {
  const cat = await one(host("select (public.admin_save_category(null, 'Teste Import', true, null))->>'id'"));
  const r1 = await one(host("select public.admin_import_characters($1, $2)", [cat, ["Pelé", "pele", "  PELÉ ", "Zico", "", "Zico"]]));
  assert.deepEqual({ ins: r1.inserted, dup: r1.duplicates, inv: r1.invalid }, { ins: 2, dup: 3, inv: 1 });
  const r2 = await one(host("select public.admin_import_characters($1, $2)", [cat, ["ZICO", "Romário"]]));
  assert.equal(r2.inserted, 1);
  await assert.rejects(host("select public.admin_save_character(null, $1, 'romario', true)", [cat]), /já existe/);
  await assert.rejects(host("select public.admin_save_category(null, 'teste import', true, null)"), /Já existe/);
});

test("sala + sorteio: o host não vê identidades em nenhuma resposta administrativa", async () => {
  roomId = await one(host("select (public.admin_create_room('Festa', 'all', null, 10))->>'id'"));
  for (const name of ["Host", "Ana", "Bruno", "Carla"]) {
    const r = await one(host("select public.admin_add_participant($1, $2)", [roomId, name]));
    assert.match(r.link_token, /^[A-Za-z0-9_-]{43}$/); // 256 bits
    people[name] = { id: r.id, token: r.link_token };
  }
  await assert.rejects(host("select public.admin_add_participant($1, 'ana')", [roomId]), /Já existe/);

  const draw = await one(host("select public.admin_start_draw($1)", [roomId]));
  assert.equal(draw.assigned, 4);
  assert.equal(Object.keys(draw).sort().join(), "assigned"); // só contagens

  const assigned = (await superPool.query(
    "select p.name pname, c.name cname from assignments a join participants p on p.id=a.participant_id join characters c on c.id=a.character_id where a.room_id=$1", [roomId])).rows;
  assert.equal(assigned.length, 4);
  assert.equal(new Set(assigned.map((a) => a.cname)).size, 4, "personagens repetidos");

  const adminResponses = JSON.stringify([
    await one(host("select public.admin_get_room($1)", [roomId])),
    await one(host("select public.admin_list_rooms()")),
    draw,
  ]);
  for (const a of assigned) assert.ok(!adminResponses.includes(a.cname), `admin vazou ${a.cname}`);

  // sorteio não pode ser refeito nem alterado sem reinício
  await assert.rejects(host("select public.admin_start_draw($1)", [roomId]), /já foi realizado/);
  await assert.rejects(host("select public.admin_update_room($1,'x','all',null,10)", [roomId]), /antes do sorteio/);
});

test("link de uso único: vincula ao primeiro dispositivo", async () => {
  for (const [name, p] of Object.entries(people)) {
    const prev = await one(server("select public.player_preview($1)", [p.token]));
    assert.equal(prev.name, name);
    const c = await one(server("select public.player_claim($1)", [p.token]));
    assert.equal(c.participant_id, p.id);
    p.secret = c.session_secret;
    // segundo dispositivo com o mesmo link é recusado
    await assert.rejects(server("select public.player_claim($1)", [p.token]), /já utilizado/);
  }
  // depois de usado, o token some da visão do host
  const room = await one(host("select public.admin_get_room($1)", [roomId]));
  assert.ok(room.participants.every((p) => p.link_token === null && p.claimed));
});

test("player_view: vê os outros, NUNCA a si mesmo", async () => {
  const assigned = Object.fromEntries((await superPool.query(
    "select a.participant_id, c.name from assignments a join characters c on c.id=a.character_id where a.room_id=$1", [roomId])).rows
    .map((r) => [r.participant_id, r.name]));

  for (const [name, p] of Object.entries(people)) {
    const v = await one(server("select public.player_view($1, $2)", [p.id, p.secret]));
    const raw = JSON.stringify(v);
    assert.equal(v.me.name, name);
    assert.deepEqual(Object.keys(v.me).sort(), ["drawn_at", "id", "name", "position", "revealed", "won_place"]);
    assert.equal(v.me.revealed, null);
    assert.ok(v.me.drawn_at, "drawn_at deveria vir preenchido com a partida em andamento");
    assert.equal(v.others.length, 3);
    assert.ok(!v.others.some((o) => o.id === p.id));
    assert.ok(!raw.includes(assigned[p.id]), `${name} viu a própria identidade!`);
    for (const o of v.others) assert.equal(o.character, assigned[o.id]);
  }
});

test("manipulação: trocar o id, usar segredo de outro, token antigo, segredo vazio", async () => {
  const { Ana, Bruno, Host } = people;
  await assert.rejects(server("select public.player_view($1, $2)", [Bruno.id, Ana.secret]), /Sessão inválida/);
  await assert.rejects(server("select public.player_view($1, $2)", [Ana.id, Ana.token]), /Sessão inválida/);
  await assert.rejects(server("select public.player_view($1, $2)", [Ana.id, ""]), /Sessão inválida/);
  await assert.rejects(server("select public.player_view($1, $2)", [Ana.id, null]), /Sessão inválida/);
  await assert.rejects(server("select public.player_view($1, $2)", [Ana.id, "' or 1=1 --aaaaaaaaaaaaaaaaaaaaa"]), /Sessão inválida/);
  // o host (logado) também não consegue usar as funções do participante
  await assert.rejects(host("select public.player_view($1, $2)", [Host.id, Host.secret]), /permission denied/);
});

test("revogar e regenerar link derruba a sessão antiga", async () => {
  const { Carla } = people;
  const r = await one(host("select public.admin_regenerate_link($1)", [Carla.id]));
  await assert.rejects(server("select public.player_view($1, $2)", [Carla.id, Carla.secret]), /Sessão inválida/);
  await assert.rejects(server("select public.player_claim($1)", [Carla.token]), /inválido/);
  const c = await one(server("select public.player_claim($1)", [r.link_token]));
  Carla.secret = c.session_secret;
  await one(server("select public.player_view($1, $2)", [Carla.id, Carla.secret]));

  await host("select public.admin_revoke_link($1)", [Carla.id]);
  await assert.rejects(server("select public.player_view($1, $2)", [Carla.id, Carla.secret]), /Sessão inválida/);
  assert.equal(await one(server("select public.player_preview($1)", [r.link_token])), null);
});

test("outro host não administra a sala alheia", async () => {
  await superPool.query("insert into public.hosts(user_id) values ($1) on conflict do nothing", [OTHER_USER]);
  try {
    await assert.rejects(as("authenticated", OTHER_USER, "select public.admin_get_room($1)", [roomId]), /não encontrada/);
    await assert.rejects(as("authenticated", OTHER_USER, "select public.admin_restart_room($1)", [roomId]), /não encontrada/);
    await assert.rejects(as("authenticated", OTHER_USER, "select public.admin_regenerate_link($1)", [people.Ana.id]), /não encontrad/);
  } finally {
    await superPool.query("delete from public.hosts where user_id = $1", [OTHER_USER]);
  }
});

test("regras do sorteio: insuficientes, desativados, excluídos, categorias e modo aleatório", async () => {
  const cat = await one(host("select (public.admin_save_category(null, 'Mini', true, null))->>'id'"));
  await host("select public.admin_import_characters($1, $2)", [cat, ["A1", "A2", "A3", "A4"]]);
  const chars = (await one(host("select public.admin_list_characters($1, null, 50, 0, false)", [cat]))).items;
  const id = (n) => chars.find((c) => c.name === n).id;

  const room = await one(host("select (public.admin_create_room('Mini', 'selected', $1, 10))->>'id'", [[cat]]));
  for (const n of ["P1", "P2", "P3"]) await host("select public.admin_add_participant($1, $2)", [room, n]);

  await host("select public.admin_set_characters_active($1, false)", [[id("A1")]]);
  await host("select public.admin_exclude_character($1, $2, true)", [room, id("A2")]);
  await assert.rejects(host("select public.admin_start_draw($1)", [room]), /insuficientes: 2 disponíveis para 3/);

  await host("select public.admin_exclude_character($1, $2, false)", [room, id("A2")]);
  await host("select public.admin_start_draw($1)", [room]);
  const used = (await superPool.query("select c.name from assignments a join characters c on c.id=a.character_id where a.room_id=$1", [room])).rows.map((r) => r.name).sort();
  assert.deepEqual(used, ["A2", "A3", "A4"]);

  // reinício autorizado
  await host("select public.admin_restart_room($1)", [room]);
  assert.equal((await superPool.query("select count(*)::int n from assignments where room_id=$1", [room])).rows[0].n, 0);

  // categoria desativada não entra
  await host("select public.admin_save_category($1, 'Mini', false, null)", [cat]);
  await assert.rejects(host("select public.admin_start_draw($1)", [room]), /insuficientes: 0/);
  await host("select public.admin_save_category($1, 'Mini', true, null)", [cat]);

  // modo aleatório: todos os personagens vêm de UMA categoria
  await host("select public.admin_update_room($1, 'Mini', 'random', null, 10)", [room]);
  await host("select public.admin_start_draw($1)", [room]);
  const cats = (await superPool.query("select distinct ch.category_id from assignments a join characters ch on ch.id=a.character_id where a.room_id=$1", [room])).rows;
  assert.equal(cats.length, 1);
  const r = await one(host("select public.admin_get_room($1)", [room]));
  assert.ok(r.room.drawn_category);

  // modo todas: inclui categorias criadas depois
  await host("select public.admin_restart_room($1)", [room]);
  await host("select public.admin_update_room($1, 'Mini', 'all', null, 10)", [room]);
  const before = (await one(host("select public.admin_get_room($1)", [room]))).pool.pool;
  const nc = await one(host("select (public.admin_save_category(null, 'Nova Depois', true, null))->>'id'"));
  await host("select public.admin_import_characters($1, $2)", [nc, ["Nome Inédito XYZ"]]);
  const after = (await one(host("select public.admin_get_room($1)", [room]))).pool.pool;
  assert.equal(after, before + 1);
});

test("mesmo nome em duas categorias não sai duas vezes na mesma partida", async () => {
  const c1 = await one(host("select (public.admin_save_category(null, 'Dup1', true, null))->>'id'"));
  const c2 = await one(host("select (public.admin_save_category(null, 'Dup2', true, null))->>'id'"));
  await host("select public.admin_import_characters($1, $2)", [c1, ["Gêmeo", "Único1"]]);
  await host("select public.admin_import_characters($1, $2)", [c2, ["gemeo"]]);
  const room = await one(host("select (public.admin_create_room('Dup', 'selected', $1, 10))->>'id'", [[c1, c2]]));
  for (const n of ["X", "Y", "Z"]) await host("select public.admin_add_participant($1, $2)", [room, n]);
  await assert.rejects(host("select public.admin_start_draw($1)", [room]), /2 disponíveis para 3/);
});

test("ações em massa nos ocultos não revelam nomes", async () => {
  const cat = await one(host("select (public.admin_save_category(null, 'Oculta', true, null))->>'id'"));
  const r = await one(server("select public.srv_import_ai($1, $2, true)", [cat, ["Segredo Um", "Segredo Dois", "segredo um"]]));
  assert.equal(r.inserted, 2);
  const list = await one(host("select public.admin_list_characters($1, null, 50, 0, false)", [cat]));
  assert.equal(list.items.length, 0);
  assert.equal(list.hidden_count, 2);
  assert.equal(await one(host("select public.admin_hidden_action($1, 'deactivate')", [cat])), 2);
  // host não consegue editar/excluir oculto individualmente (mesmo adivinhando o id)
  const hid = (await superPool.query("select id from characters where category_id=$1 limit 1", [cat])).rows[0].id;
  await assert.rejects(host("select public.admin_save_character($1, null, 'x', true)", [hid]), /não encontrado/);
  await assert.rejects(host("select public.admin_exclude_character($1, $2, true)", [roomId, hid]), /antes do sorteio/);
});

test("re-sorteio parcial: só os escolhidos mudam, sem repetir personagens em jogo", async () => {
  const cat = await one(host("select (public.admin_save_category(null, 'Parcial', true, null))->>'id'"));
  await host("select public.admin_import_characters($1, $2)", [cat, ["P-A", "P-B", "P-C", "P-D", "P-E", "P-F"]]);
  const room = await one(host("select (public.admin_create_room('Parcial', 'selected', $1, 10))->>'id'", [[cat]]));
  const ids = [];
  for (const n of ["R1", "R2", "R3", "R4"]) ids.push((await one(host("select public.admin_add_participant($1, $2)", [room, n]))).id);
  await assert.rejects(host("select public.admin_redraw($1, $2)", [room, [ids[0]]]), /em andamento/);
  await host("select public.admin_start_draw($1)", [room]);
  const get = async () => Object.fromEntries((await superPool.query(
    "select participant_id, c.name from assignments a join characters c on c.id=a.character_id where a.room_id=$1", [room])).rows.map((r) => [r.participant_id, r.name]));
  const when = async () => Object.fromEntries((await superPool.query(
    "select participant_id, created_at::text t from assignments where room_id=$1", [room])).rows.map((r) => [r.participant_id, r.t]));
  for (let i = 0; i < 10; i++) {
    const before = await get();
    const tBefore = await when();
    const r = await one(host("select public.admin_redraw($1, $2)", [room, [ids[1]]]));
    const tAfter = await when();
    // drawn_at (usado para zerar as anotações) muda só para quem foi re-sorteado
    assert.notEqual(tAfter[ids[1]], tBefore[ids[1]]);
    assert.equal(tAfter[ids[0]], tBefore[ids[0]]);
    assert.deepEqual(Object.keys(r), ["assigned"]);
    const after = await get();
    assert.equal(after[ids[0]], before[ids[0]]);
    assert.equal(after[ids[2]], before[ids[2]]);
    assert.equal(after[ids[3]], before[ids[3]]);
    assert.notEqual(after[ids[1]], before[ids[1]], "deveria trocar o personagem");
    assert.equal(new Set(Object.values(after)).size, 4);
  }
  // participante novo entra durante a partida sem personagem e recebe no re-sorteio
  const novo = (await one(host("select public.admin_add_participant($1, 'R5')", [room]))).id;
  let roomData = await one(host("select public.admin_get_room($1)", [room]));
  assert.equal(roomData.participants.find((p) => p.id === novo).has_character, false);
  await host("select public.admin_redraw($1, $2)", [room, [novo]]);
  roomData = await one(host("select public.admin_get_room($1)", [room]));
  assert.ok(roomData.participants.every((p) => p.has_character));
  assert.equal(new Set(Object.values(await get())).size, 5);
  // pool esgotado: 6 personagens, 5 em jogo, re-sortear 2 com 1 livre ainda funciona (pode repetir o próprio)
  await host("select public.admin_redraw($1, $2)", [room, [ids[0], ids[1]]]);
  assert.equal(new Set(Object.values(await get())).size, 5);
  // id de outra sala é ignorado
  await assert.rejects(host("select public.admin_redraw($1, $2)", [room, [people.Ana.id]]), /Selecione/);
  // encerrada não aceita novos
  await host("select public.admin_end_room($1)", [room]);
  await assert.rejects(host("select public.admin_add_participant($1, 'R6')", [room]), /encerrada/);
});

test("ordem e vez: reordenar, passar a vez, só quem está na vez passa", async () => {
  const cat = await one(host("select (public.admin_save_category(null, 'Vez', true, null))->>'id'"));
  await host("select public.admin_import_characters($1, $2)", [cat, ["V1", "V2", "V3", "V4"]]);
  const room = await one(host("select (public.admin_create_room('Vez', 'selected', $1, 10))->>'id'", [[cat]]));
  const p = {};
  for (const n of ["A", "B", "C"]) {
    const r = await one(host("select public.admin_add_participant($1, $2)", [room, n]));
    const c = await one(server("select public.player_claim($1)", [r.link_token]));
    p[n] = { id: r.id, secret: c.session_secret };
  }
  await host("select public.admin_reorder_participants($1, $2)", [room, [p.C.id, p.A.id, p.B.id]]);
  await assert.rejects(host("select public.admin_reorder_participants($1, $2)", [room, [p.C.id, p.A.id]]), /inválida/);
  await assert.rejects(host("select public.admin_reorder_participants($1, $2)", [room, [p.C.id, p.A.id, people.Ana.id]]), /inválida/);
  await host("select public.admin_start_draw($1)", [room]);
  const turn = async () => (await one(host("select public.admin_get_room($1)", [room]))).room.turn_participant_id;
  assert.equal(await turn(), p.C.id);
  const vA = await one(server("select public.player_view($1, $2)", [p.A.id, p.A.secret]));
  assert.equal(vA.room.turn_participant_id, p.C.id);
  assert.deepEqual(vA.others.map((o) => o.name), ["C", "B"]); // ordem
  // A não pode passar a vez de C
  await assert.rejects(server("select public.player_next_turn($1, $2)", [p.A.id, p.A.secret]), /Não é a sua vez/);
  await assert.rejects(server("select public.player_next_turn($1, $2)", [p.C.id, p.A.secret]), /Sessão inválida/);
  await server("select public.player_next_turn($1, $2)", [p.C.id, p.C.secret]);
  assert.equal(await turn(), p.A.id);
  await host("select public.admin_next_turn($1)", [room]);
  assert.equal(await turn(), p.B.id);
  await host("select public.admin_next_turn($1)", [room]);
  assert.equal(await turn(), p.C.id); // volta ao início
  await host("select public.admin_set_turn($1, $2)", [room, p.B.id]);
  assert.equal(await turn(), p.B.id);
  await assert.rejects(host("select public.admin_set_turn($1, $2)", [room, people.Ana.id]), /não encontrado/);
  // removido na vez -> vez passa a ser nula e "próximo" volta ao primeiro
  await host("select public.admin_remove_participant($1)", [p.B.id]);
  await host("select public.admin_next_turn($1)", [room]);
  assert.equal(await turn(), p.C.id);
  // a visão continua sem a própria identidade e anon/host não passam a vez pela API
  await assert.rejects(as("anon", null, "select public.player_next_turn($1, $2)", [p.C.id, p.C.secret]), /permission denied/);
  await assert.rejects(host("select public.player_next_turn($1, $2)", [p.C.id, p.C.secret]), /permission denied/);
});

test("fotos: só imagens do Wikimedia via servidor; host define manualmente; própria foto nunca vai ao jogador", async () => {
  const cat = await one(host("select (public.admin_save_category(null, 'Fotos', true, null))->>'id'"));
  await host("select public.admin_import_characters($1, $2)", [cat, ["F1", "F2", "F3"]]);
  await server("select public.srv_import_ai($1, $2, true)", [cat, ["F-oculto"]]);
  const need = await one(server("select public.srv_characters_needing_image($1, 10)", [cat]));
  assert.equal(need.remaining, 4);
  const byName = Object.fromEntries(need.items.map((i) => [i.name, i.id]));
  const n = await one(server("select public.srv_set_character_images($1)", [JSON.stringify([
    { id: byName.F1, url: "https://upload.wikimedia.org/x/F1.jpg" },
    { id: byName.F2, url: "https://evil.example.com/F2.jpg" },
    { id: byName["F-oculto"], url: "https://upload.wikimedia.org/x/oculto.jpg" },
  ])]));
  assert.equal(n, 3);
  const list = await one(host("select public.admin_list_characters($1, null, 50, 0, false)", [cat]));
  const img = Object.fromEntries(list.items.map((i) => [i.name, i.image_url]));
  assert.equal(img.F1, "https://upload.wikimedia.org/x/F1.jpg");
  assert.equal(img.F2, null); // host externo recusado
  assert.ok(!JSON.stringify(list).includes("oculto.jpg"));
  await host("select public.admin_set_character_image($1, $2)", [byName.F3, "https://example.com/f3.png"]);
  await assert.rejects(host("select public.admin_set_character_image($1, $2)", [byName.F3, "javascript:alert(1)"]), /https/);
  await assert.rejects(host("select public.admin_set_character_image($1, $2)", [byName["F-oculto"], "https://x.com/a.png"]), /não encontrado/);
  await assert.rejects(host("select public.srv_set_character_images($1)", ["[]"]), /permission denied/);
  await assert.rejects(host("select public.srv_characters_needing_image($1, 10)", [cat]), /permission denied/);

  // jogador vê a foto dos outros, nunca a própria
  const room = await one(host("select (public.admin_create_room('Fotos', 'selected', $1, 10))->>'id'", [[cat]]));
  const p = {};
  for (const nm of ["X", "Y"]) {
    const r = await one(host("select public.admin_add_participant($1, $2)", [room, nm]));
    p[nm] = { id: r.id, secret: (await one(server("select public.player_claim($1)", [r.link_token]))).session_secret };
  }
  await host("select public.admin_start_draw($1)", [room]);
  for (const nm of ["X", "Y"]) {
    const mine = (await superPool.query("select c.name, c.image_url from assignments a join characters c on c.id=a.character_id where a.participant_id=$1", [p[nm].id])).rows[0];
    const v = await one(server("select public.player_view($1, $2)", [p[nm].id, p[nm].secret]));
    const raw = JSON.stringify(v);
    assert.ok(!raw.includes(`"${mine.name}"`));
    if (mine.image_url) assert.ok(!raw.includes(mine.image_url), "foto própria vazou");
  }
  const roomJson = JSON.stringify(await one(host("select public.admin_get_room($1)", [room])));
  assert.ok(!roomJson.includes("upload.wikimedia") && !roomJson.includes("example.com"));
});

test("placar: 3/2/1 pontos, desfazer renumera, soma entre partidas e só revela ao vencedor", async () => {
  const cat = await one(host("select (public.admin_save_category(null, 'Placar', true, null))->>'id'"));
  await host("select public.admin_import_characters($1, $2)", [cat, ["S1", "S2", "S3", "S4", "S5", "S6", "S7", "S8"]]);
  const room = await one(host("select (public.admin_create_room('Placar', 'selected', $1, 10))->>'id'", [[cat]]));
  const p = {};
  for (const n of ["A", "B", "C", "D"]) {
    const r = await one(host("select public.admin_add_participant($1, $2)", [room, n]));
    const c = await one(server("select public.player_claim($1)", [r.link_token]));
    p[n] = { id: r.id, secret: c.session_secret };
  }
  const view = (x) => one(server("select public.player_view($1, $2)", [x.id, x.secret]));
  const charOf = async (x) => (await superPool.query("select c.name from assignments a join characters c on c.id=a.character_id where participant_id=$1", [x.id])).rows[0]?.name;

  await assert.rejects(host("select public.admin_mark_win($1, $2)", [room, p.A.id]), /não está em andamento/);
  await host("select public.admin_start_draw($1)", [room]);
  // ninguém além do host marca acerto
  await assert.rejects(as("anon", null, "select public.admin_mark_win($1, $2)", [room, p.A.id]), /permission denied/);
  await assert.rejects(as("authenticated", OTHER_USER, "select public.admin_mark_win($1, $2)", [room, p.A.id]));
  await assert.rejects(server("select public.admin_mark_win($1, $2)", [room, p.A.id]));

  const aChar = await charOf(p.A);
  assert.deepEqual(await one(host("select public.admin_mark_win($1, $2)", [room, p.B.id])), { place: 1, points: 3 });
  assert.deepEqual(await one(host("select public.admin_mark_win($1, $2)", [room, p.A.id])), { place: 2, points: 2 });
  assert.deepEqual(await one(host("select public.admin_mark_win($1, $2)", [room, p.C.id])), { place: 3, points: 1 });
  await assert.rejects(host("select public.admin_mark_win($1, $2)", [room, p.A.id]), /já acertou/);

  // vencedor vê o próprio personagem; quem não acertou, não
  let va = await view(p.A);
  assert.equal(va.me.revealed, aChar);
  assert.equal(va.me.won_place, 2);
  const vd = await view(p.D);
  assert.equal(vd.me.revealed, null);
  assert.ok(!JSON.stringify(vd).includes(`"${await charOf(p.D)}"`), "D viu o próprio personagem");
  assert.equal(vd.last_win.name, "C");

  // painel do host: pontos, mas nenhum personagem
  const room1 = await one(host("select public.admin_get_room($1)", [room]));
  assert.deepEqual(room1.participants.map((x) => [x.name, x.score, x.won_place]), [["A", 2, 2], ["B", 3, 1], ["C", 1, 3], ["D", 0, null]]);
  for (const x of Object.values(p)) assert.ok(!JSON.stringify(room1).includes(`"${await charOf(x)}"`));

  // desfazer o 1º: A vira 1º (3 pts), C vira 2º (2 pts)
  await host("select public.admin_undo_win($1, $2)", [room, p.B.id]);
  const s1 = Object.fromEntries((await view(p.D)).scores.map((x) => [x.name, x.total]));
  assert.deepEqual(s1, { A: 3, B: 0, C: 2, D: 0 });

  // re-sorteio do vencedor A: continua "revelado" o personagem com que ACERTOU, nunca o novo
  await host("select public.admin_redraw($1, $2)", [room, [p.A.id]]);
  const novo = await charOf(p.A);
  assert.notEqual(novo, aChar);
  va = await view(p.A);
  assert.equal(va.me.revealed, aChar);
  assert.ok(!JSON.stringify(va).includes(`"${novo}"`), "A viu o personagem novo");
  assert.ok(!JSON.stringify(await view(p.A)).includes(`"${novo}"`));

  // nova partida: medalhas zeram, total soma
  await host("select public.admin_restart_room($1)", [room]);
  await host("select public.admin_start_draw($1)", [room]);
  await host("select public.admin_mark_win($1, $2)", [room, p.D.id]);
  const v2 = await view(p.A);
  assert.equal(v2.me.won_place, null);
  assert.equal(v2.me.revealed, null);
  assert.equal(v2.games, 2);
  assert.deepEqual(Object.fromEntries(v2.scores.map((x) => [x.name, x.total])), { A: 3, B: 0, C: 2, D: 3 });

  await host("select public.admin_reset_scores($1)", [room]);
  assert.ok((await view(p.A)).scores.every((x) => x.total === 0));
});

test("online: conferência do palpite (acentos, sobrenome, frase)", async () => {
  const m = async (g, n) => (await superPool.query("select public.guess_matches($1, $2) r", [g, n])).rows[0].r;
  assert.equal(await m("messi", "Lionel Messi"), true);
  assert.equal(await m("Sou o Lionel Messi", "Lionel Messi"), true);
  assert.equal(await m("PELE", "Pelé"), true);
  assert.equal(await m("harry potter", "Harry Potter"), true);
  assert.equal(await m("Joey", "Joey (Friends)"), true);
  assert.equal(await m("Mess", "Lionel Messi"), false);
  assert.equal(await m("Cristiano Ronaldo", "Lionel Messi"), false);
  assert.equal(await m("Lionel Richie", "Lionel Messi"), false);
});

test("online: vez, pergunta (só quem pergunta vê o resultado), palpite com maioria e tempo", async () => {
  const cat = await one(host("select (public.admin_save_category(null, 'Online', true, null))->>'id'"));
  await host("select public.admin_import_characters($1, $2)", [cat, ["Lionel Messi", "Harry Potter", "Anitta", "Ayrton Senna"]]);
  const room = await one(host("select (public.admin_create_room('On', 'selected', $1, 10))->>'id'", [[cat]]));
  await host("select public.admin_set_play_mode($1, 'online', 30)", [room]);
  const p = {};
  for (const n of ["A", "B", "C"]) {
    const r = await one(host("select public.admin_add_participant($1, $2)", [room, n]));
    const c = await one(server("select public.player_claim($1)", [r.link_token]));
    p[n] = { id: r.id, secret: c.session_secret };
  }
  const call = (fn, x, ...args) => server(`select public.${fn}($1, $2${args.map((_, i) => `, $${i + 3}`).join("")})`, [x.id, x.secret, ...args]);
  const view = async (x) => one(server("select public.player_view($1, $2)", [x.id, x.secret]));
  const charOf = async (x) => (await superPool.query("select c.name from assignments a join characters c on c.id=a.character_id where participant_id=$1", [x.id])).rows[0].name;
  const turn = async () => (await superPool.query("select turn_participant_id t from rooms where id=$1", [room])).rows[0].t;

  // ninguém de fora chama as ações
  await assert.rejects(as("anon", null, "select public.player_ask($1, $2, 'x')", [p.A.id, p.A.secret]), /permission denied/);
  await assert.rejects(host("select public.player_ask($1, $2, 'x')", [p.A.id, p.A.secret]), /permission denied/);

  await host("select public.admin_start_draw($1)", [room]);
  assert.equal(await turn(), p.A.id);
  await assert.rejects(host("select public.admin_set_play_mode($1, 'offline', 30)", [room]), /reinicie/);

  await assert.rejects(call("player_ask", p.B, "Sou homem?"), /Não é a sua vez/);
  await call("player_ask", p.A, "Sou homem?");
  await assert.rejects(call("player_ask", p.A, "De novo?"), /já fez/);
  await assert.rejects(call("player_guess", p.A, "Anitta"), /já fez/);
  const qid = (await view(p.A)).online.question.id;
  await call("player_answer", p.B, qid, "s");
  await call("player_answer", p.C, qid, "n");
  await call("player_answer", p.C, qid, "t"); // troca a resposta
  await assert.rejects(call("player_answer", p.A, qid, "s"), /própria pergunta/);

  const va = await view(p.A);
  assert.deepEqual(va.online.question.results, { s: 1, n: 0, t: 1, answered: 2, total: 2 });
  assert.equal(va.online.history.length, 1);
  const vb = await view(p.B);
  assert.equal(vb.online.question.results, null, "B viu o resultado da pergunta de A");
  assert.equal(vb.online.question.my_answer, "s");
  assert.equal(vb.online.question.results, null, "B viu a resposta de C");
  for (const f of vb.online.feed) assert.ok(f.who == null && f.t == null && f.n == null, "B viu respostas dos outros no feed");
  assert.ok(!JSON.stringify(va).includes(`"${await charOf(p.A)}"`), "A viu o próprio personagem");

  // passa a vez: pergunta antiga fica fechada
  await assert.rejects(call("player_online_pass", p.B), /Não é a sua vez/);
  await call("player_online_pass", p.A);
  assert.equal(await turn(), p.B.id);
  await assert.rejects(call("player_answer", p.C, qid, "s"), /encerrada/);

  // palpite ERRADO de B: a maioria dos outros (2) decide
  await call("player_guess", p.B, "Zé Ninguém");
  let gB = (await view(p.B)).online.guess;
  assert.equal(gB.status, "pending");
  assert.equal(gB.auto_correct, null, "quem palpitou não pode ver a conferência antes do fim");
  assert.equal(gB.character, null, "quem palpitou não pode ver o próprio personagem");
  const gA = (await view(p.A)).online.guess;
  assert.equal(gA.auto_correct, false);
  assert.equal(gA.character, await charOf(p.B));
  await assert.rejects(call("player_vote_guess", p.B, gA.id, true), /próprio palpite/);
  await assert.rejects(call("player_online_pass", p.B), /Aguarde/);
  await call("player_vote_guess", p.A, gA.id, false);
  await call("player_vote_guess", p.C, gA.id, false);
  gB = (await view(p.B)).online.guess;
  assert.equal(gB.status, "wrong");
  assert.equal(gB.character, null);
  assert.ok(!JSON.stringify(await view(p.B)).includes(`"${await charOf(p.B)}"`));
  await call("player_online_pass", p.B);
  assert.equal(await turn(), p.C.id);

  // palpite CERTO de C (só o sobrenome / primeiro nome), maioria confirma -> placar e vez segue
  const cName = await charOf(p.C);
  await call("player_guess", p.C, cName.split(" ").pop());
  const gid = (await view(p.A)).online.guess.id;
  assert.equal((await view(p.A)).online.guess.auto_correct, true);
  assert.equal((await view(p.C)).online.guess.character, null);
  await call("player_vote_guess", p.A, gid, true);
  await call("player_vote_guess", p.B, gid, true);
  const vc = await view(p.C);
  assert.equal(vc.online.guess.status, "correct");
  assert.equal(vc.online.guess.character, cName);
  assert.equal(vc.me.revealed, cName);
  assert.equal((await superPool.query("select points from room_wins where participant_id=$1", [p.C.id])).rows[0].points, 3);
  assert.equal(await turn(), p.A.id, "vez deveria seguir depois do acerto");

  // tempo esgotado: a leitura de qualquer jogador passa a vez; quem já acertou (C) é pulado
  await superPool.query("update rooms set turn_started_at = now() - interval '31 seconds' where id=$1", [room]);
  await view(p.B);
  assert.equal(await turn(), p.B.id);
  await superPool.query("update rooms set turn_started_at = now() - interval '31 seconds' where id=$1", [room]);
  await view(p.B);
  assert.equal(await turn(), p.A.id, "C já acertou e deve ser pulado");

  // palpite sem votos por 45 s: vale a conferência do jogo
  await call("player_guess", p.A, "Qualquer Um");
  await superPool.query("update online_guesses set created_at = now() - interval '50 seconds' where participant_id=$1", [p.A.id]);
  assert.equal((await view(p.B)).online.guess.status, "wrong");

  // sala offline não aceita ações online
  const off = await one(host("select (public.admin_create_room('Off', 'selected', $1, 10))->>'id'", [[cat]]));
  const o1 = await one(host("select public.admin_add_participant($1, 'O1')", [off]));
  const oc = await one(server("select public.player_claim($1)", [o1.link_token]));
  await host("select public.admin_add_participant($1, 'O2')", [off]);
  await host("select public.admin_start_draw($1)", [off]);
  await assert.rejects(server("select public.player_ask($1, $2, 'x')", [o1.id, oc.session_secret]), /online não está/);
  const ov = await one(server("select public.player_view($1, $2)", [o1.id, oc.session_secret]));
  assert.equal(ov.online, null);
  assert.equal(ov.room.play_mode, "offline");
});

test("online chat: feed respeita a privacidade e 'sem limite' não passa a vez", async () => {
  const cat = await one(host("select (public.admin_save_category(null, 'Chat', true, null))->>'id'"));
  await host("select public.admin_import_characters($1, $2)", [cat, ["Lionel Messi", "Harry Potter", "Anitta"]]);
  const room = await one(host("select (public.admin_create_room('Chat', 'selected', $1, 10))->>'id'", [[cat]]));
  await host("select public.admin_set_play_mode($1, 'online', 0)", [room]);
  const p = {};
  for (const n of ["A", "B", "C"]) {
    const r = await one(host("select public.admin_add_participant($1, $2)", [room, n]));
    const c = await one(server("select public.player_claim($1)", [r.link_token]));
    p[n] = { id: r.id, secret: c.session_secret };
  }
  const call = (fn, x, ...args) => server(`select public.${fn}($1, $2${args.map((_, i) => `, $${i + 3}`).join("")})`, [x.id, x.secret, ...args]);
  const view = async (x) => one(server("select public.player_view($1, $2)", [x.id, x.secret]));
  const charOf = async (x) => (await superPool.query("select c.name from assignments a join characters c on c.id=a.character_id where participant_id=$1", [x.id])).rows[0].name;
  await host("select public.admin_start_draw($1)", [room]);

  await call("player_ask", p.A, "Sou homem?");
  const qid = (await view(p.A)).online.question.id;
  await call("player_answer", p.B, qid, "s");
  await call("player_answer", p.C, qid, "t");

  const fa = (await view(p.A)).online.feed;
  assert.equal(fa.length, 1);
  assert.equal(fa[0].s, 1); assert.equal(fa[0].t, 1); assert.equal(fa[0].answered, 2); assert.equal(fa[0].total, 2);
  assert.deepEqual(fa[0].who.map((w) => `${w.name}:${w.a}`).sort(), ["B:s", "C:t"]);
  const fb = (await view(p.B)).online.feed;
  assert.equal(fb[0].my_answer, "s");
  assert.equal(fb[0].who, null); assert.equal(fb[0].s, null); assert.equal(fb[0].t, null);
  assert.equal(fb[0].answered, 2);

  // sem limite: tempo "vencido" não passa a vez
  await superPool.query("update rooms set turn_started_at = now() - interval '1 hour' where id=$1", [room]);
  const v = await view(p.B);
  assert.equal(v.online.turn_ends_at, null);
  assert.equal((await superPool.query("select turn_participant_id t from rooms where id=$1", [room])).rows[0].t, p.A.id);

  // palpite pendente: quem palpitou não recebe o próprio personagem no feed
  await call("player_online_pass", p.A);
  await call("player_guess", p.B, "Alguém");
  const vb = await view(p.B);
  assert.ok(!JSON.stringify(vb).includes(`"${await charOf(p.B)}"`), "B recebeu o próprio personagem pelo feed");
  const g = (await view(p.A)).online.feed.find((x) => x.k === "g");
  assert.equal(g.character, await charOf(p.B));
  await assert.rejects(host("select public.admin_set_play_mode($1, 'online', 5)", [room]).then(async () => {
    const s = (await superPool.query("select turn_seconds from rooms where id=$1", [room])).rows[0].turn_seconds;
    if (s !== 20) throw new Error("ok-esperado");
    throw new Error("limitado a 20");
  }), /limitado a 20/);
});

test("online: a partida só acaba quando o ÚLTIMO acerta", async () => {
  const cat = await one(host("select (public.admin_save_category(null, 'Ultimo', true, null))->>'id'"));
  await host("select public.admin_import_characters($1, $2)", [cat, ["Lionel Messi", "Harry Potter", "Anitta"]]);
  const room = await one(host("select (public.admin_create_room('Ult', 'selected', $1, 10))->>'id'", [[cat]]));
  await host("select public.admin_set_play_mode($1, 'online', 30)", [room]);
  const p = {};
  for (const n of ["A", "B", "C"]) {
    const r = await one(host("select public.admin_add_participant($1, $2)", [room, n]));
    const c = await one(server("select public.player_claim($1)", [r.link_token]));
    p[n] = { id: r.id, secret: c.session_secret };
  }
  const call = (fn, x, ...args) => server(`select public.${fn}($1, $2${args.map((_, i) => `, $${i + 3}`).join("")})`, [x.id, x.secret, ...args]);
  const view = async (x) => one(server("select public.player_view($1, $2)", [x.id, x.secret]));
  const charOf = async (x) => (await superPool.query("select c.name from assignments a join characters c on c.id=a.character_id where participant_id=$1", [x.id])).rows[0].name;
  const turn = async () => (await superPool.query("select turn_participant_id t, turn_seq s from rooms where id=$1", [room])).rows[0];
  const winGuess = async (x, voters) => {
    await call("player_guess", x, await charOf(x));
    const gid = (await view(voters[0])).online.guess.id;
    for (const v of voters) await call("player_vote_guess", v, gid, true);
  };
  await host("select public.admin_start_draw($1)", [room]);
  await winGuess(p.A, [p.B, p.C]);           // A acerta -> vez do B
  assert.equal((await turn()).t, p.B.id);
  await winGuess(p.B, [p.A, p.C]);           // B acerta -> só sobra C
  assert.equal((await turn()).t, p.C.id);

  // C pergunta e passa a vez: continua com C, numa vez NOVA (pode perguntar de novo)
  await call("player_ask", p.C, "Sou cantora?");
  const s1 = (await turn()).s;
  await call("player_online_pass", p.C);
  let t = await turn();
  assert.equal(t.t, p.C.id, "a vez sumiu com o último jogador ainda sem acertar");
  assert.ok(t.s > s1);
  await call("player_ask", p.C, "Sou brasileira?");
  const qid = (await view(p.C)).online.question.id;
  await call("player_answer", p.A, qid, "s");  // quem já acertou continua respondendo

  // tempo esgotado: idem
  await superPool.query("update rooms set turn_started_at = now() - interval '31 seconds' where id=$1", [room]);
  await view(p.A);
  t = await turn();
  assert.equal(t.t, p.C.id);

  // sala que travou sem vez (versão antiga) volta sozinha
  await superPool.query("update rooms set turn_participant_id = null where id=$1", [room]);
  await view(p.A);
  assert.equal((await turn()).t, p.C.id);

  // C acerta: aí sim acabou
  await call("player_online_pass", p.C);
  await winGuess(p.C, [p.A, p.B]);
  assert.equal((await turn()).t, null);
  assert.equal((await superPool.query("select count(*)::int n from room_wins where room_id=$1", [room])).rows[0].n, 3);
});

test("online: pergunta sem resposta segura a vez; com resposta, o tempo passa a vez", async () => {
  const cat = await one(host("select (public.admin_save_category(null, 'Espera', true, null))->>'id'"));
  await host("select public.admin_import_characters($1, $2)", [cat, ["Lionel Messi", "Harry Potter", "Anitta"]]);
  const room = await one(host("select (public.admin_create_room('Esp', 'selected', $1, 10))->>'id'", [[cat]]));
  await host("select public.admin_set_play_mode($1, 'online', 30)", [room]);
  const p = {};
  for (const n of ["A", "B", "C"]) {
    const r = await one(host("select public.admin_add_participant($1, $2)", [room, n]));
    const c = await one(server("select public.player_claim($1)", [r.link_token]));
    p[n] = { id: r.id, secret: c.session_secret };
  }
  const call = (fn, x, ...args) => server(`select public.${fn}($1, $2${args.map((_, i) => `, $${i + 3}`).join("")})`, [x.id, x.secret, ...args]);
  const view = async (x) => one(server("select public.player_view($1, $2)", [x.id, x.secret]));
  const turn = async () => (await superPool.query("select turn_participant_id t, turn_seq s, turn_started_at > now() - interval '5 seconds' fresh from rooms where id=$1", [room])).rows[0];
  const expire = () => superPool.query("update rooms set turn_started_at = now() - interval '31 seconds' where id=$1", [room]);
  await host("select public.admin_start_draw($1)", [room]);

  await call("player_ask", p.A, "Sou homem?");
  const seq = (await turn()).s;
  await expire();
  await view(p.B);
  let t = await turn();
  assert.equal(t.t, p.A.id, "a vez passou sem ninguém responder");
  assert.equal(t.s, seq, "a pergunta deveria continuar aberta");
  assert.equal(t.fresh, true, "o relógio deveria recomeçar");
  // a pergunta continua aberta e respondível
  const qid = (await view(p.B)).online.question.id;
  await call("player_answer", p.B, qid, "s");
  await expire();
  await view(p.B);
  assert.equal((await turn()).t, p.B.id, "com resposta, o tempo esgotado passa a vez");

  // sem pergunta nenhuma: o tempo passa a vez normalmente
  await expire();
  await view(p.A);
  assert.equal((await turn()).t, p.C.id);
  // e a pessoa pode passar manualmente mesmo sem resposta
  await call("player_ask", p.C, "Sou real?");
  await call("player_online_pass", p.C);
  assert.equal((await turn()).t, p.A.id);
});
