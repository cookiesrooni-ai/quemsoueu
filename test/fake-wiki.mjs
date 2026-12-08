// Emulador mínimo da Wikipédia, Wikidata (SPARQL) e Commons para os testes.
// Todo título vira uma "pessoa" cujo retrato no Wikidata é "<título>.jpg"; o
// Commons devolve a miniatura https://upload.wikimedia.org/fake/<slug>.jpg
import http from "node:http";

export const queried = [];
export const sparqlCalls = [];
export const commonsCalls = [];
export const photoUrl = (name) => `https://upload.wikimedia.org/fake/${encodeURIComponent(name.replace(/\s+/g, "_"))}.jpg`;

export function startFakeWiki(port = 54323) {
  const qidTitle = new Map();
  let seq = 0;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const json = (o, type = "application/json") => { res.writeHead(200, { "content-type": type }); res.end(JSON.stringify(o)); };
    if (url.pathname === "/sparql") {
      const ids = [...(url.searchParams.get("query") ?? "").matchAll(/wd:(Q9\d+)/g)].map((m) => m[1]);
      sparqlCalls.push(ids);
      return json({ results: { bindings: ids.map((id) => ({
        item: { value: `http://www.wikidata.org/entity/${id}` },
        img: { value: `http://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(qidTitle.get(id) + ".jpg")}` },
        human: { value: "true" }, anim: { value: "false" }, live: { value: "false" },
      })) } }, "application/sparql-results+json");
    }
    if (url.pathname.startsWith("/commons/")) {
      const titles = (url.searchParams.get("titles") ?? "").split("|").filter(Boolean);
      commonsCalls.push(titles);
      return json({ query: { pages: titles.map((t) => ({ title: t, imageinfo: [{ thumburl: photoUrl(t.replace(/^File:/, "").replace(/\.jpg$/, "")) }] })) } });
    }
    const titles = url.searchParams.get("titles");
    const search = url.searchParams.get("gsrsearch");
    const names = titles ? titles.split("|") : search ? [search] : [];
    queried.push(...names);
    const pages = names.map((t, i) => {
      const qid = `Q9${1000 + seq++}`;
      qidTitle.set(qid, t);
      return { title: t, index: i + 1, description: "personagem fictício",
        thumbnail: { source: `https://upload.wikimedia.org/fake/pagina-${encodeURIComponent(t)}.jpg` }, pageprops: { wikibase_item: qid } };
    });
    json({ batchcomplete: true, query: { pages } });
  });
  return new Promise((resolve) => server.listen(port, () => resolve(server)));
}
