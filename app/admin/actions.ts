"use server";

import { redirect } from "next/navigation";
import { createHostClient } from "@/lib/supabase/server";
import { friendlyError, type ActionResult } from "@/lib/errors";

// Funções administrativas que o painel pode chamar. Cada uma também verifica
// is_host() / dono da sala DENTRO do banco — esta lista é só uma camada extra.
const ALLOWED = new Set([
  "admin_list_categories", "admin_save_category", "admin_delete_category",
  "admin_list_characters", "admin_save_character", "admin_delete_characters",
  "admin_set_characters_active", "admin_hidden_action", "admin_import_characters",
  "admin_list_rooms", "admin_create_room", "admin_update_room", "admin_delete_room",
  "admin_get_room", "admin_add_participant", "admin_remove_participant",
  "admin_regenerate_link", "admin_revoke_link", "admin_exclude_character",
  "admin_start_draw", "admin_end_room", "admin_restart_room",
  "admin_redraw", "admin_next_turn", "admin_set_turn", "admin_reorder_participants",
  "admin_set_character_image", "admin_mark_win", "admin_undo_win", "admin_reset_scores",
  "admin_set_play_mode",
]);

export async function adminRpc<T = unknown>(fn: string, args: Record<string, unknown> = {}): Promise<ActionResult<T>> {
  if (!ALLOWED.has(fn)) return { ok: false, error: "Operação não permitida" };
  try {
    const supabase = await createHostClient();
    const { data, error } = await supabase.rpc(fn, args);
    if (error) return { ok: false, error: friendlyError(error) };
    return { ok: true, data: data as T };
  } catch (e) {
    return { ok: false, error: friendlyError(e) };
  }
}

export async function createRoomAction(formData: FormData) {
  const name = String(formData.get("name") ?? "").trim() || "Partida";
  const mode = String(formData.get("mode") ?? "all");
  const max = Number(formData.get("max") ?? 12);
  const cats = formData.getAll("categories").map(String);
  const r = await adminRpc<{ id: string }>("admin_create_room", {
    p_name: name, p_mode: mode, p_categories: cats.length ? cats : null, p_max: max,
  });
  if (!r.ok) redirect(`/admin?erro=${encodeURIComponent(r.error)}`);
  const playMode = formData.get("play_mode") === "online" ? "online" : "offline";
  if (playMode === "online") {
    const m = await adminRpc("admin_set_play_mode", { p_room: r.data.id, p_mode: playMode, p_turn_seconds: Number(formData.get("turn_seconds") ?? 90) });
    if (!m.ok) redirect(`/admin/rooms/${r.data.id}`);
  }
  redirect(`/admin/rooms/${r.data.id}`);
}

export async function logoutAction() {
  const supabase = await createHostClient();
  await supabase.auth.signOut();
  redirect("/");
}
