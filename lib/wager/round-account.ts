/**
 * Reads the on-chain WagerRound account and compares it with what this server
 * expects.
 *
 * Round PDAs are derived from public UUIDs, so an account existing at the right
 * address does not prove we created it. Whoever initialized it chose the
 * settlement authority, which decides who gets the pot. Check before reporting a
 * round as ready and before preparing any deposit.
 */

import { type Address, address, type createSolanaRpc, type KeyPairSigner } from "@solana/kit";
import { loadWagerAuthoritySigner } from "./authority";
import { getWagerEnv } from "./env";
import { addressFromBytes } from "./pda";

/** Anchor account discriminator for `WagerRound`, from the IDL. */
export const WAGER_ROUND_DISCRIMINATOR = Uint8Array.from([135, 106, 114, 169, 253, 53, 43, 109]);

// discriminator 8 + version 1 + group_id 16 + round_id 16
const AUTHORITY_OFFSET = 41;
const SETTLEMENT_AUTHORITY_OFFSET = 73;
const MINT_OFFSET = 105;
const TOKEN_PROGRAM_OFFSET = 137;
// token program 32 + verified_decimals 1
const STAKE_OFFSET = 170;
// stake 8 + closes_at 8 + refund_timeout 8
const POT_TOTAL_OFFSET = 194;
export const WAGER_ROUND_SIZE = 355;

export interface ExpectedRound {
  authority: string;
  settlementAuthority: string;
  mint: string;
  tokenProgram: string;
  stakeBaseUnits: bigint;
}

/** Returns why the account is not the round we expect, or null when it is. */
export function wagerRoundMismatch(
  owner: string,
  programId: string,
  data: Uint8Array,
  expected: ExpectedRound,
): string | null {
  if (owner !== programId) return "account is not owned by the wager program";
  if (
    data.length !== WAGER_ROUND_SIZE ||
    WAGER_ROUND_DISCRIMINATOR.some((byte, i) => data[i] !== byte)
  ) {
    return "account is not a wager round";
  }

  const addressAt = (offset: number) => addressFromBytes(data.slice(offset, offset + 32));
  if (addressAt(AUTHORITY_OFFSET) !== expected.authority) return "authority differs";
  if (addressAt(SETTLEMENT_AUTHORITY_OFFSET) !== expected.settlementAuthority) {
    return "settlement authority differs";
  }
  if (addressAt(MINT_OFFSET) !== expected.mint) return "mint differs";
  if (addressAt(TOKEN_PROGRAM_OFFSET) !== expected.tokenProgram) return "token program differs";

  const stake = new DataView(data.buffer, data.byteOffset).getBigUint64(STAKE_OFFSET, true);
  if (stake !== expected.stakeBaseUnits) return "stake differs";

  return null;
}

/** The keys this server initializes rounds with. */
export async function expectedRoundAuthorities(): Promise<{
  signer: KeyPairSigner;
  authority: Address;
  settlementAuthority: Address;
}> {
  const signer = await loadWagerAuthoritySigner();
  return {
    signer,
    authority: signer.address,
    settlementAuthority: address(process.env.WAGER_SETTLEMENT_AUTHORITY ?? signer.address),
  };
}

export type RoundCheck =
  | { status: "missing" }
  | { status: "mismatch"; reason: string }
  | { status: "ok"; potTotal: bigint };

/** Sum of all stakes the program has accepted for a round. */
export function readPotTotal(data: Uint8Array): bigint {
  return new DataView(data.buffer, data.byteOffset).getBigUint64(POT_TOTAL_OFFSET, true);
}

/** Fetch the round account and check it. RPC failures throw. */
export async function checkOnChainRound(
  rpc: ReturnType<typeof createSolanaRpc>,
  wagerRound: Address,
  expected: ExpectedRound,
): Promise<RoundCheck> {
  const { value } = await rpc
    .getAccountInfo(wagerRound, { encoding: "base64", commitment: "confirmed" })
    .send();
  if (!value) return { status: "missing" };

  const data = new Uint8Array(Buffer.from(value.data[0], "base64"));
  const reason = wagerRoundMismatch(value.owner, getWagerEnv().programId, data, expected);
  return reason ? { status: "mismatch", reason } : { status: "ok", potTotal: readPotTotal(data) };
}
