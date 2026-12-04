import { notFound } from "next/navigation";
import { requireHostPage } from "@/lib/auth";
import RoomClient, { type RoomData } from "./RoomClient";

export const dynamic = "force-dynamic";

export default async function RoomPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { supabase } = await requireHostPage();
  const [{ data: room, error }, { data: cats }] = await Promise.all([
    supabase.rpc("admin_get_room", { p_room: id }),
    supabase.rpc("admin_list_categories"),
  ]);
  if (error || !room) notFound();
  return <RoomClient initial={room as RoomData} categories={cats ?? []} />;
}
