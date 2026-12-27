import "server-only";
import { cache } from "react";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export type AdminAccess = "signed-out" | "forbidden" | "admin";

// Who is asking, for the admin area. Memoized per request so the layout, the
// page and its metadata share one session + profile lookup. Any lookup problem
// resolves to a non-admin answer.
export const getAdminAccess = cache(async (): Promise<AdminAccess> => {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return "signed-out";
  const { data: profile } = await supabase
    .from("profiles")
    .select("is_admin")
    .eq("id", user.id)
    .single();
  return profile?.is_admin ? "admin" : "forbidden";
});

// Server-action guard: call it first, before reading input or creating a
// service-role client.
export async function assertAdmin(): Promise<void> {
  const access = await getAdminAccess();
  if (access === "signed-out") throw new Error("Not signed in");
  if (access !== "admin") throw new Error("Admin only");
}
