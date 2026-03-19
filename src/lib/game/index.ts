export { PhantomCodeEngine } from "./engine";
export { TIERS, TIER_KEYS, NUM_DIGITS, CODE_LEN } from "./constants";
export { computeFeedback } from "./feedback";
export { calculatePayout } from "./payout";
export {
  poseidon2Hash,
  initBarretenberg,
  bigintToFieldBytes,
  fieldBytesToBigint,
  fieldToDigit,
  computeGuessHash,
} from "./seed";
export { deriveCodeFromEntropy } from "./codegen";
export { updateConstraints } from "./constraints";
export type { ConstraintState } from "./constraints";
export type {
  Digit,
  Code,
  TierKey,
  TierConfig,
  FeedbackResult,
  GuessResult,
  PayoutInfo,
  GameSnapshot,
} from "./types";
