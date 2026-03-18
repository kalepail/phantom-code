use crate::types::TierConfig;

/// Compute the payout (net profit) for a winning game.
///
/// Formula:
///   basePayout = wager * multiplier
///   bonus_pct = 10 * (maxGuesses - roundsUsed)   (10% per unused guess)
///   finalPayout = basePayout * (100 + bonus_pct) / 100
///   netProfit = finalPayout - wager
///
/// All multiplier math uses hundredths: 200 = 2x, 500 = 5x, 1000 = 10x.
/// The result is the net profit (what the player earns on top of their wager return).
/// Capped at max_exposure_bp/10_000 of vault_reserves.
pub fn compute_payout(
    tier_config: &TierConfig,
    wager: i128,
    rounds_used: u32,
    vault_reserves: i128,
    max_exposure_bp: u32,
) -> i128 {
    let scale: i128 = 100;

    // Base multiplier (e.g. 200 = 2x, 500 = 5x, 1000 = 10x)
    let base_mult = tier_config.base_multiplier as i128;

    // basePayout = wager * multiplier / 100
    let base_payout = (wager * base_mult) / scale;

    // bonus_pct = 10 * (maxGuesses - roundsUsed)  (10% per unused guess)
    let max_r = tier_config.max_guesses as i128;
    let used = rounds_used as i128;
    let bonus_pct = 10 * (max_r - used);

    // finalPayout = basePayout * (100 + bonus_pct) / 100
    let final_payout = (base_payout * (scale + bonus_pct)) / scale;

    // netProfit = finalPayout - wager
    let net_profit = final_payout - wager;

    // Cap at max_exposure_bp of vault reserves
    let max_payout = (vault_reserves * max_exposure_bp as i128) / 10_000;

    if net_profit > max_payout {
        max_payout
    } else {
        net_profit
    }
}

/// Compute the maximum potential payout for exposure tracking.
/// Uses the best-case scenario: 1 round used (maximum speed bonus).
pub fn max_potential_payout(tier_config: &TierConfig, wager: i128) -> i128 {
    let scale: i128 = 100;
    let base_mult = tier_config.base_multiplier as i128;

    // basePayout at best case
    let base_payout = (wager * base_mult) / scale;

    // Best bonus: 10% * (max - 1) unused guesses
    let max_r = tier_config.max_guesses as i128;
    let bonus_pct = 10 * (max_r - 1);

    // finalPayout = basePayout * (100 + bonus_pct) / 100
    let final_payout = (base_payout * (scale + bonus_pct)) / scale;

    // netProfit = finalPayout - wager
    final_payout - wager
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::TierConfig;

    fn novice_config() -> TierConfig {
        TierConfig {
            max_guesses: 10,
            min_wager: 100_000_000,   // 10 PHANTOM (7 decimals)
            max_wager: 100_000_000,   // 10 PHANTOM
            base_multiplier: 200,     // 2x
        }
    }

    fn standard_config() -> TierConfig {
        TierConfig {
            max_guesses: 7,
            min_wager: 500_000_000,   // 50 PHANTOM
            max_wager: 500_000_000,   // 50 PHANTOM
            base_multiplier: 500,     // 5x
        }
    }

    fn expert_config() -> TierConfig {
        TierConfig {
            max_guesses: 5,
            min_wager: 2_000_000_000, // 200 PHANTOM
            max_wager: 2_000_000_000, // 200 PHANTOM
            base_multiplier: 1000,    // 10x
        }
    }

    #[test]
    fn test_novice_worst_case_win() {
        let tier = novice_config();
        // Novice, all 10 guesses used, wager = 10 PHANTOM = 100_000_000
        // basePayout = 100_000_000 * 200 / 100 = 200_000_000
        // bonus_pct = 10 * (10 - 10) = 0
        // finalPayout = 200_000_000 * (100 + 0) / 100 = 200_000_000
        // netProfit = 200_000_000 - 100_000_000 = 100_000_000
        let payout = compute_payout(&tier, 100_000_000, 10, 100_000_000_000_000, 500);
        assert_eq!(payout, 100_000_000);
    }

    #[test]
    fn test_novice_best_case_win() {
        let tier = novice_config();
        // Novice, 1 guess used, wager = 10 PHANTOM
        // basePayout = 100_000_000 * 200 / 100 = 200_000_000
        // bonus_pct = 10 * (10 - 1) = 90
        // finalPayout = 200_000_000 * (100 + 90) / 100 = 200_000_000 * 190 / 100 = 380_000_000
        // netProfit = 380_000_000 - 100_000_000 = 280_000_000
        let payout = compute_payout(&tier, 100_000_000, 1, 100_000_000_000_000, 500);
        assert_eq!(payout, 280_000_000);
    }

    #[test]
    fn test_expert_worst_case_win() {
        let tier = expert_config();
        // Expert, all 5 guesses used, wager = 200 PHANTOM = 2_000_000_000
        // basePayout = 2_000_000_000 * 1000 / 100 = 20_000_000_000
        // bonus_pct = 10 * (5 - 5) = 0
        // finalPayout = 20_000_000_000
        // netProfit = 20_000_000_000 - 2_000_000_000 = 18_000_000_000
        let payout = compute_payout(&tier, 2_000_000_000, 5, 100_000_000_000_000, 500);
        assert_eq!(payout, 18_000_000_000);
    }

    #[test]
    fn test_expert_best_case_win() {
        let tier = expert_config();
        // Expert, 1 guess, wager = 200 PHANTOM = 2_000_000_000
        // basePayout = 2_000_000_000 * 1000 / 100 = 20_000_000_000
        // bonus_pct = 10 * (5 - 1) = 40
        // finalPayout = 20_000_000_000 * (100 + 40) / 100 = 20_000_000_000 * 140 / 100 = 28_000_000_000
        // netProfit = 28_000_000_000 - 2_000_000_000 = 26_000_000_000
        let payout = compute_payout(&tier, 2_000_000_000, 1, 100_000_000_000_000, 500);
        assert_eq!(payout, 26_000_000_000);
    }

    #[test]
    fn test_vault_cap() {
        let tier = expert_config();
        // Vault has only 1000 PHANTOM = 10_000_000_000, 5% cap = 500_000_000
        let payout = compute_payout(&tier, 2_000_000_000, 1, 10_000_000_000, 500);
        assert_eq!(payout, 500_000_000);
    }

    #[test]
    fn test_standard_mid_case() {
        let tier = standard_config();
        // Standard, 4 guesses used, wager = 50 PHANTOM = 500_000_000
        // basePayout = 500_000_000 * 500 / 100 = 2_500_000_000
        // bonus_pct = 10 * (7 - 4) = 30
        // finalPayout = 2_500_000_000 * (100 + 30) / 100 = 2_500_000_000 * 130 / 100 = 3_250_000_000
        // netProfit = 3_250_000_000 - 500_000_000 = 2_750_000_000
        let payout = compute_payout(&tier, 500_000_000, 4, 100_000_000_000_000, 500);
        assert_eq!(payout, 2_750_000_000);
    }

    #[test]
    fn test_standard_worst_case_win() {
        let tier = standard_config();
        // Standard, 7 guesses used, wager = 50 PHANTOM = 500_000_000
        // basePayout = 500_000_000 * 500 / 100 = 2_500_000_000
        // bonus_pct = 10 * (7 - 7) = 0
        // finalPayout = 2_500_000_000
        // netProfit = 2_500_000_000 - 500_000_000 = 2_000_000_000
        let payout = compute_payout(&tier, 500_000_000, 7, 100_000_000_000_000, 500);
        assert_eq!(payout, 2_000_000_000);
    }

    #[test]
    fn test_standard_best_case_win() {
        let tier = standard_config();
        // Standard, 1 guess used, wager = 50 PHANTOM = 500_000_000
        // basePayout = 500_000_000 * 500 / 100 = 2_500_000_000
        // bonus_pct = 10 * (7 - 1) = 60
        // finalPayout = 2_500_000_000 * (100 + 60) / 100 = 2_500_000_000 * 160 / 100 = 4_000_000_000
        // netProfit = 4_000_000_000 - 500_000_000 = 3_500_000_000
        let payout = compute_payout(&tier, 500_000_000, 1, 100_000_000_000_000, 500);
        assert_eq!(payout, 3_500_000_000);
    }

    #[test]
    fn test_max_potential_payout_expert() {
        let tier = expert_config();
        // Best case: 1 round
        // basePayout = 2_000_000_000 * 1000 / 100 = 20_000_000_000
        // bonus_pct = 10 * (5-1) = 40
        // finalPayout = 20_000_000_000 * 140 / 100 = 28_000_000_000
        // netProfit = 28_000_000_000 - 2_000_000_000 = 26_000_000_000
        let max_p = max_potential_payout(&tier, 2_000_000_000);
        assert_eq!(max_p, 26_000_000_000);
    }
}
