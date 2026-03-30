#![cfg(test)]

extern crate std;

use soroban_sdk::{
    contract, contractimpl,
    testutils::{Address as _, BytesN as _, Ledger, LedgerInfo},
    token, Address, Bytes, BytesN, Env,
};

use crate::types::{Config, Tier, TierConfig};
use crate::{PhantomError, PhantomGameContract, PhantomGameContractClient};

#[contract]
pub struct StubVerifier;

#[contractimpl]
impl StubVerifier {
    pub fn verify_proof(
        _env: Env,
        _public_inputs: Bytes,
        _proof_bytes: Bytes,
    ) -> Result<bool, soroban_sdk::Error> {
        Ok(true)
    }
}

fn default_tier_configs() -> (TierConfig, TierConfig, TierConfig) {
    (
        TierConfig {
            max_guesses: 10,
            min_wager: 100_000_000,
            max_wager: 100_000_000,
            base_multiplier: 200,
        },
        TierConfig {
            max_guesses: 7,
            min_wager: 500_000_000,
            max_wager: 500_000_000,
            base_multiplier: 500,
        },
        TierConfig {
            max_guesses: 5,
            min_wager: 2_000_000_000,
            max_wager: 2_000_000_000,
            base_multiplier: 1000,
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
    let resolver = Address::generate(&env);
    let (novice, standard, expert) = default_tier_configs();
    let verifier_id = env.register(StubVerifier, ());
    let config = Config {
        admin: admin.clone(),
        resolver: resolver.clone(),
        token_id: Address::generate(&env),
        verifier_id,
        timeout_ledgers: 720,
        abandon_fee_bp: 500,
        signup_bonus_amount: 10_000_000_000,
        tier_novice: novice,
        tier_standard: standard,
        tier_expert: expert,
    };

    let contract_id = env.register(PhantomGameContract, (config.clone(),));
    let client = PhantomGameContractClient::new(&env, &contract_id);

    let token_id = env.register_stellar_asset_contract_v2(contract_id.clone());
    let token_client = token::Client::new(&env, &token_id.address());
    let token_admin_client = token::StellarAssetClient::new(&env, &token_id.address());

    let config = Config {
        token_id: token_id.address(),
        ..config
    };
    client.update_config(&config);

    (
        env,
        client,
        admin,
        resolver,
        token_client,
        token_admin_client,
    )
}

fn set_ledger(env: &Env, sequence_number: u32) {
    env.ledger().set(LedgerInfo {
        timestamp: sequence_number as u64 * 5,
        protocol_version: 22,
        sequence_number,
        network_id: [0u8; 32],
        base_reserve: 10,
        min_temp_entry_ttl: 100,
        min_persistent_entry_ttl: 100,
        max_entry_ttl: 10000,
    });
}

fn fund_player(token_admin_client: &token::StellarAssetClient, player: &Address, amount: i128) {
    token_admin_client.mint(player, &amount);
}

fn commit_and_resolve_round(
    env: &Env,
    client: &PhantomGameContractClient,
    resolver: &Address,
    game_id: u64,
) -> (BytesN<32>, u64) {
    let hash = BytesN::<32>::random(env);
    let _round_index = client.commit_guess(&game_id, &hash);
    let commit_ledger = client.get_pending_round(&game_id).commit_ledger;
    set_ledger(env, commit_ledger + 1);
    let entropy = client.resolve_round(&game_id);
    let auths = env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, resolver.clone());
    (hash, entropy)
}

fn start_and_play(
    env: &Env,
    client: &PhantomGameContractClient,
    resolver: &Address,
    player: &Address,
    tier: &Tier,
    wager: i128,
    num_rounds: u32,
) -> u64 {
    let game_id = client.start_game(player, tier, &wager);
    for _ in 0..num_rounds {
        let _ = commit_and_resolve_round(env, client, resolver, game_id);
    }
    game_id
}

#[test]
fn test_constructor_sets_config() {
    let (_env, client, admin, resolver, _, _) = setup_env();

    let config = client.get_config();
    assert_eq!(config.admin, admin);
    assert_eq!(config.resolver, resolver);
    assert_eq!(config.timeout_ledgers, 720);
}

#[test]
fn test_version_reports_upgradeable_generation() {
    let (_env, client, _admin, _resolver, _, _) = setup_env();
    assert_eq!(client.version(), 2);
}

#[test]
fn test_upgrade_requires_uploaded_wasm() {
    let (env, client, _admin, _resolver, _token_client, _) = setup_env();
    let missing_wasm_hash = BytesN::<32>::random(&env);

    let result = client.try_upgrade(&missing_wasm_hash);
    assert!(result.is_err());
    assert_eq!(client.version(), 2);
}

#[test]
fn test_start_game_tracks_last_action_ledger() {
    let (env, client, _admin, _resolver, token_client, token_admin_client) = setup_env();
    let player = Address::generate(&env);
    fund_player(&token_admin_client, &player, 10_000_000_000);

    set_ledger(&env, 55);
    let game_id = client.start_game(&player, &Tier::Novice, &100_000_000);

    let game = client.get_game(&game_id);
    assert_eq!(game.last_action_ledger, 55);
    assert_eq!(token_client.balance(&player), 10_000_000_000 - 100_000_000);
}

#[test]
fn test_commit_guess_stores_pending_round() {
    let (env, client, _admin, _resolver, _token_client, token_admin_client) = setup_env();
    let player = Address::generate(&env);
    fund_player(&token_admin_client, &player, 10_000_000_000);

    set_ledger(&env, 100);
    let game_id = client.start_game(&player, &Tier::Standard, &500_000_000);
    let guess_hash = BytesN::<32>::random(&env);

    let round_index = client.commit_guess(&game_id, &guess_hash);
    assert_eq!(round_index, 0);

    let auths = env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, player.clone());

    let pending = client.get_pending_round(&game_id);
    assert_eq!(pending.guess_hash, guess_hash);
    assert_eq!(pending.round_index, 0);
    assert_eq!(pending.commit_ledger, 100);

    let game = client.get_game(&game_id);
    assert_eq!(game.rounds_played, 0);
    assert_eq!(game.last_action_ledger, 100);
}

#[test]
fn test_commit_guess_rejects_when_round_pending() {
    let (env, client, _admin, _resolver, _token_client, token_admin_client) = setup_env();
    let player = Address::generate(&env);
    fund_player(&token_admin_client, &player, 10_000_000_000);

    let game_id = client.start_game(&player, &Tier::Novice, &100_000_000);
    client.commit_guess(&game_id, &BytesN::<32>::random(&env));

    let result = client.try_commit_guess(&game_id, &BytesN::<32>::random(&env));
    assert!(result.is_err());
}

#[test]
fn test_resolve_round_requires_pending_round() {
    let (env, client, _admin, _resolver, _token_client, token_admin_client) = setup_env();
    let player = Address::generate(&env);
    fund_player(&token_admin_client, &player, 10_000_000_000);

    let game_id = client.start_game(&player, &Tier::Novice, &100_000_000);
    let result = client.try_resolve_round(&game_id);
    assert!(result.is_err());
}

#[test]
fn test_resolve_round_requires_later_ledger() {
    let (env, client, _admin, _resolver, _token_client, token_admin_client) = setup_env();
    let player = Address::generate(&env);
    fund_player(&token_admin_client, &player, 10_000_000_000);

    set_ledger(&env, 220);
    let game_id = client.start_game(&player, &Tier::Novice, &100_000_000);
    client.commit_guess(&game_id, &BytesN::<32>::random(&env));

    let result = client.try_resolve_round(&game_id);
    assert!(result.is_err());
}

#[test]
fn test_resolve_round_finalizes_pending_round() {
    let (env, client, _admin, resolver, _token_client, token_admin_client) = setup_env();
    let player = Address::generate(&env);
    fund_player(&token_admin_client, &player, 10_000_000_000);

    let game_id = client.start_game(&player, &Tier::Novice, &100_000_000);
    let guess_hash = BytesN::<32>::random(&env);
    client.commit_guess(&game_id, &guess_hash);

    set_ledger(&env, 2);
    let entropy = client.resolve_round(&game_id);

    let auths = env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, resolver);

    let round = client.get_round(&game_id, &0);
    assert_eq!(round.guess_hash, guess_hash);
    assert_eq!(round.entropy, entropy);

    let game = client.get_game(&game_id);
    assert_eq!(game.rounds_played, 1);
    assert_eq!(game.last_action_ledger, 2);

    let pending = client.try_get_pending_round(&game_id);
    assert!(pending.is_err());
}

#[test]
fn test_get_round_distinguishes_missing_round_from_missing_game() {
    let (env, client, _admin, _resolver, _token_client, token_admin_client) = setup_env();
    let player = Address::generate(&env);
    fund_player(&token_admin_client, &player, 10_000_000_000);

    let game_id = client.start_game(&player, &Tier::Novice, &100_000_000);

    let missing_round = client.try_get_round(&game_id, &0);
    assert_eq!(missing_round, Err(Ok(PhantomError::RoundNotFound)));

    let missing_game = client.try_get_round(&999u64, &0);
    assert_eq!(missing_game, Err(Ok(PhantomError::GameNotFound)));

    let missing_pending = client.try_get_pending_round(&999u64);
    assert_eq!(missing_pending, Err(Ok(PhantomError::GameNotFound)));
}

#[test]
fn test_max_rounds_block_new_commits() {
    let (env, client, _admin, resolver, _token_client, token_admin_client) = setup_env();
    let player = Address::generate(&env);
    fund_player(&token_admin_client, &player, 10_000_000_000);

    let game_id = start_and_play(
        &env,
        &client,
        &resolver,
        &player,
        &Tier::Expert,
        2_000_000_000,
        5,
    );

    let result = client.try_commit_guess(&game_id, &BytesN::<32>::random(&env));
    assert!(result.is_err());
}

#[test]
fn test_settle_game_rejects_pending_round() {
    let (env, client, _admin, _resolver, _token_client, token_admin_client) = setup_env();
    let player = Address::generate(&env);
    fund_player(&token_admin_client, &player, 10_000_000_000);

    let game_id = client.start_game(&player, &Tier::Novice, &100_000_000);
    client.commit_guess(&game_id, &BytesN::<32>::random(&env));
    let proof = Bytes::from_array(&env, &[0u8; 32]);

    let result = client.try_settle_game(&game_id, &proof, &true, &0);
    assert!(result.is_err());
}

#[test]
fn test_refund_abandoned_unrefined_game_refunds_minus_fee() {
    let (env, client, _admin, _resolver, token_client, token_admin_client) = setup_env();
    let player = Address::generate(&env);
    fund_player(&token_admin_client, &player, 10_000_000_000);

    set_ledger(&env, 100);
    let game_id = client.start_game(&player, &Tier::Novice, &100_000_000);
    let player_balance_after_start = token_client.balance(&player);

    set_ledger(&env, 819);
    let result = client.try_refund_abandoned(&game_id);
    assert!(result.is_err());

    set_ledger(&env, 821);
    client.refund_abandoned(&game_id);

    let refund_amount = 95_000_000;
    assert_eq!(
        token_client.balance(&player),
        player_balance_after_start + refund_amount
    );
    assert!(client.get_game(&game_id).settled);
}

#[test]
fn test_refund_pending_first_round_refunds_minus_fee() {
    let (env, client, _admin, _resolver, token_client, token_admin_client) = setup_env();
    let player = Address::generate(&env);
    fund_player(&token_admin_client, &player, 10_000_000_000);

    set_ledger(&env, 100);
    let game_id = client.start_game(&player, &Tier::Novice, &100_000_000);
    client.commit_guess(&game_id, &BytesN::<32>::random(&env));
    let player_balance_after_commit = token_client.balance(&player);

    set_ledger(&env, 819);
    let result = client.try_refund_abandoned(&game_id);
    assert!(result.is_err());

    set_ledger(&env, 821);
    client.refund_abandoned(&game_id);

    assert_eq!(
        token_client.balance(&player),
        player_balance_after_commit + 95_000_000
    );
    assert!(client.try_get_pending_round(&game_id).is_err());
    assert_eq!(client.get_stats(&player).games_played, 0);
}

#[test]
fn test_refund_after_resolved_round_forfeits_game() {
    let (env, client, _admin, resolver, token_client, token_admin_client) = setup_env();
    let player = Address::generate(&env);
    fund_player(&token_admin_client, &player, 10_000_000_000);

    let game_id = start_and_play(
        &env,
        &client,
        &resolver,
        &player,
        &Tier::Novice,
        100_000_000,
        1,
    );
    let balance_before_refund = token_client.balance(&player);

    set_ledger(&env, client.get_game(&game_id).last_action_ledger + 721);
    client.refund_abandoned(&game_id);

    assert_eq!(token_client.balance(&player), balance_before_refund);
    let stats = client.get_stats(&player);
    assert_eq!(stats.games_played, 1);
    assert_eq!(stats.wins, 0);
    assert_eq!(stats.total_wagered, 100_000_000);
}

#[test]
fn test_refund_pending_after_resolved_round_forfeits_and_clears_pending() {
    let (env, client, _admin, resolver, token_client, token_admin_client) = setup_env();
    let player = Address::generate(&env);
    fund_player(&token_admin_client, &player, 10_000_000_000);

    let game_id = start_and_play(
        &env,
        &client,
        &resolver,
        &player,
        &Tier::Novice,
        100_000_000,
        1,
    );

    client.commit_guess(&game_id, &BytesN::<32>::random(&env));
    let balance_before_refund = token_client.balance(&player);
    let last_action = client.get_game(&game_id).last_action_ledger;

    set_ledger(&env, last_action + 721);
    client.refund_abandoned(&game_id);

    assert_eq!(token_client.balance(&player), balance_before_refund);
    assert!(client.try_get_pending_round(&game_id).is_err());
    let stats = client.get_stats(&player);
    assert_eq!(stats.games_played, 1);
    assert_eq!(stats.total_wagered, 100_000_000);
}

#[test]
fn test_signup_bonus() {
    let (env, client, _admin, _resolver, token_client, _) = setup_env();
    let player = Address::generate(&env);

    let stats = client.get_stats(&player);
    assert!(!stats.signup_claimed);

    client.signup_bonus(&player);

    assert_eq!(token_client.balance(&player), 10_000_000_000);
    assert!(client.get_stats(&player).signup_claimed);
}

#[test]
fn test_signup_bonus_twice_fails() {
    let (env, client, _admin, _resolver, _token_client, _) = setup_env();
    let player = Address::generate(&env);

    client.signup_bonus(&player);
    let result = client.try_signup_bonus(&player);
    assert!(result.is_err());
}

#[test]
fn test_get_stats_default() {
    let (env, client, _admin, _resolver, _token_client, _) = setup_env();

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
    let (env, client, _admin, _resolver, _token_client, token_admin_client) = setup_env();
    let player = Address::generate(&env);
    fund_player(&token_admin_client, &player, 100_000_000_000);

    let id1 = client.start_game(&player, &Tier::Novice, &100_000_000);
    let id2 = client.start_game(&player, &Tier::Novice, &100_000_000);
    let id3 = client.start_game(&player, &Tier::Novice, &100_000_000);

    assert_eq!(id1, 0);
    assert_eq!(id2, 1);
    assert_eq!(id3, 2);
}

#[test]
fn test_multiple_games_can_run_concurrently() {
    let (env, client, _admin, _resolver, _token_client, token_admin_client) = setup_env();
    let player = Address::generate(&env);
    fund_player(&token_admin_client, &player, 100_000_000_000);

    let id1 = client.start_game(&player, &Tier::Novice, &100_000_000);
    let id2 = client.start_game(&player, &Tier::Standard, &500_000_000);

    assert!(!client.get_game(&id1).settled);
    assert!(!client.get_game(&id2).settled);
}

#[test]
fn test_update_config() {
    let (env, client, admin, resolver, _token_client, _) = setup_env();

    let config = client.get_config();
    assert_eq!(config.admin, admin);
    assert_eq!(config.resolver, resolver);

    let new_resolver = Address::generate(&env);
    let mut updated = config.clone();
    updated.resolver = new_resolver.clone();

    client.update_config(&updated);
    assert_eq!(client.get_config().resolver, new_resolver);
}

#[test]
fn test_settle_game_win() {
    let (env, client, _admin, resolver, token_client, token_admin_client) = setup_env();
    let player = Address::generate(&env);
    fund_player(&token_admin_client, &player, 10_000_000_000);

    let wager: i128 = 100_000_000;
    let game_id = start_and_play(&env, &client, &resolver, &player, &Tier::Novice, wager, 3);
    let player_balance_before = token_client.balance(&player);
    let proof = Bytes::from_array(&env, &[0u8; 32]);

    client.settle_game(&game_id, &proof, &true, &3);

    assert!(client.get_game(&game_id).settled);
    assert!(token_client.balance(&player) > player_balance_before);

    let stats = client.get_stats(&player);
    assert_eq!(stats.games_played, 1);
    assert_eq!(stats.wins, 1);
    assert_eq!(stats.total_wagered, wager);
    assert!(stats.total_earned > 0);
}

#[test]
fn test_settle_game_loss() {
    let (env, client, _admin, resolver, token_client, token_admin_client) = setup_env();
    let player = Address::generate(&env);
    fund_player(&token_admin_client, &player, 10_000_000_000);

    let wager: i128 = 100_000_000;
    let game_id = start_and_play(&env, &client, &resolver, &player, &Tier::Novice, wager, 5);
    let player_balance_before = token_client.balance(&player);
    let proof = Bytes::from_array(&env, &[0u8; 32]);

    client.settle_game(&game_id, &proof, &false, &5);

    assert!(client.get_game(&game_id).settled);
    assert_eq!(token_client.balance(&player), player_balance_before);

    let stats = client.get_stats(&player);
    assert_eq!(stats.games_played, 1);
    assert_eq!(stats.wins, 0);
    assert_eq!(stats.total_wagered, wager);
    assert_eq!(stats.total_earned, 0);
}

#[test]
fn test_settle_game_already_settled_fails() {
    let (env, client, _admin, resolver, _token_client, token_admin_client) = setup_env();
    let player = Address::generate(&env);
    fund_player(&token_admin_client, &player, 10_000_000_000);

    let game_id = start_and_play(
        &env,
        &client,
        &resolver,
        &player,
        &Tier::Novice,
        100_000_000,
        2,
    );
    let proof = Bytes::from_array(&env, &[0u8; 32]);

    client.settle_game(&game_id, &proof, &true, &2);

    let result = client.try_settle_game(&game_id, &proof, &true, &2);
    assert!(result.is_err());
}

#[test]
fn test_settle_game_invalid_num_rounds_fails() {
    let (env, client, _admin, resolver, _token_client, token_admin_client) = setup_env();
    let player = Address::generate(&env);
    fund_player(&token_admin_client, &player, 10_000_000_000);

    let game_id = start_and_play(
        &env,
        &client,
        &resolver,
        &player,
        &Tier::Novice,
        100_000_000,
        3,
    );
    let proof = Bytes::from_array(&env, &[0u8; 32]);

    let result = client.try_settle_game(&game_id, &proof, &true, &5);
    assert!(result.is_err());
}

#[test]
fn test_settle_game_zero_rounds_fails() {
    let (env, client, _admin, _resolver, _token_client, token_admin_client) = setup_env();
    let player = Address::generate(&env);
    fund_player(&token_admin_client, &player, 10_000_000_000);

    let game_id = client.start_game(&player, &Tier::Novice, &100_000_000);
    let proof = Bytes::from_array(&env, &[0u8; 32]);

    let result = client.try_settle_game(&game_id, &proof, &true, &0);
    assert!(result.is_err());
}

#[test]
fn test_settle_game_win_payout_accounting() {
    let (env, client, _admin, resolver, token_client, token_admin_client) = setup_env();
    let player = Address::generate(&env);
    fund_player(&token_admin_client, &player, 10_000_000_000);

    let wager: i128 = 100_000_000;
    let game_id = start_and_play(&env, &client, &resolver, &player, &Tier::Novice, wager, 10);
    let player_balance_before_settle = token_client.balance(&player);
    let proof = Bytes::from_array(&env, &[0u8; 32]);

    client.settle_game(&game_id, &proof, &true, &10);

    let expected_net_profit: i128 = 100_000_000;
    assert_eq!(
        token_client.balance(&player),
        player_balance_before_settle + wager + expected_net_profit
    );
    assert_eq!(client.get_stats(&player).total_earned, expected_net_profit);
}

#[test]
fn test_settle_game_loss_payout_accounting() {
    let (env, client, _admin, resolver, token_client, token_admin_client) = setup_env();
    let player = Address::generate(&env);
    fund_player(&token_admin_client, &player, 10_000_000_000);

    let wager: i128 = 100_000_000;
    let game_id = start_and_play(&env, &client, &resolver, &player, &Tier::Novice, wager, 10);
    let player_balance_before = token_client.balance(&player);
    let proof = Bytes::from_array(&env, &[0u8; 32]);

    client.settle_game(&game_id, &proof, &false, &10);

    assert_eq!(token_client.balance(&player), player_balance_before);
}

#[test]
fn test_settle_game_expert_win_best_case() {
    let (env, client, _admin, resolver, token_client, token_admin_client) = setup_env();
    let player = Address::generate(&env);
    fund_player(&token_admin_client, &player, 10_000_000_000);

    let wager: i128 = 2_000_000_000;
    let game_id = start_and_play(&env, &client, &resolver, &player, &Tier::Expert, wager, 1);
    let player_balance_before = token_client.balance(&player);
    let proof = Bytes::from_array(&env, &[0u8; 32]);

    client.settle_game(&game_id, &proof, &true, &1);

    let expected_net_profit: i128 = 26_000_000_000;
    assert_eq!(
        token_client.balance(&player),
        player_balance_before + wager + expected_net_profit
    );
    assert_eq!(client.get_stats(&player).total_earned, expected_net_profit);
}

#[test]
fn test_settle_game_standard_mid_case() {
    let (env, client, _admin, resolver, token_client, token_admin_client) = setup_env();
    let player = Address::generate(&env);
    fund_player(&token_admin_client, &player, 10_000_000_000);

    let wager: i128 = 500_000_000;
    let game_id = start_and_play(&env, &client, &resolver, &player, &Tier::Standard, wager, 4);
    let player_balance_before = token_client.balance(&player);
    let proof = Bytes::from_array(&env, &[0u8; 32]);

    client.settle_game(&game_id, &proof, &true, &4);

    let expected_net_profit: i128 = 2_750_000_000;
    assert_eq!(
        token_client.balance(&player),
        player_balance_before + wager + expected_net_profit
    );
}

#[test]
fn test_settle_game_multiple_games_stats() {
    let (env, client, _admin, resolver, _token_client, token_admin_client) = setup_env();
    let player = Address::generate(&env);
    fund_player(&token_admin_client, &player, 100_000_000_000);

    let wager: i128 = 100_000_000;
    let proof = Bytes::from_array(&env, &[0u8; 32]);

    let g1 = start_and_play(&env, &client, &resolver, &player, &Tier::Novice, wager, 5);
    client.settle_game(&g1, &proof, &true, &5);

    let g2 = start_and_play(&env, &client, &resolver, &player, &Tier::Novice, wager, 8);
    client.settle_game(&g2, &proof, &false, &8);

    let g3 = start_and_play(&env, &client, &resolver, &player, &Tier::Novice, wager, 2);
    client.settle_game(&g3, &proof, &true, &2);

    let stats = client.get_stats(&player);
    assert_eq!(stats.games_played, 3);
    assert_eq!(stats.wins, 2);
    assert_eq!(stats.total_wagered, wager * 3);
    assert!(stats.total_earned > 0);
}
