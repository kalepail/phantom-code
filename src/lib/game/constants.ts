import type { TierKey, TierConfig } from "./types";

/** Number of possible digits (0-9) */
export const NUM_DIGITS = 10;

/** Code length (4 positions) */
export const CODE_LEN = 4;

/**
 * Game tiers -- each tier has a different wager, payout multiplier, AND max guesses.
 * Fewer guesses = fewer constraints accumulated = the emergent code stays
 * more fluid longer = genuinely harder to crack.
 */
export const TIERS: Record<TierKey, TierConfig> = {
  novice: { wager: 10, multiplier: 2, maxRounds: 10, label: "Novice" },
  standard: { wager: 50, multiplier: 5, maxRounds: 7, label: "Standard" },
  expert: { wager: 200, multiplier: 10, maxRounds: 5, label: "Expert" },
};

/** All tier keys in display order */
export const TIER_KEYS: TierKey[] = ["novice", "standard", "expert"];
