import type { TierConfig, PayoutInfo } from "./types";

/**
 * Payout calculation.
 *
 * base_payout = wager x tier_multiplier
 * speed_bonus = 10% per unused guess (of base payout)
 * final_payout = base_payout x (1 + 0.1 x unused_guesses)
 */
export function calculatePayout(
  tierConfig: TierConfig,
  roundsUsed: number,
  won: boolean,
): PayoutInfo {
  const wager = tierConfig.wager;
  const multiplier = tierConfig.multiplier;
  const maxRounds = tierConfig.maxRounds;

  if (!won) {
    return {
      wager,
      basePayout: 0,
      unusedGuesses: 0,
      speedBonusPct: 0,
      finalPayout: 0,
      netProfit: -wager,
      multiplier,
      maxRounds,
    };
  }

  const basePayout = wager * multiplier;
  const unusedGuesses = maxRounds - roundsUsed;
  const speedBonusPct = unusedGuesses * 10;
  const finalPayout = +(basePayout * (1 + 0.1 * unusedGuesses)).toFixed(1);
  const netProfit = +(finalPayout - wager).toFixed(1);

  return {
    wager,
    basePayout,
    unusedGuesses,
    speedBonusPct,
    finalPayout,
    netProfit,
    multiplier,
    maxRounds,
  };
}
