// Emulador mínimo da API da Wikipédia (action=query) para os testes.
// Todo título ganha uma "foto" https://upload.wikimedia.org/fake/<slug>.jpg
import http from "node:http";

export const queried = [];
export const sparqlCalls = [];
export const photoUrl = (name) => `https://upload.wikimedia.org/fake/${encodeURIComponent(name.replace(/\s+/g, "_"))}.jpg`;

export function startFakeWiki(port = 54323) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname === "/sparql") {
      // Wikidata: responde os itens sem retrato -> o app usa a imagem da página
      const ids = [...(url.searchParams.get("query") ?? "").matchAll(/wd:(Q9\d+)/g)].map((m) => m[1]);
      sparqlCalls.push(ids);
      res.writeHead(200, { "content-type": "application/sparql-results+json" });
      return res.end(JSON.stringify({ results: { bindings: ids.map((id) => ({
        item: { value: `http://www.wikidata.org/entity/${id}` }, human: { value: "false" }, anim: { value: "false" }, live: { value: "false" },
      })) } }));
    }
    const titles = url.searchParams.get("titles");
    const search = url.searchParams.get("gsrsearch");
    const names = titles ? titles.split("|") : search ? [search] : [];
    queried.push(...names);
    const pages = names.map((t, i) => ({
      title: t, index: i + 1, description: "personagem fictício",
      thumbnail: { source: photoUrl(t), width: 320, height: 400 },
      pageprops: { wikibase_item: `Q9${1000 + queried.length + i}` },
    }));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ batchcomplete: true, query: { pages } }));
  });
  return new Promise((resolve) => server.listen(port, () => resolve(server)));
}
