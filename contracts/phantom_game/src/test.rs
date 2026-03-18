#![cfg(test)]

use soroban_sdk::{
    contract, contractimpl,
    testutils::{Address as _, BytesN as _, Ledger, LedgerInfo},
    token, Address, Bytes, BytesN, Env,
};

use crate::types::{Config, Tier, TierConfig};
use crate::{PhantomGameContract, PhantomGameContractClient};

/// Stub verifier contract that always returns true (matches UltraHonk verifier interface).
#[contract]
pub struct StubVerifier;

#[contractimpl]
impl StubVerifier {
    pub fn verify_proof(_env: Env, _public_inputs: Bytes, _proof_bytes: Bytes) -> Result<bool, soroban_sdk::Error> {
        Ok(true)
    }
}

/// Default tier configs matching the spec:
/// - Novice:   10 max guesses, 10 PHANTOM wager, 2x multiplier
/// - Standard:  7 max guesses, 50 PHANTOM wager, 5x multiplier
/// - Expert:    5 max guesses, 200 PHANTOM wager, 10x multiplier
fn default_tier_configs() -> (TierConfig, TierConfig, TierConfig) {
    (
        TierConfig {
            max_guesses: 10,
            min_wager: 100_000_000,     // 10 PHANTOM (7 decimals)
            max_wager: 100_000_000,     // 10 PHANTOM
            base_multiplier: 200,       // 2x
        },
        TierConfig {
            max_guesses: 7,
            min_wager: 500_000_000,     // 50 PHANTOM
            max_wager: 500_000_000,     // 50 PHANTOM
            base_multiplier: 500,       // 5x
        },
        TierConfig {
            max_guesses: 5,
            min_wager: 2_000_000_000,   // 200 PHANTOM
            max_wager: 2_000_000_000,   // 200 PHANTOM
            base_multiplier: 1000,      // 10x
        },
    )
}

fn setup_env() -> (
    Env,
    PhantomGameContractClient<'static>,
    Address,
    Address,
    token::Client<'static>,
    token::StellarAssetClient<'static>,
) {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let contract_id = env.register(PhantomGameContract, ());
    let client = PhantomGameContractClient::new(&env, &contract_id);

    // Deploy a token contract for PHANTOM with the game contract as SAC admin.
    let token_id = env.register_stellar_asset_contract_v2(contract_id.clone());
    let token_client = token::Client::new(&env, &token_id.address());
    let token_admin_client = token::StellarAssetClient::new(&env, &token_id.address());

    // Register a stub verifier that always returns true
    let verifier_id = env.register(StubVerifier, ());

    let (novice, standard, expert) = default_tier_configs();
    let config = Config {
        admin: admin.clone(),
        token_id: token_id.address(),
        verifier_id,
        max_exposure_bp: 500,       // 5%
        timeout_ledgers: 720,       // ~1 hour
        abandon_fee_bp: 500,        // 5% abandonment fee
        signup_bonus_amount: 10_000_000_000, // 1000 PHANTOM (7 decimals)
        tier_novice: novice,
        tier_standard: standard,
        tier_expert: expert,
    };

    client.initialize(&config);

    (env, client, admin, contract_id, token_client, token_admin_client)
}

#[test]
fn test_initialize() {
    let (_env, client, admin, _, _, _) = setup_env();

    let config = client.get_config();
    assert_eq!(config.admin, admin);
    assert_eq!(config.max_exposure_bp, 500);
    assert_eq!(config.timeout_ledgers, 720);

    let vault = client.get_vault();
    assert_eq!(vault.total_reserves, 0);
    assert_eq!(vault.active_exposure, 0);
    assert_eq!(vault.games_active, 0);
}

#[test]
fn test_initialize_twice_fails() {
    let (env, client, admin, _, _, _) = setup_env();

    let (novice, standard, expert) = default_tier_configs();
    let config = Config {
        admin: admin.clone(),
        token_id: Address::generate(&env),
        verifier_id: Address::generate(&env),
        max_exposure_bp: 500,
        timeout_ledgers: 720,
        abandon_fee_bp: 500,
        signup_bonus_amount: 10_000_000_000,
        tier_novice: novice,
        tier_standard: standard,
        tier_expert: expert,
    };

    let result = client.try_initialize(&config);
    assert!(result.is_err());
}

#[test]
fn test_vault_deposit() {
    let (_env, client, admin, contract_id, token_client, token_admin_client) = setup_env();

    // Mint tokens to admin for depositing
    token_admin_client.mint(&admin, &100_000_000_000); // 10,000 PHANTOM

    // Deposit to vault
    client.vault_deposit(&admin, &50_000_000_000); // 5,000 PHANTOM

    let vault = client.get_vault();
    assert_eq!(vault.total_reserves, 50_000_000_000);

    // Contract should hold the tokens
    let balance = token_client.balance(&contract_id);
    assert_eq!(balance, 50_000_000_000);
}

#[test]
fn test_start_game_novice() {
    let (env, client, admin, _contract_id, token_client, token_admin_client) = setup_env();

    // Fund vault generously
    token_admin_client.mint(&admin, &1_000_000_000_000);
    client.vault_deposit(&admin, &1_000_000_000_000);

    // Create a player and fund them
    let player = Address::generate(&env);
    token_admin_client.mint(&player, &10_000_000_000);

    // Start a novice game with 10 PHANTOM wager
    let game_id = client.start_game(
        &player,
        &Tier::Novice,
        &100_000_000,
    );

    assert_eq!(game_id, 0);

    // Verify game was stored
    let game = client.get_game(&game_id);
    assert_eq!(game.player, player);
    assert_eq!(game.tier, Tier::Novice);
    assert_eq!(game.wager, 100_000_000);
    assert_eq!(game.max_guesses, 10);
    assert_eq!(game.rounds_played, 0);
    assert!(!game.settled);

    // Verify wager was transferred
    let player_balance = token_client.balance(&player);
    assert_eq!(player_balance, 10_000_000_000 - 100_000_000);

    // Verify vault exposure updated
    let vault = client.get_vault();
    assert!(vault.active_exposure > 0);
    assert_eq!(vault.games_active, 1);
}

#[test]
fn test_start_game_standard() {
    let (env, client, admin, _, token_client, token_admin_client) = setup_env();

    token_admin_client.mint(&admin, &1_000_000_000_000);
    client.vault_deposit(&admin, &1_000_000_000_000);

    let player = Address::generate(&env);
    token_admin_client.mint(&player, &10_000_000_000);

    let game_id = client.start_game(
        &player,
        &Tier::Standard,
        &500_000_000, // 50 PHANTOM
    );

    let game = client.get_game(&game_id);
    assert_eq!(game.tier, Tier::Standard);
    assert_eq!(game.wager, 500_000_000);
    assert_eq!(game.max_guesses, 7);

    let player_balance = token_client.balance(&player);
    assert_eq!(player_balance, 10_000_000_000 - 500_000_000);
}

#[test]
fn test_start_game_expert() {
    let (env, client, admin, _, token_client, token_admin_client) = setup_env();

    token_admin_client.mint(&admin, &1_000_000_000_000);
    client.vault_deposit(&admin, &1_000_000_000_000);

    let player = Address::generate(&env);
    token_admin_client.mint(&player, &10_000_000_000);

    let game_id = client.start_game(
        &player,
        &Tier::Expert,
        &2_000_000_000, // 200 PHANTOM
    );

    let game = client.get_game(&game_id);
    assert_eq!(game.tier, Tier::Expert);
    assert_eq!(game.wager, 2_000_000_000);
    assert_eq!(game.max_guesses, 5);

    let player_balance = token_client.balance(&player);
    assert_eq!(player_balance, 10_000_000_000 - 2_000_000_000);
}

#[test]
fn test_wager_too_low() {
    let (env, client, admin, _, _, token_admin_client) = setup_env();

    token_admin_client.mint(&admin, &100_000_000_000);
    client.vault_deposit(&admin, &100_000_000_000);

    let player = Address::generate(&env);
    token_admin_client.mint(&player, &10_000_000_000);

    // Novice min is 100_000_000 (10 PHANTOM), try 50_000_000 (5 PHANTOM)
    let result = client.try_start_game(
        &player,
        &Tier::Novice,
        &50_000_000,
    );
    assert!(result.is_err());
}

#[test]
fn test_wager_too_high() {
    let (env, client, admin, _, _, token_admin_client) = setup_env();

    token_admin_client.mint(&admin, &1_000_000_000_000);
    client.vault_deposit(&admin, &1_000_000_000_000);

    let player = Address::generate(&env);
    token_admin_client.mint(&player, &100_000_000_000);

    // Novice max is 100_000_000 (10 PHANTOM), try 200_000_000 (20 PHANTOM)
    let result = client.try_start_game(
        &player,
        &Tier::Novice,
        &200_000_000,
    );
    assert!(result.is_err());
}

#[test]
fn test_submit_guess() {
    let (env, client, admin, _, _, token_admin_client) = setup_env();

    token_admin_client.mint(&admin, &1_000_000_000_000);
    client.vault_deposit(&admin, &1_000_000_000_000);

    let player = Address::generate(&env);
    token_admin_client.mint(&player, &10_000_000_000);

    let game_id = client.start_game(&player, &Tier::Standard, &500_000_000);

    // Submit a guess hash
    let guess_hash = BytesN::<32>::random(&env);
    let entropy = client.submit_guess(&game_id, &guess_hash);

    // Entropy should be non-zero (probabilistically)
    // Verify round data stored
    let round = client.get_round(&game_id, &0);
    assert_eq!(round.guess_hash, guess_hash);
    assert_eq!(round.entropy, entropy);

    // Verify rounds_played incremented
    let game = client.get_game(&game_id);
    assert_eq!(game.rounds_played, 1);
}

#[test]
fn test_submit_multiple_guesses() {
    let (env, client, admin, _, _, token_admin_client) = setup_env();

    token_admin_client.mint(&admin, &1_000_000_000_000);
    client.vault_deposit(&admin, &1_000_000_000_000);

    let player = Address::generate(&env);
    token_admin_client.mint(&player, &10_000_000_000);

    let game_id = client.start_game(&player, &Tier::Standard, &500_000_000);

    // Submit 3 guesses
    let hash1 = BytesN::<32>::random(&env);
    let hash2 = BytesN::<32>::random(&env);
    let hash3 = BytesN::<32>::random(&env);

    let e1 = client.submit_guess(&game_id, &hash1);
    let e2 = client.submit_guess(&game_id, &hash2);
    let e3 = client.submit_guess(&game_id, &hash3);

    // Verify all rounds stored
    let r0 = client.get_round(&game_id, &0);
    assert_eq!(r0.guess_hash, hash1);
    assert_eq!(r0.entropy, e1);

    let r1 = client.get_round(&game_id, &1);
    assert_eq!(r1.guess_hash, hash2);
    assert_eq!(r1.entropy, e2);

    let r2 = client.get_round(&game_id, &2);
    assert_eq!(r2.guess_hash, hash3);
    assert_eq!(r2.entropy, e3);

    let game = client.get_game(&game_id);
    assert_eq!(game.rounds_played, 3);
}

#[test]
fn test_submit_guess_max_rounds() {
    let (env, client, admin, _, _, token_admin_client) = setup_env();

    token_admin_client.mint(&admin, &1_000_000_000_000);
    client.vault_deposit(&admin, &1_000_000_000_000);

    let player = Address::generate(&env);
    token_admin_client.mint(&player, &10_000_000_000);

    // Expert has 5 max guesses
    let game_id = client.start_game(&player, &Tier::Expert, &2_000_000_000);

    // Submit 5 guesses (max)
    for _ in 0..5 {
        let hash = BytesN::<32>::random(&env);
        client.submit_guess(&game_id, &hash);
    }

    // 6th guess should fail
    let hash = BytesN::<32>::random(&env);
    let result = client.try_submit_guess(&game_id, &hash);
    assert!(result.is_err());
}

#[test]
fn test_submit_guess_settled_game_fails() {
    let (env, client, admin, _, _, token_admin_client) = setup_env();

    token_admin_client.mint(&admin, &1_000_000_000_000);
    client.vault_deposit(&admin, &1_000_000_000_000);

    let player = Address::generate(&env);
    token_admin_client.mint(&player, &10_000_000_000);

    let _game_id = client.start_game(&player, &Tier::Novice, &100_000_000);

    // Refund (settle) the game via timeout
    env.ledger().set(LedgerInfo {
        timestamp: 1000,
        protocol_version: 22,
        sequence_number: 100,
        network_id: [0u8; 32],
        base_reserve: 10,
        min_temp_entry_ttl: 100,
        min_persistent_entry_ttl: 100,
        max_entry_ttl: 10000,
    });

    // Re-start after setting ledger
    let game_id2 = client.start_game(&player, &Tier::Novice, &100_000_000);

    env.ledger().set(LedgerInfo {
        timestamp: 5000,
        protocol_version: 22,
        sequence_number: 900,
        network_id: [0u8; 32],
        base_reserve: 10,
        min_temp_entry_ttl: 100,
        min_persistent_entry_ttl: 100,
        max_entry_ttl: 10000,
    });

    client.refund_abandoned(&game_id2);

    // Try to submit guess on settled game
    let hash = BytesN::<32>::random(&env);
    let result = client.try_submit_guess(&game_id2, &hash);
    assert!(result.is_err());
}

#[test]
fn test_signup_bonus() {
    let (env, client, _admin, _, token_client, _) = setup_env();

    let player = Address::generate(&env);

    // Check no signup claimed
    let stats = client.get_stats(&player);
    assert!(!stats.signup_claimed);

    // Claim signup bonus
    client.signup_bonus(&player);

    // Verify tokens minted (1000 PHANTOM = 10_000_000_000)
    let balance = token_client.balance(&player);
    assert_eq!(balance, 10_000_000_000);

    // Verify stats updated
    let stats = client.get_stats(&player);
    assert!(stats.signup_claimed);
}

#[test]
fn test_signup_bonus_twice_fails() {
    let (env, client, _, _, _, _) = setup_env();

    let player = Address::generate(&env);
    client.signup_bonus(&player);

    let result = client.try_signup_bonus(&player);
    assert!(result.is_err());
}

#[test]
fn test_refund_abandoned() {
    let (env, client, admin, _, token_client, token_admin_client) = setup_env();

    // Fund vault
    token_admin_client.mint(&admin, &100_000_000_000);
    client.vault_deposit(&admin, &100_000_000_000);

    let player = Address::generate(&env);
    token_admin_client.mint(&player, &10_000_000_000);

    // Start game at ledger 100
    env.ledger().set(LedgerInfo {
        timestamp: 1000,
        protocol_version: 22,
        sequence_number: 100,
        network_id: [0u8; 32],
        base_reserve: 10,
        min_temp_entry_ttl: 100,
        min_persistent_entry_ttl: 100,
        max_entry_ttl: 10000,
    });

    let game_id = client.start_game(
        &player,
        &Tier::Novice,
        &100_000_000, // 10 PHANTOM
    );

    let player_balance_after_start = token_client.balance(&player);

    // Try to refund before timeout - should fail
    env.ledger().set(LedgerInfo {
        timestamp: 2000,
        protocol_version: 22,
        sequence_number: 200, // only 100 ledgers elapsed, need 720
        network_id: [0u8; 32],
        base_reserve: 10,
        min_temp_entry_ttl: 100,
        min_persistent_entry_ttl: 100,
        max_entry_ttl: 10000,
    });

    let result = client.try_refund_abandoned(&game_id);
    assert!(result.is_err());

    // Advance past timeout (720 ledgers)
    env.ledger().set(LedgerInfo {
        timestamp: 5000,
        protocol_version: 22,
        sequence_number: 900, // 800 ledgers elapsed > 720 timeout
        network_id: [0u8; 32],
        base_reserve: 10,
        min_temp_entry_ttl: 100,
        min_persistent_entry_ttl: 100,
        max_entry_ttl: 10000,
    });

    let vault_before = client.get_vault();

    client.refund_abandoned(&game_id);

    // Player gets wager back minus 5% abandonment fee
    let wager: i128 = 100_000_000;
    let fee = (wager * 500) / 10_000; // 5% = 5_000_000
    let refund_amount = wager - fee;   // 95_000_000
    let player_balance_after_refund = token_client.balance(&player);
    assert_eq!(
        player_balance_after_refund,
        player_balance_after_start + refund_amount
    );

    // Game marked as settled
    let game = client.get_game(&game_id);
    assert!(game.settled);

    // Vault exposure cleared, fee added to reserves
    let vault = client.get_vault();
    assert_eq!(vault.active_exposure, 0);
    assert_eq!(vault.games_active, 0);
    assert_eq!(vault.total_reserves, vault_before.total_reserves + fee);
}

#[test]
fn test_refund_already_settled_fails() {
    let (env, client, admin, _, _, token_admin_client) = setup_env();

    token_admin_client.mint(&admin, &100_000_000_000);
    client.vault_deposit(&admin, &100_000_000_000);

    let player = Address::generate(&env);
    token_admin_client.mint(&player, &10_000_000_000);

    env.ledger().set(LedgerInfo {
        timestamp: 1000,
        protocol_version: 22,
        sequence_number: 100,
        network_id: [0u8; 32],
        base_reserve: 10,
        min_temp_entry_ttl: 100,
        min_persistent_entry_ttl: 100,
        max_entry_ttl: 10000,
    });

    let game_id = client.start_game(
        &player,
        &Tier::Novice,
        &100_000_000,
    );

    // Advance past timeout and refund
    env.ledger().set(LedgerInfo {
        timestamp: 5000,
        protocol_version: 22,
        sequence_number: 900,
        network_id: [0u8; 32],
        base_reserve: 10,
        min_temp_entry_ttl: 100,
        min_persistent_entry_ttl: 100,
        max_entry_ttl: 10000,
    });

    client.refund_abandoned(&game_id);

    // Second refund should fail
    let result = client.try_refund_abandoned(&game_id);
    assert!(result.is_err());
}

#[test]
fn test_get_stats_default() {
    let (env, client, _, _, _, _) = setup_env();

    let player = Address::generate(&env);
    let stats = client.get_stats(&player);
    assert_eq!(stats.games_played, 0);
    assert_eq!(stats.wins, 0);
    assert_eq!(stats.total_wagered, 0);
    assert_eq!(stats.total_earned, 0);
    assert!(!stats.signup_claimed);
}

#[test]
fn test_game_id_increments() {
    let (env, client, admin, _, _, token_admin_client) = setup_env();

    token_admin_client.mint(&admin, &1_000_000_000_000);
    client.vault_deposit(&admin, &1_000_000_000_000);

    let player = Address::generate(&env);
    token_admin_client.mint(&player, &100_000_000_000);

    let id1 = client.start_game(&player, &Tier::Novice, &100_000_000);
    let id2 = client.start_game(&player, &Tier::Novice, &100_000_000);
    let id3 = client.start_game(&player, &Tier::Novice, &100_000_000);

    assert_eq!(id1, 0);
    assert_eq!(id2, 1);
    assert_eq!(id3, 2);
}

#[test]
fn test_multiple_games_exposure() {
    let (env, client, admin, _, _, token_admin_client) = setup_env();

    // Fund vault generously
    token_admin_client.mint(&admin, &1_000_000_000_000);
    client.vault_deposit(&admin, &1_000_000_000_000);

    let player = Address::generate(&env);
    token_admin_client.mint(&player, &100_000_000_000);

    // Start multiple games across different tiers
    let id1 = client.start_game(&player, &Tier::Novice, &100_000_000);
    let id2 = client.start_game(&player, &Tier::Standard, &500_000_000);

    let vault = client.get_vault();
    assert_eq!(vault.games_active, 2);
    assert!(vault.active_exposure > 0);

    // Both games should be unsettled
    assert!(!client.get_game(&id1).settled);
    assert!(!client.get_game(&id2).settled);
}

#[test]
fn test_insufficient_vault_rejects_game() {
    let (env, client, admin, _, _, token_admin_client) = setup_env();

    // Fund vault with minimal amount
    token_admin_client.mint(&admin, &1_000_000_000); // 100 PHANTOM
    client.vault_deposit(&admin, &1_000_000_000);

    let player = Address::generate(&env);
    token_admin_client.mint(&player, &10_000_000_000);

    // Expert tier with 200 PHANTOM wager needs significant vault coverage
    let result = client.try_start_game(
        &player,
        &Tier::Expert,
        &2_000_000_000, // 200 PHANTOM
    );
    assert!(result.is_err());
}

#[test]
fn test_all_tiers_start_game() {
    let (env, client, admin, _, _, token_admin_client) = setup_env();

    token_admin_client.mint(&admin, &1_000_000_000_000);
    client.vault_deposit(&admin, &1_000_000_000_000);

    let player = Address::generate(&env);
    token_admin_client.mint(&player, &100_000_000_000);

    // Novice tier
    let id_novice = client.start_game(&player, &Tier::Novice, &100_000_000);
    let game_novice = client.get_game(&id_novice);
    assert_eq!(game_novice.tier, Tier::Novice);
    assert_eq!(game_novice.max_guesses, 10);

    // Standard tier
    let id_std = client.start_game(&player, &Tier::Standard, &500_000_000);
    let game_std = client.get_game(&id_std);
    assert_eq!(game_std.tier, Tier::Standard);
    assert_eq!(game_std.max_guesses, 7);

    // Expert tier
    let id_expert = client.start_game(&player, &Tier::Expert, &2_000_000_000);
    let game_expert = client.get_game(&id_expert);
    assert_eq!(game_expert.tier, Tier::Expert);
    assert_eq!(game_expert.max_guesses, 5);
}

#[test]
fn test_vault_deposit_accumulates() {
    let (_env, client, admin, _, _, token_admin_client) = setup_env();

    token_admin_client.mint(&admin, &100_000_000_000);

    client.vault_deposit(&admin, &10_000_000_000);
    assert_eq!(client.get_vault().total_reserves, 10_000_000_000);

    client.vault_deposit(&admin, &20_000_000_000);
    assert_eq!(client.get_vault().total_reserves, 30_000_000_000);

    client.vault_deposit(&admin, &30_000_000_000);
    assert_eq!(client.get_vault().total_reserves, 60_000_000_000);
}

#[test]
fn test_update_config() {
    let (env, client, admin, _, _, _) = setup_env();

    let config = client.get_config();
    assert_eq!(config.admin, admin);

    // Update config with a new verifier_id
    let new_verifier = Address::generate(&env);
    let mut updated = config.clone();
    updated.verifier_id = new_verifier.clone();

    client.update_config(&updated);

    let fetched = client.get_config();
    assert_eq!(fetched.verifier_id, new_verifier);
    // Other fields unchanged
    assert_eq!(fetched.admin, admin);
    assert_eq!(fetched.max_exposure_bp, 500);
}

#[test]
fn test_update_config_before_init_fails() {
    let env = Env::default();
    env.mock_all_auths();

    let contract_id = env.register(PhantomGameContract, ());
    let client = PhantomGameContractClient::new(&env, &contract_id);

    let (novice, standard, expert) = default_tier_configs();
    let config = Config {
        admin: Address::generate(&env),
        token_id: Address::generate(&env),
        verifier_id: Address::generate(&env),
        max_exposure_bp: 500,
        timeout_ledgers: 720,
        abandon_fee_bp: 500,
        signup_bonus_amount: 10_000_000_000,
        tier_novice: novice,
        tier_standard: standard,
        tier_expert: expert,
    };

    let result = client.try_update_config(&config);
    assert!(result.is_err());
}

#[test]
fn test_get_config_before_init_fails() {
    let env = Env::default();
    env.mock_all_auths();

    let contract_id = env.register(PhantomGameContract, ());
    let client = PhantomGameContractClient::new(&env, &contract_id);

    let result = client.try_get_config();
    assert!(result.is_err());
}

#[test]
fn test_submit_guess_and_round_data() {
    let (env, client, admin, _, _, token_admin_client) = setup_env();

    token_admin_client.mint(&admin, &1_000_000_000_000);
    client.vault_deposit(&admin, &1_000_000_000_000);

    let player = Address::generate(&env);
    token_admin_client.mint(&player, &10_000_000_000);

    let game_id = client.start_game(&player, &Tier::Novice, &100_000_000);

    // Submit guess and verify entropy returned
    let hash = BytesN::<32>::random(&env);
    let entropy = client.submit_guess(&game_id, &hash);

    // Verify round is retrievable
    let round = client.get_round(&game_id, &0);
    assert_eq!(round.guess_hash, hash);
    assert_eq!(round.entropy, entropy);

    // Game should show 1 round played
    let game = client.get_game(&game_id);
    assert_eq!(game.rounds_played, 1);
    assert!(!game.settled);
}

// --- settle_game tests ---

/// Helper: start a game, submit `n` guesses, return game_id.
fn start_and_play(
    env: &Env,
    client: &PhantomGameContractClient,
    player: &Address,
    tier: &Tier,
    wager: i128,
    num_guesses: u32,
) -> u64 {
    let game_id = client.start_game(player, tier, &wager);
    for _ in 0..num_guesses {
        let hash = BytesN::<32>::random(env);
        client.submit_guess(&game_id, &hash);
    }
    game_id
}

#[test]
fn test_settle_game_win() {
    let (env, client, admin, _, token_client, token_admin_client) = setup_env();

    // Fund vault generously
    token_admin_client.mint(&admin, &1_000_000_000_000);
    client.vault_deposit(&admin, &1_000_000_000_000);

    let player = Address::generate(&env);
    token_admin_client.mint(&player, &10_000_000_000);

    let wager: i128 = 100_000_000; // 10 PHANTOM (Novice)
    let game_id = start_and_play(&env, &client, &player, &Tier::Novice, wager, 3);

    let player_balance_before = token_client.balance(&player);
    let vault_before = client.get_vault();

    let proof = Bytes::from_array(&env, &[0u8; 32]);

    client.settle_game(&game_id, &proof, &true, &3);

    // Game should be settled
    let game = client.get_game(&game_id);
    assert!(game.settled);

    // Player should receive wager + net_profit
    let player_balance_after = token_client.balance(&player);
    assert!(player_balance_after > player_balance_before);

    // Vault reserves should decrease by net_profit
    let vault_after = client.get_vault();
    assert!(vault_after.total_reserves < vault_before.total_reserves);

    // Exposure and games_active should decrease
    assert!(vault_after.active_exposure < vault_before.active_exposure);
    assert_eq!(vault_after.games_active, vault_before.games_active - 1);

    // Stats should reflect the win
    let stats = client.get_stats(&player);
    assert_eq!(stats.games_played, 1);
    assert_eq!(stats.wins, 1);
    assert_eq!(stats.total_wagered, wager);
    assert!(stats.total_earned > 0);
}

#[test]
fn test_settle_game_loss() {
    let (env, client, admin, _, token_client, token_admin_client) = setup_env();

    token_admin_client.mint(&admin, &1_000_000_000_000);
    client.vault_deposit(&admin, &1_000_000_000_000);

    let player = Address::generate(&env);
    token_admin_client.mint(&player, &10_000_000_000);

    let wager: i128 = 100_000_000;
    let game_id = start_and_play(&env, &client, &player, &Tier::Novice, wager, 5);

    let player_balance_before = token_client.balance(&player);
    let vault_before = client.get_vault();

    let proof = Bytes::from_array(&env, &[0u8; 32]);

    client.settle_game(&game_id, &proof, &false, &5);

    // Game should be settled
    let game = client.get_game(&game_id);
    assert!(game.settled);

    // Player balance should NOT change (no transfer on loss)
    let player_balance_after = token_client.balance(&player);
    assert_eq!(player_balance_after, player_balance_before);

    // Vault reserves should INCREASE by the wager
    let vault_after = client.get_vault();
    assert_eq!(
        vault_after.total_reserves,
        vault_before.total_reserves + wager
    );

    // Exposure and games_active should decrease
    assert!(vault_after.active_exposure < vault_before.active_exposure);
    assert_eq!(vault_after.games_active, vault_before.games_active - 1);

    // Stats should reflect the loss
    let stats = client.get_stats(&player);
    assert_eq!(stats.games_played, 1);
    assert_eq!(stats.wins, 0);
    assert_eq!(stats.total_wagered, wager);
    assert_eq!(stats.total_earned, 0);
}

#[test]
fn test_settle_game_already_settled_fails() {
    let (env, client, admin, _, _, token_admin_client) = setup_env();

    token_admin_client.mint(&admin, &1_000_000_000_000);
    client.vault_deposit(&admin, &1_000_000_000_000);

    let player = Address::generate(&env);
    token_admin_client.mint(&player, &10_000_000_000);

    let game_id = start_and_play(&env, &client, &player, &Tier::Novice, 100_000_000, 2);

    let proof = Bytes::from_array(&env, &[0u8; 32]);

    // First settle succeeds
    client.settle_game(&game_id, &proof, &true, &2);

    // Second settle should fail with GameAlreadySettled
    let result = client.try_settle_game(&game_id, &proof, &true, &2);
    assert!(result.is_err());
}

#[test]
fn test_settle_game_invalid_num_rounds_fails() {
    let (env, client, admin, _, _, token_admin_client) = setup_env();

    token_admin_client.mint(&admin, &1_000_000_000_000);
    client.vault_deposit(&admin, &1_000_000_000_000);

    let player = Address::generate(&env);
    token_admin_client.mint(&player, &10_000_000_000);

    // Play 3 rounds but claim 5
    let game_id = start_and_play(&env, &client, &player, &Tier::Novice, 100_000_000, 3);

    let proof = Bytes::from_array(&env, &[0u8; 32]);

    let result = client.try_settle_game(&game_id, &proof, &true, &5);
    assert!(result.is_err());
}

#[test]
fn test_settle_game_zero_rounds_fails() {
    let (env, client, admin, _, _, token_admin_client) = setup_env();

    token_admin_client.mint(&admin, &1_000_000_000_000);
    client.vault_deposit(&admin, &1_000_000_000_000);

    let player = Address::generate(&env);
    token_admin_client.mint(&player, &10_000_000_000);

    // Start a game but don't submit any guesses (rounds_played = 0)
    let game_id = client.start_game(&player, &Tier::Novice, &100_000_000);

    let proof = Bytes::from_array(&env, &[0u8; 32]);

    // Settling with num_rounds=0 should fail
    let result = client.try_settle_game(&game_id, &proof, &true, &0);
    assert!(result.is_err());
}

#[test]
fn test_settle_game_win_payout_accounting() {
    let (env, client, admin, contract_id, token_client, token_admin_client) = setup_env();

    let vault_seed: i128 = 1_000_000_000_000;
    token_admin_client.mint(&admin, &vault_seed);
    client.vault_deposit(&admin, &vault_seed);

    let player = Address::generate(&env);
    token_admin_client.mint(&player, &10_000_000_000);

    let wager: i128 = 100_000_000; // 10 PHANTOM Novice
    // Use all 10 guesses (worst case Novice: 2x, 0% bonus => net_profit = wager)
    let game_id = start_and_play(&env, &client, &player, &Tier::Novice, wager, 10);

    let player_balance_before = token_client.balance(&player);
    let contract_balance_before = token_client.balance(&contract_id);

    let proof = Bytes::from_array(&env, &[0u8; 32]);

    client.settle_game(&game_id, &proof, &true, &10);

    // Novice worst case: basePayout=200M, bonus=0%, net_profit=100M
    let expected_net_profit: i128 = 100_000_000;
    let expected_total_return = wager + expected_net_profit;

    let player_balance_after = token_client.balance(&player);
    assert_eq!(player_balance_after, player_balance_before + expected_total_return);

    let contract_balance_after = token_client.balance(&contract_id);
    assert_eq!(contract_balance_after, contract_balance_before - expected_total_return);

    // Vault reserves should decrease by net_profit
    let vault = client.get_vault();
    assert_eq!(vault.total_reserves, vault_seed - expected_net_profit);

    // Stats
    let stats = client.get_stats(&player);
    assert_eq!(stats.total_earned, expected_net_profit);
}

#[test]
fn test_settle_game_loss_payout_accounting() {
    let (env, client, admin, _, token_client, token_admin_client) = setup_env();

    let vault_seed: i128 = 1_000_000_000_000;
    token_admin_client.mint(&admin, &vault_seed);
    client.vault_deposit(&admin, &vault_seed);

    let player = Address::generate(&env);
    token_admin_client.mint(&player, &10_000_000_000);

    let wager: i128 = 100_000_000;
    let game_id = start_and_play(&env, &client, &player, &Tier::Novice, wager, 10);

    let player_balance_before = token_client.balance(&player);

    let proof = Bytes::from_array(&env, &[0u8; 32]);

    client.settle_game(&game_id, &proof, &false, &10);

    // Player balance unchanged
    let player_balance_after = token_client.balance(&player);
    assert_eq!(player_balance_after, player_balance_before);

    // Vault gains the wager
    let vault = client.get_vault();
    assert_eq!(vault.total_reserves, vault_seed + wager);
    assert_eq!(vault.active_exposure, 0);
    assert_eq!(vault.games_active, 0);
}

#[test]
fn test_settle_game_expert_win_best_case() {
    let (env, client, admin, _, token_client, token_admin_client) = setup_env();

    let vault_seed: i128 = 1_000_000_000_000; // 100k PHANTOM
    token_admin_client.mint(&admin, &vault_seed);
    client.vault_deposit(&admin, &vault_seed);

    let player = Address::generate(&env);
    token_admin_client.mint(&player, &10_000_000_000);

    let wager: i128 = 2_000_000_000; // 200 PHANTOM Expert
    // 1 guess = best case: 10x base, 40% bonus
    let game_id = start_and_play(&env, &client, &player, &Tier::Expert, wager, 1);

    let player_balance_before = token_client.balance(&player);

    let proof = Bytes::from_array(&env, &[0u8; 32]);

    client.settle_game(&game_id, &proof, &true, &1);

    // Expert best case: basePayout=20B, bonus_pct=40, finalPayout=28B, net=26B
    let expected_net_profit: i128 = 26_000_000_000;
    let expected_return = wager + expected_net_profit;

    let player_balance_after = token_client.balance(&player);
    assert_eq!(player_balance_after, player_balance_before + expected_return);

    let stats = client.get_stats(&player);
    assert_eq!(stats.wins, 1);
    assert_eq!(stats.total_earned, expected_net_profit);
}

#[test]
fn test_settle_game_standard_mid_case() {
    let (env, client, admin, _, token_client, token_admin_client) = setup_env();

    let vault_seed: i128 = 1_000_000_000_000;
    token_admin_client.mint(&admin, &vault_seed);
    client.vault_deposit(&admin, &vault_seed);

    let player = Address::generate(&env);
    token_admin_client.mint(&player, &10_000_000_000);

    let wager: i128 = 500_000_000; // 50 PHANTOM Standard
    // 4 guesses used
    let game_id = start_and_play(&env, &client, &player, &Tier::Standard, wager, 4);

    let player_balance_before = token_client.balance(&player);

    let proof = Bytes::from_array(&env, &[0u8; 32]);

    client.settle_game(&game_id, &proof, &true, &4);

    // Standard 4 guesses: basePayout=2.5B, bonus=30%, final=3.25B, net=2.75B
    let expected_net_profit: i128 = 2_750_000_000;
    let expected_return = wager + expected_net_profit;

    let player_balance_after = token_client.balance(&player);
    assert_eq!(player_balance_after, player_balance_before + expected_return);
}

#[test]
fn test_settle_game_multiple_games_stats() {
    let (env, client, admin, _, _, token_admin_client) = setup_env();

    token_admin_client.mint(&admin, &1_000_000_000_000);
    client.vault_deposit(&admin, &1_000_000_000_000);

    let player = Address::generate(&env);
    token_admin_client.mint(&player, &100_000_000_000);

    let wager: i128 = 100_000_000;

    // Game 1: win
    let g1 = start_and_play(&env, &client, &player, &Tier::Novice, wager, 5);
    let proof = Bytes::from_array(&env, &[0u8; 32]);
    client.settle_game(&g1, &proof, &true, &5);

    // Game 2: loss
    let g2 = start_and_play(&env, &client, &player, &Tier::Novice, wager, 8);
    client.settle_game(&g2, &proof, &false, &8);

    // Game 3: win
    let g3 = start_and_play(&env, &client, &player, &Tier::Novice, wager, 2);
    client.settle_game(&g3, &proof, &true, &2);

    let stats = client.get_stats(&player);
    assert_eq!(stats.games_played, 3);
    assert_eq!(stats.wins, 2);
    assert_eq!(stats.total_wagered, wager * 3);
    assert!(stats.total_earned > 0);
}

#[test]
fn test_refund_abandoned_fee_to_vault() {
    let (env, client, admin, contract_id, token_client, token_admin_client) = setup_env();

    // Fund vault
    let vault_seed: i128 = 100_000_000_000;
    token_admin_client.mint(&admin, &vault_seed);
    client.vault_deposit(&admin, &vault_seed);

    let player = Address::generate(&env);
    token_admin_client.mint(&player, &10_000_000_000);

    // Start game at ledger 100
    env.ledger().set(LedgerInfo {
        timestamp: 1000,
        protocol_version: 22,
        sequence_number: 100,
        network_id: [0u8; 32],
        base_reserve: 10,
        min_temp_entry_ttl: 100,
        min_persistent_entry_ttl: 100,
        max_entry_ttl: 10000,
    });

    let wager: i128 = 100_000_000; // 10 PHANTOM Novice
    let game_id = client.start_game(&player, &Tier::Novice, &wager);

    let player_balance_after_start = token_client.balance(&player);
    let contract_balance_after_start = token_client.balance(&contract_id);
    let vault_after_start = client.get_vault();

    // Advance past timeout
    env.ledger().set(LedgerInfo {
        timestamp: 5000,
        protocol_version: 22,
        sequence_number: 900,
        network_id: [0u8; 32],
        base_reserve: 10,
        min_temp_entry_ttl: 100,
        min_persistent_entry_ttl: 100,
        max_entry_ttl: 10000,
    });

    client.refund_abandoned(&game_id);

    let fee = (wager * 500) / 10_000; // 5% = 5_000_000
    let refund_amount = wager - fee;   // 95_000_000

    // Player gets wager minus fee
    let player_balance_after = token_client.balance(&player);
    assert_eq!(player_balance_after, player_balance_after_start + refund_amount);

    // Contract retains the fee (sent back refund_amount, kept fee)
    let contract_balance_after = token_client.balance(&contract_id);
    assert_eq!(contract_balance_after, contract_balance_after_start - refund_amount);

    // Vault reserves increase by exactly the fee amount
    let vault_after = client.get_vault();
    assert_eq!(vault_after.total_reserves, vault_after_start.total_reserves + fee);
    assert_eq!(vault_after.active_exposure, 0);
    assert_eq!(vault_after.games_active, 0);

    // Verify the fee amount is correct (5% of 100_000_000 = 5_000_000)
    assert_eq!(fee, 5_000_000);
    assert_eq!(refund_amount, 95_000_000);
}
