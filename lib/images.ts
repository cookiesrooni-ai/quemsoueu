import "server-only";
import { createHash } from "node:crypto";

// Busca fotos de personagens NO SERVIDOR:
//  1. Wikipédia (pt, depois en) identifica a página certa: título exato em lote
//     (até 50 por chamada) e, para o que sobrar, algumas buscas individuais;
//  2. Wikidata escolhe a melhor imagem dessa página: retrato oficial (P18) para
//     pessoas; foto do ator (P175) para personagens de filme/série com atores;
//     senão, a imagem principal da página da Wikipédia.
// Resultado por nome: string (URL em upload.wikimedia.org), null (não achou)
// ou undefined (falha temporária — tentar de novo depois, não gravar).

const UA = process.env.WIKIMEDIA_USER_AGENT || "QuemSouEu/1.0 (jogo de adivinhacao presencial)";
const THUMB = "330"; // a Wikimedia só serve miniaturas em larguras padrão (…, 250, 330, 500, …)
const MAX_SEARCHES = 10;
const TIME_BUDGET_MS = 35_000; // para caber no limite da função na Vercel

type Page = {
  title: string;
  index?: number;
  missing?: boolean;
  description?: string;
  thumbnail?: { source: string };
  pageprops?: { disambiguation?: string; wikibase_item?: string };
};

const FICTION_RE = /personagem|character|fictional|fict[ií]ci|filme|film|s[ée]rie|series|anime|mang[áa]|desenho|cartoon|anima[çc][ãa]o|animated|jogo|game|super-?her|superhero|vil[ãa]o|villain|mascote|mascot|disney|pixar|marvel|dc comics|star wars|harry potter/i;

// pessoa real (ex.: atriz numa categoria de filmes) também é aceitável
const PERSON_RE = /\b(ator|atriz|actor|actress|cantor|cantora|singer|rapper|apresentador|apresentadora|futebolista|footballer|jogador|player|atleta|athlete|piloto|driver|diretor|diretora|director|comediante|comedian|youtuber|influenciador|modelo|model|escritor|escritora|writer|músic[oa]|musician|político|politician|empresári[oa]|businessman|businesswoman)\b/i;

const norm = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .replace(/\(.*?\)/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
const STOP = new Set(["de", "da", "do", "das", "dos", "e", "the", "of", "a", "o", "jr"]);
const tokens = (t: string) => norm(t).split(" ").filter((w) => w && !STOP.has(w));

function close(a: string, b: string) {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  // distância de edição <= 1
  let i = 0, j = 0, diff = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++diff > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return diff + (a.length - i) + (b.length - j) <= 1;
}

/**
 * O título da página corresponde ao nome procurado? Evita que uma busca por
 * "Fulana" devolva a foto de um filme em que ela atuou.
 * strict (busca): no máximo 1 palavra a mais no título.
 */
export function titleMatches(name: string, title: string, strict: boolean) {
  const n = tokens(name), t = tokens(title);
  if (!n.length || !t.length) return false;
  if (!n.every((w) => t.some((x) => close(w, x)))) return false;
  return strict ? t.length <= n.length + 1 : true;
}

/** Tipo de categoria, pelo nome: personagens fictícios pedem filtro mais rígido. */
function categoryKind(category?: string | null) {
  const c = (category ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  if (/filme|serie|desenho|anime|game|jogo|cinema|animac|heroi|disney|marvel/.test(c)) return { fiction: true, hint: "personagem" };
  if (/futebol/.test(c)) return { fiction: false, hint: "futebolista" };
  if (/esporte|atleta/.test(c)) return { fiction: false, hint: "atleta" };
  if (/music|cantor|banda/.test(c)) return { fiction: false, hint: "cantor" };
  return { fiction: false, hint: "" };
}

function apiBase(lang: string) {
  const fake = process.env.WIKI_API_BASE; // usado só nos testes automatizados
  return fake ? `${fake}/${lang}` : `https://${lang}.wikipedia.org`;
}

async function api(lang: string, params: Record<string, string>) {
  const qs = new URLSearchParams({ format: "json", formatversion: "2", ...params });
  try {
    const res = await fetch(`${apiBase(lang)}/w/api.php?${qs}`, {
      headers: { "User-Agent": UA, "Api-User-Agent": UA },
      signal: AbortSignal.timeout(7000),
      cache: "no-store",
    });
    if (!res.ok) return null;
    return (await res.json()) as {
      query?: { pages?: Page[]; normalized?: { from: string; to: string }[]; redirects?: { from: string; to: string }[] };
    };
  } catch {
    return null;
  }
}

const COMMON = { prop: "pageimages|pageprops|description", piprop: "thumbnail", pithumbsize: THUMB, pilicense: "any", ppprop: "disambiguation|wikibase_item" };

const NOT_PERSON_RE = /^(filme|film|s[ée]rie|series|telenovela|novela|[áa]lbum|album|single|can[çc][ãa]o|song|jogo eletr|video game|livro|book|banda|band|programa|clube|club|time|team|empresa|company|cidade|city|munic[ií]pio|funda[çc][ãa]o|foundation|organiza|organization)\b/i;
const CHARACTER_RE = /personagem|character|fictional|fict[ií]ci|mascote|mascot|super-?her|superhero|vil[ãa]o|villain/i;
const ANIMATED_RE = /anima[çc][ãa]o|animad[oa]|animated|desenho|cartoon|anime|mang[áa]|videogame|video game|jogo eletr/i;

type Hit = { thumb: string | null; qid: string | null; animatedDesc: boolean };

/**
 * A página corresponde a "name"? Devolve a imagem da página (se houver) e o
 * item do Wikidata, ou null.
 *   exact    — o próprio título pedido existe: confia (o nome é o título).
 *   redirect — a Wikipédia redirecionou (ex.: "Faustão" → "Fausto Silva").
 *   search   — resultado de busca: o título TEM que bater com o nome.
 * Em nenhum caso aceita página de filme/série/álbum/organização como pessoa.
 */
export function matchPage(p: Page | undefined, fiction: boolean, name: string, mode: "exact" | "redirect" | "search"): Hit | null {
  if (!p || p.missing || p.pageprops?.disambiguation !== undefined) return null;
  const d = p.description ?? "";
  const isCharacter = CHARACTER_RE.test(d) || /\((personagem|character)/i.test(p.title);
  const isPerson = PERSON_RE.test(d);
  if (!fiction && NOT_PERSON_RE.test(d)) return null;
  if (fiction && d && !(FICTION_RE.test(d) || isPerson)) return null;
  const titleOk = titleMatches(name, p.title, mode === "search");
  if (mode === "search" && !titleOk) return null;
  if (mode === "redirect" && fiction && !titleOk && !isCharacter) return null;
  const src = p.thumbnail?.source;
  const thumb = src && src.startsWith("https://upload.wikimedia.org/") ? src : null;
  const qid = p.pageprops?.wikibase_item && /^Q\d+$/.test(p.pageprops.wikibase_item) ? p.pageprops.wikibase_item : null;
  if (!thumb && !qid) return null;
  return { thumb, qid, animatedDesc: ANIMATED_RE.test(d) };
}

/** Compatibilidade com os testes: só a URL. */
export function acceptable(p: Page | undefined, fiction: boolean, name: string, mode: "exact" | "redirect" | "search") {
  return matchPage(p, fiction, name, mode)?.thumb ?? null;
}

type HitMap = Map<string, Hit | null | undefined>;

/** Título exato (com redirecionamentos) para vários nomes numa chamada. */
async function exactBatch(lang: string, names: string[], fiction: boolean, out: HitMap) {
  for (let i = 0; i < names.length; i += 50) {
    const chunk = names.slice(i, i + 50);
    const data = await api(lang, { action: "query", titles: chunk.join("|"), redirects: "1", ...COMMON });
    if (!data?.query) { chunk.forEach((n) => out.has(n) || out.set(n, undefined)); continue; }
    const map = new Map<string, string>();
    for (const n of data.query.normalized ?? []) map.set(n.from, n.to);
    const redirect = new Map((data.query.redirects ?? []).map((r) => [r.from, r.to]));
    const pages = new Map((data.query.pages ?? []).map((p) => [p.title, p]));
    for (const name of chunk) {
      const t0 = map.get(name) ?? name;
      const t = redirect.get(t0) ?? t0;
      const hit = matchPage(pages.get(t), fiction, name, t === t0 ? "exact" : "redirect");
      if (hit) out.set(name, hit);
      else if (!out.get(name)) out.set(name, null);
    }
  }
}

async function search(lang: string, query: string, name: string, fiction: boolean) {
  const data = await api(lang, { action: "query", generator: "search", gsrsearch: query, gsrlimit: "4", ...COMMON });
  if (!data) return undefined;
  const pages = [...(data.query?.pages ?? [])].sort((a, b) => (a.index ?? 99) - (b.index ?? 99));
  for (const p of pages) {
    const hit = matchPage(p, fiction, name, "search");
    if (hit) return hit;
  }
  return null;
}

/** URL da miniatura de um arquivo do Wikimedia Commons (sem chamada extra). */
export function commonsThumb(file: string) {
  const f = file.replace(/ /g, "_");
  const ext = (f.split(".").pop() ?? "").toLowerCase();
  if (!["jpg", "jpeg", "png", "gif", "webp", "svg"].includes(ext)) return null;
  const h = createHash("md5").update(f, "utf8").digest("hex");
  const enc = encodeURIComponent(f);
  return `https://upload.wikimedia.org/wikipedia/commons/thumb/${h[0]}/${h.slice(0, 2)}/${enc}/${THUMB}px-${enc}${ext === "svg" ? ".png" : ""}`;
}

/** Endereços oficiais das miniaturas no Commons (um pedido para até 50 arquivos). */
async function commonsUrls(files: string[]) {
  const out = new Map<string, string>();
  const fake = process.env.WIKI_API_BASE;
  const base = fake ? `${fake}/commons` : "https://commons.wikimedia.org";
  for (let i = 0; i < files.length; i += 50) {
    const chunk = files.slice(i, i + 50);
    const qs = new URLSearchParams({ action: "query", format: "json", formatversion: "2", prop: "imageinfo",
      iiprop: "url", iiurlwidth: THUMB, titles: chunk.map((f) => `File:${f}`).join("|") });
    try {
      const res = await fetch(`${base}/w/api.php?${qs}`, { headers: { "User-Agent": UA, "Api-User-Agent": UA },
        signal: AbortSignal.timeout(7000), cache: "no-store" });
      if (!res.ok) continue;
      const data = (await res.json()) as { query?: { normalized?: { from: string; to: string }[];
        pages?: { title: string; imageinfo?: { thumburl?: string }[] }[] } };
      const byTitle = new Map((data.query?.pages ?? []).map((p) => [p.title, p.imageinfo?.[0]?.thumburl]));
      const norm = new Map((data.query?.normalized ?? []).map((n) => [n.from, n.to]));
      for (const f of chunk) {
        const t = norm.get(`File:${f}`) ?? `File:${f}`;
        const u = byTitle.get(t);
        if (u && u.startsWith("https://upload.wikimedia.org/")) out.set(f, u);
      }
    } catch { /* usa o endereço calculado */ }
  }
  return out;
}

type Wd = { img: string | null; human: boolean; anim: boolean; live: boolean; actorImg: string | null };

/** Uma consulta ao Wikidata para vários itens: retrato, se é pessoa, ator que interpreta. */
async function wikidata(qids: string[]): Promise<Map<string, Wd> | undefined> {
  const out = new Map<string, Wd>();
  if (!qids.length) return out;
  const endpoint = process.env.WIKIDATA_SPARQL || "https://query.wikidata.org/sparql";
  for (let i = 0; i < qids.length; i += 50) {
    const chunk = qids.slice(i, i + 50);
    const q = `SELECT ?item ?img ?human ?anim ?live ?pimg WHERE {
  VALUES ?item { ${chunk.map((x) => `wd:${x}`).join(" ")} }
  OPTIONAL { ?item wdt:P18 ?img }
  BIND(EXISTS { ?item wdt:P31 wd:Q5 } AS ?human)
  BIND(EXISTS { ?item wdt:P31/wdt:P279* wd:Q15711870 } AS ?anim)
  BIND(EXISTS { VALUES ?lc { wd:Q15773317 wd:Q15773347 } ?item wdt:P31/wdt:P279* ?lc } AS ?live)
  OPTIONAL { ?item wdt:P175 ?p . ?p wdt:P31 wd:Q5 ; wdt:P18 ?pimg . FILTER NOT EXISTS { ?p wdt:P106 wd:Q2405480 } }
}`;
    try {
      const res = await fetch(`${endpoint}?${new URLSearchParams({ query: q, format: "json" })}`, {
        headers: { "User-Agent": UA, Accept: "application/sparql-results+json" },
        signal: AbortSignal.timeout(10000),
        cache: "no-store",
      });
      if (!res.ok) return undefined;
      const data = (await res.json()) as { results: { bindings: Record<string, { value: string }>[] } };
      const file = (v?: { value: string }) => (v ? decodeURIComponent(v.value.split("/").pop() ?? "") : null);
      for (const b of data.results.bindings) {
        const id = b.item.value.split("/").pop()!;
        const cur = out.get(id);
        out.set(id, {
          img: cur?.img ?? file(b.img),
          human: b.human?.value === "true",
          anim: b.anim?.value === "true",
          live: b.live?.value === "true",
          actorImg: cur?.actorImg ?? file(b.pimg),
        });
      }
    } catch {
      return undefined;
    }
  }
  return out;
}

/** Melhor imagem para uma página identificada: devolve a URL ou o arquivo do Commons ("file:..."). */
function pick(hit: Hit, wd: Wd | undefined): string | null {
  if (wd) {
    if (wd.human && wd.img) return `file:${wd.img}`; // retrato da pessoa (evita logos, capas etc.)
    // personagem com ator (filme/série live-action): foto do ator
    if (!wd.human && !wd.anim && wd.actorImg && (wd.live || !hit.animatedDesc)) return `file:${wd.actorImg}`;
    return hit.thumb ?? (wd.img ? `file:${wd.img}` : null);
  }
  return hit.thumb;
}

/**
 * Resolve fotos para uma lista de nomes de uma mesma categoria.
 * Devolve Map nome -> url | null (não encontrado) | undefined (falha temporária).
 */
export async function findImages(names: string[], category?: string | null) {
  const started = Date.now();
  const { fiction, hint } = categoryKind(category);
  const hits: HitMap = new Map();
  const out = new Map<string, string | null | undefined>();
  const unique = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
  // nomes com "(...)" quase nunca são títulos exatos: vão direto para a busca
  const plain = unique.filter((n) => !n.includes("("));

  await exactBatch("pt", plain, fiction, hits);
  // Wikipédia recusou (excesso de requisições)? Não insiste agora: tudo fica para depois.
  if (plain.length && plain.every((n) => hits.get(n) === undefined)) {
    for (const n of unique) out.set(n, undefined);
    return out;
  }
  const missingPt = plain.filter((n) => !hits.get(n));
  if (missingPt.length) await exactBatch("en", missingPt, fiction, hits);

  let budget = MAX_SEARCHES;
  for (const name of unique) {
    if (hits.get(name)) continue;
    if (budget <= 0 || Date.now() - started > TIME_BUDGET_MS) { hits.set(name, undefined); continue; } // fica para a próxima chamada
    budget--;
    await new Promise((r) => setTimeout(r, 300)); // ritmo gentil com a API
    const q = `${name.replace(/[()]/g, " ")} ${hint}`.replace(/\s+/g, " ").trim();
    let hit = await search("pt", q, name, fiction);
    if (hit === null) hit = await search("en", q.replace(/ personagem$/, " character"), name, fiction);
    hits.set(name, hit);
  }

  const qids = [...new Set([...hits.values()].map((h) => h?.qid).filter((q): q is string => !!q))];
  const wd = await wikidata(qids);
  const picked = new Map<string, string | null>();
  for (const name of unique) {
    const hit = hits.get(name);
    if (hit) picked.set(name, pick(hit, hit.qid ? wd?.get(hit.qid) : undefined));
  }
  const files = [...new Set([...picked.values()].filter((v): v is string => !!v?.startsWith("file:")).map((v) => v.slice(5).replace(/_/g, " ")))];
  const official = await commonsUrls(files);
  for (const name of unique) {
    const hit = hits.get(name);
    if (!hit) { out.set(name, hit); continue; } // null ou undefined
    let url = picked.get(name) ?? null;
    if (url?.startsWith("file:")) {
      const f = url.slice(5).replace(/_/g, " ");
      url = official.get(f) ?? commonsThumb(f) ?? hit.thumb;
    }
    // sem imagem na página e o Wikidata não respondeu: tenta de novo depois
    out.set(name, url ?? (wd === undefined && hit.qid ? undefined : null));
  }
  return out;
}
