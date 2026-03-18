import { CODE_LEN, NUM_DIGITS } from "./constants";
import { poseidon2Hash } from "./seed";
import type { ConstraintState } from "./constraints";

/**
 * Derive a phantom code deterministically from per-round entropy and constraint state.
 * Uses a 3-phase approach that exactly matches the Noir circuit's generate_constrained_code:
 *
 *   Phase 0: Copy locked digits (from prior Seals)
 *   Phase 1: Place confirmed digits at valid unlocked positions (entropy-selected)
 *   Phase 2: Fill remaining positions with allowed digits (entropy-selected)
 *
 * No resampling loop — deterministic in one pass.
 */
export function deriveCodeFromEntropy(
  entropy: bigint,
  state: ConstraintState,
): number[] {
  const code: number[] = [0, 0, 0, 0];
  const assigned: boolean[] = [false, false, false, false];

  // Build constraint arrays matching circuit format
  const lockedPos = state.lockedPositions;
  const lockedDigit: number[] = [];
  for (let i = 0; i < CODE_LEN; i++) {
    lockedDigit.push(lockedPos[i] ? state.phantomCode[i] : 0);
  }

  // confirmed[d] = true if digit d is confirmed present (seal or echo)
  const confirmed: boolean[] = Array(NUM_DIGITS).fill(false);
  for (const d of state.confirmedDigits) {
    confirmed[d] = true;
  }

  // ever_positive[d] = same as confirmed for our purposes
  const everPositive: boolean[] = [...confirmed];

  // forbidden_pair[pos][digit] = true if digit forbidden at position
  const forbiddenPair: boolean[][] = Array.from({ length: CODE_LEN }, () =>
    Array(NUM_DIGITS).fill(false),
  );
  for (const key of state.confirmedAbsent) {
    const [posStr, digitStr] = key.split(":");
    forbiddenPair[Number(posStr)][Number(digitStr)] = true;
  }

  // digit_guessed[d] = true if digit has ever been guessed
  const digitGuessed: boolean[] = Array(NUM_DIGITS).fill(false);
  for (const d of state.globallyAbsent) {
    digitGuessed[d] = true;
  }
  for (const d of state.confirmedDigits) {
    digitGuessed[d] = true;
  }
  for (let p = 0; p < CODE_LEN; p++) {
    for (let d = 0; d < NUM_DIGITS; d++) {
      if (forbiddenPair[p][d]) {
        digitGuessed[d] = true;
      }
    }
  }

  // Phase 0: Copy locked positions
  for (let p = 0; p < CODE_LEN; p++) {
    if (lockedPos[p]) {
      code[p] = lockedDigit[p];
      assigned[p] = true;
    }
  }

  // Phase 1: Place confirmed digits at valid unlocked positions
  for (let d = 0; d < NUM_DIGITS; d++) {
    if (!confirmed[d]) continue;

    // Check if already placed at a locked position
    let alreadyPlaced = false;
    for (let p = 0; p < CODE_LEN; p++) {
      if (lockedPos[p] && lockedDigit[p] === d) {
        alreadyPlaced = true;
        break;
      }
    }
    if (alreadyPlaced) continue;

    // Find valid unlocked positions for this digit
    const validPositions: number[] = [];
    for (let p = 0; p < CODE_LEN; p++) {
      if (!assigned[p] && !forbiddenPair[p][d]) {
        validPositions.push(p);
      }
    }

    if (validPositions.length > 0) {
      // Select position using entropy
      const hash = poseidon2Hash(entropy, BigInt(d));
      const raw = Number(hash & 0xffn);
      const idx = raw % validPositions.length;
      const pos = validPositions[idx];
      code[pos] = d;
      assigned[pos] = true;
    }
  }

  // Phase 2: Fill remaining positions with allowed digits
  for (let p = 0; p < CODE_LEN; p++) {
    if (assigned[p]) continue;

    // Build allowed digits for this position
    const allowed: number[] = [];
    for (let d = 0; d < NUM_DIGITS; d++) {
      const globallyForbidden = digitGuessed[d] && !everPositive[d];
      if (!globallyForbidden && !forbiddenPair[p][d]) {
        allowed.push(d);
      }
    }

    if (allowed.length > 0) {
      // Select digit using entropy (offset by 10 to avoid Phase 1 collision)
      const hash = poseidon2Hash(entropy, BigInt(p + 10));
      const raw = Number(hash & 0xffn);
      const idx = raw % allowed.length;
      code[p] = allowed[idx];
    }
    assigned[p] = true;
  }

  return code;
}
