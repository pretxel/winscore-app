/**
 * Checks an on-chain Entry account against the intent it should belong to.
 *
 * `enter` creates this account in the same instruction that moves the exact stake
 * into the vault, so a matching account proves the deposit. Unlike a signature
 * history, strangers cannot add noise to it.
 */

import { addressFromBytes } from "./pda";

/** Anchor account discriminator for `Entry`, from the IDL. */
export const ENTRY_DISCRIMINATOR = Uint8Array.from([63, 18, 152, 113, 215, 246, 221, 250]);

const WAGER_ROUND_OFFSET = 8;
const ENTRANT_OFFSET = 40;
const PICK_COMMITMENT_OFFSET = 72;
const INTENT_HASH_OFFSET = 104;
// intent_hash 32 + state 1 + entry_pda 32
const STAKE_OFFSET = 169;
export const ENTRY_SIZE = 178;

export interface ExpectedEntry {
  wagerRound: string;
  entrant: string;
  pickCommitment: Uint8Array;
  intentHash: Uint8Array;
  stakeBaseUnits: bigint;
}

/** Returns why the account is not the expected entry, or null when it is. */
export function entryAccountMismatch(
  owner: string,
  programId: string,
  data: Uint8Array,
  expected: ExpectedEntry,
): string | null {
  if (owner !== programId) return "account is not owned by the wager program";
  if (data.length !== ENTRY_SIZE || ENTRY_DISCRIMINATOR.some((byte, i) => data[i] !== byte)) {
    return "account is not an entry";
  }

  const bytesAt = (offset: number) => data.slice(offset, offset + 32);
  const matches = (offset: number, value: Uint8Array) =>
    Buffer.compare(bytesAt(offset), value) === 0;
  if (addressFromBytes(bytesAt(WAGER_ROUND_OFFSET)) !== expected.wagerRound) return "round differs";
  if (addressFromBytes(bytesAt(ENTRANT_OFFSET)) !== expected.entrant) return "entrant differs";
  if (!matches(PICK_COMMITMENT_OFFSET, expected.pickCommitment)) return "pick commitment differs";
  if (!matches(INTENT_HASH_OFFSET, expected.intentHash)) return "intent differs";

  const stake = new DataView(data.buffer, data.byteOffset).getBigUint64(STAKE_OFFSET, true);
  if (stake !== expected.stakeBaseUnits) return "stake differs";

  return null;
}
