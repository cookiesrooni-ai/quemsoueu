// Emulador da API de mensagens (streaming SSE) para testar a rota de IA sem custo.
// Devolve nomes inéditos "Personagem IA N" + 1 duplicado proposital ("Tio Zé").
import http from "node:http";

let counter = 0;
export const generated = [];
export function startFakeAnthropic(port = 54322) {
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const j = JSON.parse(body || "{}");
    const prompt = JSON.stringify(j.messages ?? []);
    const n = Number(/exatamente (\d+)/.exec(prompt)?.[1] ?? 10);
    const names = ["Tio Zé"];
    for (let i = 0; i < n - 1; i++) { const name = `Personagem IA ${++counter}`; names.push(name); generated.push(name); }
    const text = JSON.stringify({ names });
    res.writeHead(200, { "content-type": "text/event-stream" });
    const ev = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    ev("message_start", { message: { id: "msg_fake", type: "message", role: "assistant", model: j.model, content: [],
      stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } });
    ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    ev("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
    ev("content_block_stop", { index: 0 });
    ev("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 100 } });
    ev("message_stop", {});
    res.end();
  });
  return new Promise((r) => server.listen(port, () => r(server)));
}
