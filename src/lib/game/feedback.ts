import { CODE_LEN } from "./constants";
import type { FeedbackResult } from "./types";

/**
 * Compute per-position feedback -- Mastermind semantics.
 *   - For each position: if guess[i] == code[i] -> Seal (LOCK position)
 *   - For remaining: if guess[i] exists elsewhere in code -> Echo
 *   - Otherwise -> Miss
 */
export function computeFeedback(
  guess: number[],
  phantomCode: number[],
): FeedbackResult {
  const seals: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  const echoes: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  const codeUsed: boolean[] = [false, false, false, false];
  const guessUsed: boolean[] = [false, false, false, false];

  // Pass 1: Exact matches -> Seals
  for (let i = 0; i < CODE_LEN; i++) {
    if (guess[i] === phantomCode[i]) {
      seals[i] = true;
      codeUsed[i] = true;
      guessUsed[i] = true;
    }
  }

  // Pass 2: Partial matches -> Echoes
  for (let i = 0; i < CODE_LEN; i++) {
    if (guessUsed[i]) continue;
    for (let j = 0; j < CODE_LEN; j++) {
      if (codeUsed[j]) continue;
      if (guess[i] === phantomCode[j]) {
        echoes[i] = true;
        codeUsed[j] = true;
        break;
      }
    }
  }

  return {
    seals,
    echoes,
    sealCount: seals.filter(Boolean).length,
    echoCount: echoes.filter(Boolean).length,
  };
}
