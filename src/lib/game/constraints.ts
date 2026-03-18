import { CODE_LEN } from "./constants";
import type { FeedbackResult } from "./types";

/**
 * Constraint state accumulated during a game.
 * These are mutable sets/arrays managed by the engine.
 */
export interface ConstraintState {
  lockedPositions: boolean[];
  phantomCode: number[];
  confirmedDigits: Set<number>;
  confirmedAbsent: Set<string>; // "pos:digit" strings
  globallyAbsent: Set<number>;
}

/**
 * Update constraints based on a guess and its feedback.
 * Mutates the constraint state in place (matching original engine behavior).
 */
export function updateConstraints(
  state: ConstraintState,
  guess: number[],
  feedback: FeedbackResult,
): void {
  // First pass: record per-position constraints
  for (let i = 0; i < CODE_LEN; i++) {
    if (feedback.seals[i]) {
      state.lockedPositions[i] = true;
      state.confirmedDigits.add(state.phantomCode[i]);
    } else if (feedback.echoes[i]) {
      state.confirmedDigits.add(guess[i]);
      // Echo means digit exists but NOT at this position — forbid it here
      state.confirmedAbsent.add(`${i}:${guess[i]}`);
    } else {
      // Miss: digit not at this specific position
      state.confirmedAbsent.add(`${i}:${guess[i]}`);
    }
  }

  // Second pass: detect globally absent digits
  const guessedDigits = new Set(guess);
  for (const d of guessedDigits) {
    if (state.confirmedDigits.has(d)) continue;
    if (state.globallyAbsent.has(d)) continue;

    let hasHit = false;
    for (let i = 0; i < CODE_LEN; i++) {
      if (guess[i] === d && (feedback.seals[i] || feedback.echoes[i])) {
        hasHit = true;
        break;
      }
    }

    if (!hasHit) {
      state.globallyAbsent.add(d);
      for (let p = 0; p < CODE_LEN; p++) {
        state.confirmedAbsent.add(`${p}:${d}`);
      }
    }
  }
}
