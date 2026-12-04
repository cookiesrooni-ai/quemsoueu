import "server-only";
import Anthropic from "@anthropic-ai/sdk";

export const AI_MODEL = process.env.AI_MODEL || "claude-opus-5-5";
export const AI_BATCH = 100; // nomes por chamada (o cliente repete até atingir o total pedido)

export function normName(s: string) {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").trim().replace(/\s+/g, " ").toLowerCase();
}

const SCHEMA = {
  type: "object",
  properties: { names: { type: "array", items: { type: "string" } } },
  required: ["names"],
  additionalProperties: false,
} as const;

const SYSTEM = `Você abastece a biblioteca de um jogo presencial de adivinhação ("Quem sou eu?").
Cada nome vira um cartão: um jogador recebe o nome sem vê-lo e tenta adivinhá-lo fazendo perguntas de sim/não.
Regras para a lista:
- Somente nomes muito reconhecíveis pelo público brasileiro em geral; evite nomes obscuros ou de nicho.
- Misture personalidades e personagens brasileiros e internacionais, de diferentes épocas.
- Respeite estritamente o tema da categoria.
- Um nome por item, na forma mais conhecida (ex.: "Ronaldinho Gaúcho", "Homem-Aranha"). Use a grafia usada no Brasil.
- Se houver ambiguidade, acrescente um desambiguador curto entre parênteses, ex.: "Steve (Minecraft)".
- Sem repetições e sem nenhum nome da lista de "já cadastrados".
- Não inclua descrições, numeração ou comentários: apenas os nomes.`;

export async function generateNames(opts: {
  category: string;
  hint?: string | null;
  count: number;
  exclude: string[];
}): Promise<string[]> {
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new Error("ANTHROPIC_API_KEY não configurada no servidor.");
  }
  const client = new Anthropic();
  const count = Math.max(1, Math.min(AI_BATCH, Math.floor(opts.count)));
  const exclude = opts.exclude.slice(-3000);

  const prompt = [
    `Categoria: ${opts.category}`,
    opts.hint ? `Descrição da categoria: ${opts.hint}` : null,
    `Gere exatamente ${count} nomes novos para esta categoria.`,
    exclude.length ? `Já cadastrados (NÃO repita nenhum destes):\n${exclude.join("; ")}` : `Nenhum nome cadastrado ainda.`,
  ].filter(Boolean).join("\n\n");

  const stream = client.beta.messages.stream({
    model: AI_MODEL,
    max_tokens: 16000,
    system: SYSTEM,
    messages: [{ role: "user", content: prompt }],
    output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
    // fallback automático no servidor caso o modelo recuse a solicitação
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
  });
  const msg = await stream.finalMessage();
  if (msg.stop_reason === "refusal") throw new Error("A IA recusou gerar esta lista. Tente outra descrição de categoria.");

  const text = msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("Resposta da IA em formato inesperado. Tente novamente.");
  }
  const names = (parsed as { names?: unknown }).names;
  if (!Array.isArray(names)) throw new Error("Resposta da IA sem lista de nomes.");
  return names.filter((n): n is string => typeof n === "string");
}

/** Remove vazios, longos demais, duplicados internos e nomes já existentes. */
export function dedupeAgainst(names: string[], existing: string[]) {
  const seen = new Set(existing.map(normName));
  const out: string[] = [];
  let removed = 0;
  for (const raw of names) {
    const name = raw.trim().replace(/\s+/g, " ");
    const n = normName(name);
    if (!n || name.length > 120 || seen.has(n)) { removed++; continue; }
    seen.add(n);
    out.push(name);
  }
  return { names: out, removed };
}
