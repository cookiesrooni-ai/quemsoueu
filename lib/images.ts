import "server-only";

// Busca fotos de personagens na Wikipédia (pt, depois en), NO SERVIDOR.
// Estratégia gentil com a API: título exato em lote (até 50 por chamada) e,
// para o que sobrar, algumas buscas individuais.
// Resultado por nome: string (URL em upload.wikimedia.org), null (não achou)
// ou undefined (falha temporária — tentar de novo depois, não gravar).

const UA = process.env.WIKIMEDIA_USER_AGENT || "QuemSouEu/1.0 (jogo de adivinhacao presencial)";
const THUMB = "320";
const MAX_SEARCHES = 12;

type Page = {
  title: string;
  index?: number;
  missing?: boolean;
  description?: string;
  thumbnail?: { source: string };
  pageprops?: { disambiguation?: string };
};

const FICTION_RE = /personagem|character|fictional|fict[ií]ci|filme|film|s[ée]rie|series|anime|mang[áa]|desenho|cartoon|anima[çc][ãa]o|animated|jogo|game|super-?her|superhero|vil[ãa]o|villain|mascote|mascot|disney|pixar|marvel|dc comics|star wars|harry potter/i;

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
      signal: AbortSignal.timeout(8000),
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

function acceptable(p: Page | undefined, fiction: boolean) {
  if (!p || p.missing || !p.thumbnail?.source || p.pageprops?.disambiguation !== undefined) return null;
  if (!p.thumbnail.source.startsWith("https://upload.wikimedia.org/")) return null;
  if (fiction && !(FICTION_RE.test(p.description ?? "") || FICTION_RE.test(p.title))) return null;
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
      let t = map.get(name) ?? name;
      t = redirect.get(t) ?? t;
      const url = acceptable(pages.get(t), fiction);
      if (url) out.set(name, url);
      else if (!out.get(name)) out.set(name, null);
    }
  }
}

async function search(lang: string, query: string, fiction: boolean) {
  const data = await api(lang, { action: "query", generator: "search", gsrsearch: query, gsrlimit: "4", ...COMMON });
  if (!data) return undefined;
  const pages = [...(data.query?.pages ?? [])].sort((a, b) => (a.index ?? 99) - (b.index ?? 99));
  for (const p of pages) {
    const url = acceptable(p, fiction);
    if (url) return url;
  }
  return null;
}

/**
 * Resolve fotos para uma lista de nomes de uma mesma categoria.
 * Devolve Map nome -> url | null (não encontrado) | undefined (falha temporária).
 */
export async function findImages(names: string[], category?: string | null) {
  const { fiction, hint } = categoryKind(category);
  const out = new Map<string, string | null | undefined>();
  const unique = [...new Set(names.map((n) => n.trim()).filter(Boolean))];
  // nomes com "(...)" quase nunca são títulos exatos: vão direto para a busca
  const plain = unique.filter((n) => !n.includes("("));

  await exactBatch("pt", plain, fiction, out);
  const missingPt = plain.filter((n) => !out.get(n));
  if (missingPt.length) await exactBatch("en", missingPt, fiction, out);

  let budget = MAX_SEARCHES;
  for (const name of unique) {
    if (out.get(name)) continue;
    if (budget <= 0) { out.set(name, undefined); continue; } // fica para a próxima chamada
    budget--;
    const q = `${name.replace(/[()]/g, " ")} ${hint}`.replace(/\s+/g, " ").trim();
    let url = await search("pt", q, fiction);
    if (url === null) url = await search("en", q.replace(/ personagem$/, " character"), fiction);
    out.set(name, url);
  }
  return out;
}
