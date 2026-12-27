import { getPublicKeyAsync, signAsync, utils } from "@noble/ed25519";
import { base58 } from "@scure/base";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  challenge: null as Record<string, unknown> | null,
  consumedRow: null as { id: string } | null,
  adminWrites: [] as string[],
}));

// Chainable query stub: every filter returns itself, terminal calls resolve.
function query(result: unknown) {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq"]) q[m] = () => q;
  q.single = q.maybeSingle = async () => ({ data: result, error: null });
  q.then = (resolve: (v: unknown) => void) => resolve({ data: null, error: null });
  return q;
}

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "u1" } } }) },
    // Only reads are allowed on the player's session: no insert/update here.
    from: () => query(state.challenge),
  }),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabaseClient: () => ({
    from: (table: string) => ({
      select: () => query(null),
      update: () => {
        state.adminWrites.push(`update:${table}`);
        return query(table === "wallet_link_challenges" ? state.consumedRow : null);
      },
      insert: () => {
        state.adminWrites.push(`insert:${table}`);
        return query({ id: "link1" });
      },
    }),
  }),
}));

vi.mock("@/lib/wager/rate-limit-guard", () => ({ rateLimitGuard: async () => null }));

import { POST } from "@/app/api/wallet/verify/route";

async function send(signedMessage = "hello") {
  const secret = utils.randomSecretKey();
  const wallet = await getPublicKeyAsync(secret);
  state.challenge = {
    id: "c1",
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    consumed: false,
    domain: "winscore.test",
    cluster: "devnet",
    wallet_address: `\\x${Buffer.from(wallet).toString("hex")}`,
    message_text: "hello",
  };
  const signature = await signAsync(new TextEncoder().encode(signedMessage), secret);
  return POST(
    new Request("https://winscore.test/api/wallet/verify", {
      method: "POST",
      headers: { host: "winscore.test" },
      body: JSON.stringify({
        challengeId: "c1",
        signature: [...signature],
        walletAddress: base58.encode(wallet),
      }),
    }),
  );
}

describe("POST /api/wallet/verify", () => {
  beforeEach(() => {
    state.consumedRow = { id: "c1" };
    state.adminWrites = [];
  });

  it("links the wallet once the signature is proven", async () => {
    expect((await send()).status).toBe(201);
    expect(state.adminWrites).toContain("insert:wallet_links");
  });

  it("rejects a challenge another request already consumed", async () => {
    state.consumedRow = null;
    expect((await send()).status).toBe(409);
    expect(state.adminWrites).not.toContain("insert:wallet_links");
  });

  it("writes nothing when the signature is wrong", async () => {
    expect((await send("other")).status).toBe(403);
    expect(state.adminWrites).toEqual([]);
  });
});
