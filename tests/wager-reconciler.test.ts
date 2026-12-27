import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { type Address, getAddressEncoder } from "@solana/kit";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ENTRY_DISCRIMINATOR, ENTRY_SIZE, entryAccountMismatch } from "@/lib/wager/entry-account";

const PROGRAM = "9q5fBczvg3XYipRmxY5tt3axGgNQfYtGeaDpbMHMLkmi";
const WALLET = "F9MExz4uRABpskYCJMgWzgLBYrVk7Z5yxCnALwu6EZ9B";
const OTHER = "So11111111111111111111111111111111111111112";
const GROUP = "11111111-1111-4111-8111-111111111111";
const ROUND = "22222222-2222-4222-8222-222222222222";
const STAKE = 1_000_000n;

const h = vi.hoisted(() => ({
  intents: [] as unknown[],
  filters: [] as unknown[][],
  accounts: [] as unknown[],
  persist: vi.fn(),
  refresh: vi.fn(),
  round: {} as Record<string, unknown>,
  check: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabaseClient: () => ({
    from: (table: string) => {
      const query: Record<string, unknown> = {};
      for (const method of ["select", "order", "eq", "neq", "or", "limit"]) {
        query[method] = (...args: unknown[]) => {
          h.filters.push([method, ...args]);
          return query;
        };
      }
      query.single = async () => ({ data: h.round, error: null });
      query.then = (resolve: (value: unknown) => void) =>
        resolve({ data: table === "wager_intents" ? h.intents : [], error: null });
      return query;
    },
  }),
}));
vi.mock("@solana/kit", async (original) => ({
  ...(await original<typeof import("@solana/kit")>()),
  createSolanaRpc: () => ({
    getMultipleAccounts: () => ({
      send: async () => ({ context: { slot: 7n }, value: h.accounts }),
    }),
  }),
}));
vi.mock("@/lib/wager/verify-entry", () => ({ persistVerifiedEntry: h.persist }));
vi.mock("@/lib/wager/round-totals", () => ({ refreshRoundTotals: h.refresh }));
vi.mock("@/lib/wager/round-account", () => ({
  checkOnChainRound: h.check,
  expectedRoundAuthorities: async () => ({ authority: OTHER, settlementAuthority: OTHER }),
}));

const { reconcileWagerEntries } = await import("@/lib/wager/reconciler");
const { syncRoundPot } = await import("@/lib/wager/settlement");
const { deriveWagerRoundPda } = await import("@/lib/wager/pda");

const pubkey = (value: string) => new Uint8Array(getAddressEncoder().encode(value as Address));
const bytea = (bytes: Uint8Array) => `\\x${Buffer.from(bytes).toString("hex")}`;
const hashOf = (id: string) => new Uint8Array(createHash("sha256").update(id).digest());
const PICKS = new Uint8Array(32).fill(9);

function entryData(round: string, intentId: string, stake = STAKE): Uint8Array {
  const data = new Uint8Array(ENTRY_SIZE);
  data.set(ENTRY_DISCRIMINATOR, 0);
  data.set(pubkey(round), 8);
  data.set(pubkey(WALLET), 40);
  data.set(PICKS, 72);
  data.set(hashOf(intentId), 104);
  new DataView(data.buffer).setBigUint64(169, stake, true);
  return data;
}

const account = (data: Uint8Array, owner = PROGRAM) => ({
  owner,
  data: [Buffer.from(data).toString("base64"), "base64"],
});
const intent = (id: string) => ({
  id,
  group_id: GROUP,
  round_id: ROUND,
  pick_commitment: bytea(PICKS),
  wallet_links: { wallet_address: bytea(pubkey(WALLET)) },
  wager_rounds: { stake_base_units: Number(STAKE) },
});

let roundPda: string;

beforeEach(async () => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.filters.length = 0;
  roundPda = (await deriveWagerRoundPda(GROUP, ROUND)).address;
});

describe("entryAccountMismatch", () => {
  const expected = () => ({
    wagerRound: roundPda,
    entrant: WALLET,
    pickCommitment: PICKS,
    intentHash: hashOf("a"),
    stakeBaseUnits: STAKE,
  });

  it("uses the layout and discriminator in the IDL", () => {
    const idl = JSON.parse(readFileSync("solana/winscore-wager/idl/winscore_wager.json", "utf8"));
    const find = (list: Array<{ name: string }>) => list.find((x) => x.name === "Entry") as never;
    expect((find(idl.accounts) as { discriminator: number[] }).discriminator).toEqual([
      ...ENTRY_DISCRIMINATOR,
    ]);
    const { fields } = (find(idl.types) as { type: { fields: Array<{ name: string }> } }).type;
    expect(fields.map((f) => f.name)).toEqual([
      "wager_round",
      "entrant",
      "pick_commitment",
      "intent_hash",
      "state",
      "entry_pda",
      "stake_base_units",
      "bump",
    ]);
  });

  it("accepts only the exact entry", () => {
    const data = entryData(roundPda, "a");
    const check = (change: object, owner = PROGRAM) =>
      entryAccountMismatch(owner, PROGRAM, data, { ...expected(), ...change });
    expect(check({})).toBeNull();
    expect(check({}, OTHER)).toContain("not owned");
    expect(check({ wagerRound: OTHER })).toBe("round differs");
    expect(check({ entrant: OTHER })).toBe("entrant differs");
    expect(check({ pickCommitment: new Uint8Array(32) })).toBe("pick commitment differs");
    expect(check({ intentHash: hashOf("b") })).toBe("intent differs");
    expect(check({ stakeBaseUnits: 1n })).toBe("stake differs");
  });
});

describe("reconcileWagerEntries", () => {
  it("records matching entries, skips absent ones and counts mismatches", async () => {
    h.intents = [intent("a"), intent("b"), intent("c")];
    h.accounts = [account(entryData(roundPda, "a")), null, account(entryData(roundPda, "x"))];

    expect(await reconcileWagerEntries()).toEqual({ reconciled: 1, errors: 1 });
    expect(h.persist).toHaveBeenCalledTimes(1);
    expect(h.persist).toHaveBeenCalledWith(
      "a",
      null,
      expect.objectContaining({ stakeBaseUnits: "1000000", walletAddress: WALLET }),
    );
  });

  it("checks failed and unreported intents too when settling a round", async () => {
    h.intents = [];
    await reconcileWagerEntries({ wagerRoundId: "r" });
    expect(h.filters).toContainEqual(["eq", "wager_round_id", "r"]);
    expect(h.filters).toContainEqual(["neq", "state", "confirmed"]);
    expect(h.filters.some(([method]) => method === "limit" || method === "or")).toBe(false);
  });
});

describe("syncRoundPot", () => {
  beforeEach(() => {
    h.intents = [intent("a")];
    h.accounts = [account(entryData(roundPda, "a"))];
    h.round = {
      group_id: GROUP,
      round_id: ROUND,
      approved_mint: bytea(pubkey(OTHER)),
      approved_token_program: bytea(pubkey(OTHER)),
      stake_base_units: Number(STAKE),
      closes_at: new Date(Date.now() - 1000).toISOString(),
    };
    h.check.mockResolvedValue({ status: "ok", potTotal: 2n * STAKE });
  });

  it("recovers an unreported deposit so the pots match", async () => {
    h.refresh.mockResolvedValueOnce({ potTotal: STAKE });
    h.refresh.mockResolvedValueOnce({ potTotal: 2n * STAKE });
    await syncRoundPot("r");
    expect(h.persist).toHaveBeenCalledTimes(1);
  });

  it("does nothing more when the pots already match", async () => {
    h.refresh.mockResolvedValue({ potTotal: 2n * STAKE });
    await syncRoundPot("r");
    expect(h.persist).not.toHaveBeenCalled();
  });

  it("refuses to settle when the pots still differ or the round is not ours", async () => {
    h.refresh.mockResolvedValue({ potTotal: STAKE });
    await expect(syncRoundPot("r")).rejects.toThrow("Round is not ready to settle: the pot is");
    h.check.mockResolvedValue({ status: "mismatch", reason: "authority differs" });
    await expect(syncRoundPot("r")).rejects.toThrow("authority differs");
  });
});
