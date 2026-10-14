import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";
import type { Database } from "@/lib/database.types";

const leagueClients = new Map<string, SupabaseClient<Database>>();

// `leagueSlug` sends the `x-league` header, as the server and public clients
// do. Without it `active_competition_id()` falls back to the default
// competition, so a league-scoped view read from the browser would return
// another league's rows.
//
// A league client opts out of @supabase/ssr's browser singleton: the singleton
// is whichever client was created first, so a header passed to a later call
// would be silently dropped. One client per league is kept instead.
export function createBrowserSupabaseClient(leagueSlug?: string): SupabaseClient<Database> {
  if (!leagueSlug) return createBrowserClient<Database>(env.supabaseUrl, env.supabaseAnonKey);
  let client = leagueClients.get(leagueSlug);
  if (!client) {
    client = createBrowserClient<Database>(env.supabaseUrl, env.supabaseAnonKey, {
      isSingleton: false,
      global: { headers: { "x-league": leagueSlug } },
    });
    leagueClients.set(leagueSlug, client);
  }
  return client;
}
