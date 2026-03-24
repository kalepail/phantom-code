use soroban_sdk::{Address, Env};

use crate::types::{Config, DataKey, Game, PendingRound, RoundData, Stats};

/// TTL constants for storage management.
/// Instance storage (Config, NextGameId): extend when below threshold.
const INSTANCE_TTL_THRESHOLD: u32 = 17_280; // ~1 day at 5s/ledger
const INSTANCE_TTL_EXTEND: u32 = 518_400; // ~30 days

/// Persistent storage (Game, Round, Stats): extend per-key.
const PERSISTENT_TTL_THRESHOLD: u32 = 17_280; // ~1 day
const PERSISTENT_TTL_EXTEND: u32 = 518_400; // ~30 days

/// Bump instance storage TTL on every write/access to keep contract alive.
pub fn extend_instance_ttl(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND);
}

/// Bump persistent storage TTL for a specific key.
fn extend_persistent_ttl(env: &Env, key: &DataKey) {
    env.storage()
        .persistent()
        .extend_ttl(key, PERSISTENT_TTL_THRESHOLD, PERSISTENT_TTL_EXTEND);
}

// --- Config (Instance storage) ---

pub fn get_config(env: &Env) -> Config {
    extend_instance_ttl(env);
    env.storage().instance().get(&DataKey::Config).unwrap()
}

pub fn set_config(env: &Env, config: &Config) {
    env.storage().instance().set(&DataKey::Config, config);
    extend_instance_ttl(env);
}

// --- NextGameId (Instance storage) ---

pub fn next_game_id(env: &Env) -> u64 {
    let id: u64 = env
        .storage()
        .instance()
        .get(&DataKey::NextGameId)
        .unwrap_or(0);
    env.storage()
        .instance()
        .set(&DataKey::NextGameId, &(id + 1));
    extend_instance_ttl(env);
    id
}

// --- Game (Persistent storage) ---

pub fn get_game(env: &Env, game_id: u64) -> Option<Game> {
    let key = DataKey::Game(game_id);
    let game: Option<Game> = env.storage().persistent().get(&key);
    if game.is_some() {
        extend_persistent_ttl(env, &key);
    }
    game
}

pub fn set_game(env: &Env, game_id: u64, game: &Game) {
    let key = DataKey::Game(game_id);
    env.storage().persistent().set(&key, game);
    extend_persistent_ttl(env, &key);
}

// --- Round (Persistent storage) ---

pub fn get_pending_round(env: &Env, game_id: u64) -> Option<PendingRound> {
    let key = DataKey::PendingRound(game_id);
    let round: Option<PendingRound> = env.storage().persistent().get(&key);
    if round.is_some() {
        extend_persistent_ttl(env, &key);
    }
    round
}

pub fn set_pending_round(env: &Env, game_id: u64, round: &PendingRound) {
    let key = DataKey::PendingRound(game_id);
    env.storage().persistent().set(&key, round);
    extend_persistent_ttl(env, &key);
}

pub fn remove_pending_round(env: &Env, game_id: u64) {
    let key = DataKey::PendingRound(game_id);
    env.storage().persistent().remove(&key);
}

pub fn get_round(env: &Env, game_id: u64, round_index: u32) -> Option<RoundData> {
    let key = DataKey::Round(game_id, round_index);
    let round: Option<RoundData> = env.storage().persistent().get(&key);
    if round.is_some() {
        extend_persistent_ttl(env, &key);
    }
    round
}

pub fn set_round(env: &Env, game_id: u64, round_index: u32, round: &RoundData) {
    let key = DataKey::Round(game_id, round_index);
    env.storage().persistent().set(&key, round);
    extend_persistent_ttl(env, &key);
}

// --- Stats (Persistent storage) ---

pub fn get_stats(env: &Env, player: &Address) -> Stats {
    let key = DataKey::Stats(player.clone());
    let stats = env.storage().persistent().get(&key).unwrap_or(Stats {
        games_played: 0,
        wins: 0,
        total_wagered: 0,
        total_earned: 0,
        signup_claimed: false,
    });
    if env.storage().persistent().has(&key) {
        extend_persistent_ttl(env, &key);
    }
    stats
}

pub fn set_stats(env: &Env, player: &Address, stats: &Stats) {
    let key = DataKey::Stats(player.clone());
    env.storage().persistent().set(&key, stats);
    extend_persistent_ttl(env, &key);
}
