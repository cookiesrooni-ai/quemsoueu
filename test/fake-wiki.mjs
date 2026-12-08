// Emulador mínimo da API da Wikipédia (action=query) para os testes.
// Todo título ganha uma "foto" https://upload.wikimedia.org/fake/<slug>.jpg
import http from "node:http";

export const queried = [];
export const photoUrl = (name) => `https://upload.wikimedia.org/fake/${encodeURIComponent(name.replace(/\s+/g, "_"))}.jpg`;

export function startFakeWiki(port = 54323) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const titles = url.searchParams.get("titles");
    const search = url.searchParams.get("gsrsearch");
    const names = titles ? titles.split("|") : search ? [search] : [];
    queried.push(...names);
    const pages = names.map((t, i) => ({
      title: t, index: i + 1, description: "personagem fictício",
      thumbnail: { source: photoUrl(t), width: 320, height: 400 },
    }));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ batchcomplete: true, query: { pages } }));
  });
  return new Promise((resolve) => server.listen(port, () => resolve(server)));
}
