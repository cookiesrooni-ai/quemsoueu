import { requireHostPage } from "@/lib/auth";
import LibraryClient, { type Cat } from "./LibraryClient";

export const dynamic = "force-dynamic";

export default async function LibraryPage() {
  const { supabase } = await requireHostPage();
  const { data } = await supabase.rpc("admin_list_categories");
  return <LibraryClient initialCats={(data as Cat[]) ?? []} aiEnabled={Boolean(process.env.ANTHROPIC_API_KEY)} />;
}
