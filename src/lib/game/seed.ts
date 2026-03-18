/**
 * Poseidon2 hash utilities and guess hash computation.
 *
 * Uses @aztec/bb.js BarretenbergSync for synchronous Poseidon2 hashing.
 * All field values are bigint (BN254 field elements).
 *
 * Version: bb.js 0.87.0 (matched to nargo 1.0.0-beta.9)
 */

import { BarretenbergSync, Fr } from "@aztec/bb.js";

/** Initialize the Barretenberg singleton. Must be called (and awaited) before any hash calls. */
export async function initBarretenberg(): Promise<void> {
  await BarretenbergSync.initSingleton();
}

/** Get the initialized Barretenberg instance. */
function getBb(): BarretenbergSync {
  return BarretenbergSync.getSingleton();
}

/** Convert a bigint to a 32-byte big-endian Uint8Array (BN254 field element). */
export function bigintToFieldBytes(value: bigint): Uint8Array {
  const bytes = new Uint8Array(32);
  let v = value;
  for (let i = 31; i >= 0; i--) {
    bytes[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return bytes;
}

/** Convert a 32-byte big-endian Uint8Array to bigint. */
export function fieldBytesToBigint(bytes: Uint8Array): bigint {
  let result = 0n;
  for (let i = 0; i < 32; i++) {
    result = (result << 8n) | BigInt(bytes[i]);
  }
  return result;
}

/**
 * Poseidon2 hash matching the Noir circuit's sponge construction.
 * Takes bigint field elements, returns a bigint field element.
 */
export function poseidon2Hash(...inputs: bigint[]): bigint {
  const bb = getBb();
  const fieldInputs = inputs.map((i) => new Fr(i));
  const result: Fr = bb.poseidon2Hash(fieldInputs);
  return fieldBytesToBigint(new Uint8Array(result.toBuffer()));
}

/**
 * Convert a Poseidon2 field element to a digit 0-9.
 * Matches the Noir circuit's field_to_digit:
 *   let bytes = f.to_be_bytes::<32>();
 *   bytes[31] % 10
 */
export function fieldToDigit(f: bigint): number {
  return Number(f & 0xffn) % 10;
}

/**
 * Compute Poseidon2 hash of 4 guess digits.
 * Returns both the bigint hash and its 32-byte big-endian representation.
 *
 * This matches the circuit's verification:
 *   poseidon2_hash([g0 as Field, g1 as Field, g2 as Field, g3 as Field])
 */
export function computeGuessHash(guess: number[]): { hash: bigint; bytes: Uint8Array } {
  if (guess.length !== 4) throw new Error("Guess must be exactly 4 digits");
  const hash = poseidon2Hash(
    BigInt(guess[0]),
    BigInt(guess[1]),
    BigInt(guess[2]),
    BigInt(guess[3]),
  );
  return { hash, bytes: bigintToFieldBytes(hash) };
}
