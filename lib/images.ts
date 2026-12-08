import "server-only";

// Busca fotos de personagens na Wikipédia (pt, depois en), NO SERVIDOR.
// Estratégia gentil com a API: título exato em lote (até 50 por chamada) e,
// para o que sobrar, algumas buscas individuais.
// Resultado por nome: string (URL em upload.wikimedia.org), null (não achou)
// ou undefined (falha temporária — tentar de novo depois, não gravar).

const UA = process.env.WIKIMEDIA_USER_AGENT || "QuemSouEu/1.0 (jogo de adivinhacao presencial)";
const THUMB = "320";
const MAX_SEARCHES = 10;
const TIME_BUDGET_MS = 35_000; // para caber no limite da função na Vercel

type Page = {
  title: string;
  index?: number;
  missing?: boolean;
  description?: string;
  thumbnail?: { source: string };
  pageprops?: { disambiguation?: string };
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

const COMMON = { prop: "pageimages|pageprops|description", piprop: "thumbnail", pithumbsize: THUMB, pilicense: "any", ppprop: "disambiguation" };

const NOT_PERSON_RE = /^(filme|film|s[ée]rie|series|telenovela|novela|[áa]lbum|album|single|can[çc][ãa]o|song|jogo eletr|video game|livro|book|banda|band|programa|clube|club|time|team|empresa|company|cidade|city|munic[ií]pio)\b/i;
const CHARACTER_RE = /personagem|character|fictional|fict[ií]ci|mascote|mascot|super-?her|superhero|vil[ãa]o|villain/i;

/**
 * Página aceitável como foto de "name"?
 *   exact    — o próprio título pedido existe: confia (o nome é o título).
 *   redirect — a Wikipédia redirecionou (ex.: "Faustão" → "Fausto Silva"):
 *              aceita se o título bate ou se a página é de pessoa/personagem.
 *   search   — resultado de busca: o título TEM que bater com o nome.
 * Em nenhum caso aceita página de filme/série/álbum como foto de pessoa.
 */
export function acceptable(p: Page | undefined, fiction: boolean, name: string, mode: "exact" | "redirect" | "search") {
  if (!p || p.missing || !p.thumbnail?.source || p.pageprops?.disambiguation !== undefined) return null;
  if (!p.thumbnail.source.startsWith("https://upload.wikimedia.org/")) return null;
  const d = p.description ?? "";
  const isCharacter = CHARACTER_RE.test(d) || /\((personagem|character)/i.test(p.title);
  const isPerson = PERSON_RE.test(d);
  if (!fiction && NOT_PERSON_RE.test(d)) return null;
  if (fiction && d && !(FICTION_RE.test(d) || isPerson)) return null;
  // personagem: não usar cartaz do filme/série quando o título não é o nome
  const titleOk = titleMatches(name, p.title, mode === "search");
  if (mode === "search" && !titleOk) return null;
  // redirecionamento é curado pela Wikipédia: para pessoas basta não ser filme/álbum (já filtrado acima)
  if (mode === "redirect" && fiction && !titleOk && !isCharacter) return null;
  return p.thumbnail.source;
}

/** Título exato (com redirecionamentos) para vários nomes numa chamada. */
async function exactBatch(lang: string, names: string[], fiction: boolean, out: Map<string, string | null | undefined>) {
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
      const url = acceptable(pages.get(t), fiction, name, t === t0 ? "exact" : "redirect");
      if (url) out.set(name, url);
      else if (!out.get(name)) out.set(name, null);
    }
  }
}

async function search(lang: string, query: string, name: string, fiction: boolean) {
  const data = await api(lang, { action: "query", generator: "search", gsrsearch: query, gsrlimit: "4", ...COMMON });
  if (!data) return undefined;
  const pages = [...(data.query?.pages ?? [])].sort((a, b) => (a.index ?? 99) - (b.index ?? 99));
  for (const p of pages) {
    const url = acceptable(p, fiction, name, "search");
    if (url) return url;
  }
  return null;
}

/**
 * Resolve fotos para uma lista de nomes de uma mesma categoria.
 * Devolve Map nome -> url | null (não encontrado) | undefined (falha temporária).
 */
export async function findImages(names: string[], category?: string | null) {
  const started = Date.now();
  const { fiction, hint } = categoryKind(category);
  const out = new Map<string, string | null | undefined>();
  const unique = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
  // nomes com "(...)" quase nunca são títulos exatos: vão direto para a busca
  const plain = unique.filter((n) => !n.includes("("));

  await exactBatch("pt", plain, fiction, out);
  // Wikipédia recusou (excesso de requisições)? Não insiste agora: tudo fica para depois.
  if (plain.length && plain.every((n) => out.get(n) === undefined)) {
    for (const n of unique) out.set(n, undefined);
    return out;
  }
  const missingPt = plain.filter((n) => !out.get(n));
  if (missingPt.length) await exactBatch("en", missingPt, fiction, out);

  let budget = MAX_SEARCHES;
  for (const name of unique) {
    if (out.get(name)) continue;
    if (budget <= 0 || Date.now() - started > TIME_BUDGET_MS) { out.set(name, undefined); continue; } // fica para a próxima chamada
    budget--;
    await new Promise((r) => setTimeout(r, 300)); // ritmo gentil com a API
    const q = `${name.replace(/[()]/g, " ")} ${hint}`.replace(/\s+/g, " ").trim();
    let url = await search("pt", q, name, fiction);
    if (url === null) url = await search("en", q.replace(/ personagem$/, " character"), name, fiction);
    out.set(name, url);
  }
  return out;
}
