import {
  type Address,
  type Blockhash,
  generateKeyPairSigner,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import { buildCosignedEnterTransaction } from "@/lib/wager/enter-transaction";
import { buildEnterInstruction } from "@/lib/wager/instructions";

const PROGRAM = "9q5fBczvg3XYipRmxY5tt3axGgNQfYtGeaDpbMHMLkmi" as Address;

describe("buildCosignedEnterTransaction", () => {
  it("signs as the authority and leaves the entrant's signature to the wallet", async () => {
    const authority = await generateKeyPairSigner();
    const entrant = (await generateKeyPairSigner()).address;
    const other = async () => (await generateKeyPairSigner()).address;
    const instruction = buildEnterInstruction(
      PROGRAM,
      {
        entrant,
        wagerRound: await other(),
        entry: await other(),
        entrantTokenAccount: await other(),
        vault: await other(),
        approvedMint: await other(),
        authority: authority.address,
      },
      { stakeBaseUnits: 1n, pickCommitment: new Uint8Array(32), intentHash: new Uint8Array(32) },
    );

    const wire = await buildCosignedEnterTransaction(authority, entrant, [instruction], {
      blockhash: "11111111111111111111111111111111" as Blockhash,
      lastValidBlockHeight: 1n,
    });

    const bytes = getBase64Encoder().encode(wire);
    expect(bytes.length).toBeLessThanOrEqual(1232);
    const tx = getTransactionDecoder().decode(bytes);
    expect(Object.keys(tx.signatures).sort()).toEqual([entrant, authority.address].sort());
    expect(tx.signatures[entrant]).toBeNull();
    expect(tx.signatures[authority.address]).toHaveLength(64);

    // The entrant pays, and the authority is read-only: it cannot be charged.
    const message = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    expect(message.staticAccounts[0]).toBe(entrant);
    expect(message.staticAccounts[1]).toBe(authority.address);
    expect(message.header).toMatchObject({
      numSignerAccounts: 2,
      numReadonlySignerAccounts: 1,
    });
  });
});
