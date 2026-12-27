import "server-only";
import {
  type Address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  type Instruction,
  type KeyPairSigner,
  partiallySignTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";

type Blockhash = Parameters<typeof setTransactionMessageLifetimeUsingBlockhash>[0];

/**
 * Build a deposit paid by the entrant and already signed by the round authority.
 *
 * The program requires both signatures, so nobody can enter without an intent
 * recorded here. The server only ever signs a message it built itself: never
 * accept instructions or transaction bytes from the client.
 */
export async function buildCosignedEnterTransaction(
  authority: KeyPairSigner,
  entrant: Address,
  instructions: Instruction[],
  blockhash: Blockhash,
): Promise<string> {
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(entrant, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  const signed = await partiallySignTransaction([authority.keyPair], compileTransaction(message));
  return getBase64EncodedWireTransaction(signed);
}
