import { readFileSync } from "node:fs";
import { type Address, getAddressEncoder } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  type ExpectedRound,
  readPotTotal,
  WAGER_ROUND_DISCRIMINATOR,
  WAGER_ROUND_SIZE,
  wagerRoundMismatch,
} from "@/lib/wager/round-account";

const PROGRAM = "9q5fBczvg3XYipRmxY5tt3axGgNQfYtGeaDpbMHMLkmi";
const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const OTHER = "So11111111111111111111111111111111111111112";

const expected: ExpectedRound = {
  authority: "5WReDH2phKadrF1f6jzx7ddscKZVbtoZsNgZ2Egt1NuB",
  settlementAuthority: "F9MExz4uRABpskYCJMgWzgLBYrVk7Z5yxCnALwu6EZ9B",
  mint: "2iRUoo68otakZk8dTNyVJJVtvQAm7po62PFwRNQ7Dkjr",
  tokenProgram: TOKEN_PROGRAM,
  stakeBaseUnits: 1_000_000n,
};

const idl = JSON.parse(readFileSync("solana/winscore-wager/idl/winscore_wager.json", "utf8"));

type IdlType = string | { array: [string, number] } | { defined: { name: string } };

const PRIMITIVE_SIZES: Record<string, number> = { u8: 1, u16: 2, u64: 8, i64: 8, pubkey: 32 };

function sizeOf(type: IdlType): number {
  if (typeof type === "string") return PRIMITIVE_SIZES[type];
  if ("array" in type) return PRIMITIVE_SIZES[type.array[0]] * type.array[1];
  return 1; // data-less enum
}

/** Lay the account out from the IDL, so a struct change breaks this test. */
function encode(round: ExpectedRound): Uint8Array {
  const pubkey = (value: string) => new Uint8Array(getAddressEncoder().encode(value as Address));
  const values: Record<string, Uint8Array> = {
    authority: pubkey(round.authority),
    settlement_authority: pubkey(round.settlementAuthority),
    approved_mint: pubkey(round.mint),
    approved_token_program: pubkey(round.tokenProgram),
    stake_base_units: new Uint8Array(new BigUint64Array([round.stakeBaseUnits]).buffer),
    pot_total: new Uint8Array(new BigUint64Array([77n]).buffer),
  };
  const { fields } = idl.types.find((t: { name: string }) => t.name === "WagerRound").type;
  const parts: number[] = [...WAGER_ROUND_DISCRIMINATOR];
  for (const field of fields as Array<{ name: string; type: IdlType }>) {
    parts.push(...(values[field.name] ?? new Uint8Array(sizeOf(field.type))));
  }
  return Uint8Array.from(parts);
}

describe("wagerRoundMismatch", () => {
  it("matches the IDL discriminator and size", () => {
    const account = idl.accounts.find((a: { name: string }) => a.name === "WagerRound");
    expect([...WAGER_ROUND_DISCRIMINATOR]).toEqual(account.discriminator);
    expect(encode(expected).length).toBe(WAGER_ROUND_SIZE);
  });

  it("accepts the round this server would create", () => {
    expect(wagerRoundMismatch(PROGRAM, PROGRAM, encode(expected), expected)).toBeNull();
    expect(readPotTotal(encode(expected))).toBe(77n);
  });

  it.each([
    ["authority", { authority: OTHER }, "authority differs"],
    ["settlement authority", { settlementAuthority: OTHER }, "settlement authority differs"],
    ["mint", { mint: OTHER }, "mint differs"],
    ["token program", { tokenProgram: OTHER }, "token program differs"],
    ["stake", { stakeBaseUnits: 0n }, "stake differs"],
  ])("rejects a round with another %s", (_label, change, reason) => {
    const data = encode({ ...expected, ...change });
    expect(wagerRoundMismatch(PROGRAM, PROGRAM, data, expected)).toBe(reason);
  });

  it("rejects accounts that are not a round of this program", () => {
    const data = encode(expected);
    expect(wagerRoundMismatch(OTHER, PROGRAM, data, expected)).toContain("not owned");
    expect(wagerRoundMismatch(PROGRAM, PROGRAM, data.slice(0, 200), expected)).toContain("not a");
    data[0] ^= 1;
    expect(wagerRoundMismatch(PROGRAM, PROGRAM, data, expected)).toContain("not a");
  });
});
