#![no_std]

mod errors;
mod events;
mod payout;
mod storage;
mod types;

use soroban_sdk::{contract, contractclient, contractimpl, token, Address, Bytes, BytesN, Env};

use errors::PhantomError;
use types::{Config, Game, RoundData, Stats, Tier, TierConfig, Vault};

/// Look up the tier-specific configuration from the global config.
fn tier_config(config: &Config, tier: &Tier) -> TierConfig {
    match tier {
        Tier::Novice => config.tier_novice.clone(),
        Tier::Standard => config.tier_standard.clone(),
        Tier::Expert => config.tier_expert.clone(),
    }
}

/// UltraHonk verifier contract interface.
/// Matches the real ultrahonk_soroban_verifier's verify_proof signature.
#[contractclient(name = "VerifierClient")]
pub trait VerifierInterface {
    fn verify_proof(env: Env, public_inputs: Bytes, proof_bytes: Bytes) -> Result<bool, soroban_sdk::Error>;
}

#[contract]
pub struct PhantomGameContract;

#[contractimpl]
impl PhantomGameContract {
    /// Initialize the contract with configuration. Called once after deployment.
    pub fn initialize(env: Env, config: Config) -> Result<(), PhantomError> {
        if storage::has_config(&env) {
            return Err(PhantomError::AlreadyInitialized);
        }
        config.admin.require_auth();

        storage::set_config(&env, &config);
        storage::set_vault(
            &env,
            &Vault {
                total_reserves: 0,
                active_exposure: 0,
                games_active: 0,
            },
        );
        Ok(())
    }

    /// Start a new game. Transfers wager from player to contract.
    /// No seeds or guesses — returns game_id only.
    pub fn start_game(
        env: Env,
        player: Address,
        tier: Tier,
        wager: i128,
    ) -> Result<u64, PhantomError> {
        player.require_auth();

        let config = storage::get_config(&env);
        let tier_cfg = tier_config(&config, &tier);

        // Validate wager is within tier limits
        if wager < tier_cfg.min_wager {
            return Err(PhantomError::WagerTooLow);
        }
        if wager > tier_cfg.max_wager {
            return Err(PhantomError::WagerTooHigh);
        }

        // Check vault can cover max potential payout
        let mut vault = storage::get_vault(&env);
        let max_payout = payout::max_potential_payout(&tier_cfg, wager);
        let max_vault_payout =
            (vault.total_reserves * config.max_exposure_bp as i128) / 10_000;

        if max_payout > max_vault_payout {
            return Err(PhantomError::InsufficientVault);
        }

        if vault.active_exposure + max_payout > vault.total_reserves {
            return Err(PhantomError::ExposureLimitExceeded);
        }

        // Transfer wager from player to contract via SAC
        let token_client = token::Client::new(&env, &config.token_id);
        token_client.transfer(&player, &env.current_contract_address(), &wager);

        // Create and store game record
        let game_id = storage::next_game_id(&env);
        let game = Game {
            player: player.clone(),
            tier,
            wager,
            max_guesses: tier_cfg.max_guesses,
            rounds_played: 0,
            created_ledger: env.ledger().sequence(),
            settled: false,
        };
        storage::set_game(&env, game_id, &game);

        // Update vault exposure
        vault.active_exposure += max_payout;
        vault.games_active += 1;
        storage::set_vault(&env, &vault);

        events::emit_game_created(&env, game_id, &player, &game.tier, wager);

        Ok(game_id)
    }

    /// Submit a guess hash for a round. Returns on-chain entropy.
    /// Player commits guess_hash = Poseidon2(g0,g1,g2,g3) BEFORE entropy is generated.
    pub fn submit_guess(
        env: Env,
        game_id: u64,
        guess_hash: BytesN<32>,
    ) -> Result<u64, PhantomError> {
        let mut game = storage::get_game(&env, game_id)
            .ok_or(PhantomError::GameNotFound)?;

        if game.settled {
            return Err(PhantomError::GameAlreadySettled);
        }

        if game.rounds_played >= game.max_guesses {
            return Err(PhantomError::GameAlreadyComplete);
        }

        game.player.require_auth();

        // Generate entropy AFTER guess is committed
        let entropy: u64 = env.prng().gen();

        // Store round data
        let round = RoundData {
            guess_hash,
            entropy,
        };
        storage::set_round(&env, game_id, game.rounds_played, &round);

        let round_index = game.rounds_played;

        // Increment rounds played
        game.rounds_played += 1;
        storage::set_game(&env, game_id, &game);

        events::emit_guess_submitted(&env, game_id, round_index, entropy);

        Ok(entropy)
    }

    /// Settle a completed game with a ZK proof.
    /// Public inputs are constructed from on-chain data to prevent tampering.
    pub fn settle_game(
        env: Env,
        game_id: u64,
        proof: Bytes,
        won: bool,
        num_rounds: u32,
    ) -> Result<(), PhantomError> {
        let mut game = storage::get_game(&env, game_id).ok_or(PhantomError::GameNotFound)?;

        if game.settled {
            return Err(PhantomError::GameAlreadySettled);
        }

        game.player.require_auth();

        let config = storage::get_config(&env);
        let tier_cfg = tier_config(&config, &game.tier);

        // Validate num_rounds matches actual rounds played
        if num_rounds != game.rounds_played {
            return Err(PhantomError::InvalidGuessCount);
        }

        if num_rounds == 0 || num_rounds > tier_cfg.max_guesses {
            return Err(PhantomError::InvalidGuessCount);
        }

        // Construct public_inputs from on-chain data (23 x 32-byte Fields = 736 bytes)
        // Layout: guess_hashes[10] | round_entropies[10] | num_rounds | won | tier_max_guesses
        let mut public_inputs = Bytes::new(&env);
        let zero_field = [0u8; 32];

        // Append guess_hashes[0..9] (10 fields)
        for i in 0..10u32 {
            if i < num_rounds {
                let round = storage::get_round(&env, game_id, i)
                    .ok_or(PhantomError::GameNotFound)?;
                public_inputs.append(&Bytes::from_array(&env, &round.guess_hash.to_array()));
            } else {
                public_inputs.append(&Bytes::from_array(&env, &zero_field));
            }
        }

        // Append round_entropies[0..9] (10 fields, u64 as 32-byte big-endian)
        for i in 0..10u32 {
            if i < num_rounds {
                let round = storage::get_round(&env, game_id, i)
                    .ok_or(PhantomError::GameNotFound)?;
                let mut entropy_bytes = [0u8; 32];
                entropy_bytes[24..32].copy_from_slice(&round.entropy.to_be_bytes());
                public_inputs.append(&Bytes::from_array(&env, &entropy_bytes));
            } else {
                public_inputs.append(&Bytes::from_array(&env, &zero_field));
            }
        }

        // Append num_rounds as 32-byte big-endian Field (u8)
        let mut nr_bytes = [0u8; 32];
        nr_bytes[31] = num_rounds as u8;
        public_inputs.append(&Bytes::from_array(&env, &nr_bytes));

        // Append won as 32-byte big-endian Field (bool: 0 or 1)
        let mut won_bytes = [0u8; 32];
        won_bytes[31] = if won { 1 } else { 0 };
        public_inputs.append(&Bytes::from_array(&env, &won_bytes));

        // Append tier_max_guesses as 32-byte big-endian Field (u8)
        let mut mg_bytes = [0u8; 32];
        mg_bytes[31] = tier_cfg.max_guesses as u8;
        public_inputs.append(&Bytes::from_array(&env, &mg_bytes));

        // Verify proof via UltraHonk verifier cross-contract call
        let verifier_client = VerifierClient::new(&env, &config.verifier_id);
        let verified = verifier_client
            .try_verify_proof(&public_inputs, &proof)
            .map_err(|_| PhantomError::ProofVerificationFailed)?
            .map_err(|_| PhantomError::ProofVerificationFailed)?;
        if !verified {
            return Err(PhantomError::ProofVerificationFailed);
        }

        let token_client = token::Client::new(&env, &config.token_id);
        let mut vault = storage::get_vault(&env);

        let net_profit: i128;
        if won {
            net_profit = payout::compute_payout(
                &tier_cfg,
                game.wager,
                num_rounds,
                vault.total_reserves,
                config.max_exposure_bp,
            );

            // Player gets their wager back plus the net profit
            let total_return = game.wager + net_profit;
            token_client.transfer(
                &env.current_contract_address(),
                &game.player,
                &total_return,
            );
            vault.total_reserves -= net_profit;
        } else {
            net_profit = 0;
            // Losing wager goes into vault reserves
            vault.total_reserves += game.wager;
        }

        // Decrease active exposure
        let max_payout = payout::max_potential_payout(&tier_cfg, game.wager);
        vault.active_exposure -= max_payout;
        vault.games_active -= 1;
        storage::set_vault(&env, &vault);

        // Mark game as settled
        game.settled = true;
        storage::set_game(&env, game_id, &game);

        // Update player stats
        let mut stats = storage::get_stats(&env, &game.player);
        stats.games_played += 1;
        if won {
            stats.wins += 1;
            stats.total_earned += net_profit;
        }
        stats.total_wagered += game.wager;
        storage::set_stats(&env, &game.player, &stats);

        events::emit_game_settled(&env, game_id, &game.player, won, net_profit);

        Ok(())
    }

    /// Refund wager for an abandoned game after timeout.
    pub fn refund_abandoned(env: Env, game_id: u64) -> Result<(), PhantomError> {
        let mut game = storage::get_game(&env, game_id).ok_or(PhantomError::GameNotFound)?;

        if game.settled {
            return Err(PhantomError::GameAlreadySettled);
        }

        let config = storage::get_config(&env);
        let current_ledger = env.ledger().sequence();

        if current_ledger - game.created_ledger < config.timeout_ledgers {
            return Err(PhantomError::TimeoutNotReached);
        }

        // Calculate abandonment fee and refund amount
        let fee = (game.wager * config.abandon_fee_bp as i128) / 10_000;
        let refund_amount = game.wager - fee;

        // Refund wager minus fee to player
        let token_client = token::Client::new(&env, &config.token_id);
        token_client.transfer(
            &env.current_contract_address(),
            &game.player,
            &refund_amount,
        );

        // Release exposure from vault; fee goes to vault reserves
        let mut vault = storage::get_vault(&env);
        let tier_cfg = tier_config(&config, &game.tier);
        let max_payout = payout::max_potential_payout(&tier_cfg, game.wager);
        vault.active_exposure -= max_payout;
        vault.games_active -= 1;
        vault.total_reserves += fee;
        storage::set_vault(&env, &vault);

        game.settled = true;
        storage::set_game(&env, game_id, &game);

        events::emit_game_refunded(&env, game_id, &game.player, refund_amount);

        Ok(())
    }

    /// Claim signup bonus (1,000 PHANTOM). One-time per player.
    /// Called by the admin on behalf of the player.
    pub fn signup_bonus(env: Env, player: Address) -> Result<(), PhantomError> {
        let config = storage::get_config(&env);
        config.admin.require_auth();

        let mut stats = storage::get_stats(&env, &player);
        if stats.signup_claimed {
            return Err(PhantomError::SignupAlreadyClaimed);
        }

        // Mint PHANTOM to player via SAC admin interface
        let sac_client = token::StellarAssetClient::new(&env, &config.token_id);
        sac_client.mint(&player, &config.signup_bonus_amount);

        stats.signup_claimed = true;
        storage::set_stats(&env, &player, &stats);

        events::emit_signup_bonus(&env, &player, config.signup_bonus_amount);

        Ok(())
    }

    /// Admin deposits PHANTOM into the vault (initial seed funding).
    pub fn vault_deposit(env: Env, depositor: Address, amount: i128) -> Result<(), PhantomError> {
        depositor.require_auth();

        let config = storage::get_config(&env);
        let token_client = token::Client::new(&env, &config.token_id);
        token_client.transfer(&depositor, &env.current_contract_address(), &amount);

        let mut vault = storage::get_vault(&env);
        vault.total_reserves += amount;
        storage::set_vault(&env, &vault);

        events::emit_vault_deposit(&env, &depositor, amount);

        Ok(())
    }

    /// Admin-only: update configuration fields after initialization.
    /// Allows updating verifier_id and other config without redeploying.
    pub fn update_config(env: Env, config: Config) -> Result<(), PhantomError> {
        if !storage::has_config(&env) {
            return Err(PhantomError::NotInitialized);
        }
        let current = storage::get_config(&env);
        current.admin.require_auth();

        storage::set_config(&env, &config);
        Ok(())
    }

    // --- Read-Only Views ---

    pub fn get_game(env: Env, game_id: u64) -> Result<Game, PhantomError> {
        storage::get_game(&env, game_id).ok_or(PhantomError::GameNotFound)
    }

    pub fn get_round(env: Env, game_id: u64, round_index: u32) -> Result<RoundData, PhantomError> {
        storage::get_round(&env, game_id, round_index).ok_or(PhantomError::GameNotFound)
    }

    pub fn get_stats(env: Env, player: Address) -> Stats {
        storage::get_stats(&env, &player)
    }

    pub fn get_vault(env: Env) -> Vault {
        storage::get_vault(&env)
    }

    pub fn get_config(env: Env) -> Result<Config, PhantomError> {
        if !storage::has_config(&env) {
            return Err(PhantomError::NotInitialized);
        }
        Ok(storage::get_config(&env))
    }
}

#[cfg(test)]
mod test;
