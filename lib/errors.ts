export type ActionResult<T = unknown> = { ok: true; data: T } | { ok: false; error: string };

export function friendlyError(e: unknown): string {
  if (e && typeof e === "object" && "message" in e) {
    const msg = String((e as { message: unknown }).message);
    if (/permission denied|JWT|not authenticated/i.test(msg)) return "Sessão expirada ou sem permissão. Entre novamente.";
    return msg;
  }
  return "Erro inesperado";
}
