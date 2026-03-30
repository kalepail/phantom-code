use soroban_sdk::{symbol_short, Address, BytesN, Env};

use crate::types::Tier;

pub fn emit_game_created(env: &Env, game_id: u64, player: &Address, tier: &Tier, wager: i128) {
    env.events().publish(
        (symbol_short!("game"), symbol_short!("created")),
        (game_id, player.clone(), tier.clone(), wager),
    );
}

pub fn emit_guess_committed(env: &Env, game_id: u64, round_index: u32, commit_ledger: u32) {
    env.events().publish(
        (symbol_short!("game"), symbol_short!("commit")),
        (game_id, round_index, commit_ledger),
    );
}

pub fn emit_round_resolved(env: &Env, game_id: u64, round_index: u32, entropy: u64) {
    env.events().publish(
        (symbol_short!("game"), symbol_short!("resolve")),
        (game_id, round_index, entropy),
    );
}

pub fn emit_game_settled(env: &Env, game_id: u64, player: &Address, won: bool, payout: i128) {
    env.events().publish(
        (symbol_short!("game"), symbol_short!("settled")),
        (game_id, player.clone(), won, payout),
    );
}

pub fn emit_game_refunded(env: &Env, game_id: u64, player: &Address, wager: i128) {
    env.events().publish(
        (symbol_short!("game"), symbol_short!("refund")),
        (game_id, player.clone(), wager),
    );
}

pub fn emit_signup_bonus(env: &Env, player: &Address, amount: i128) {
    env.events().publish(
        (symbol_short!("signup"), symbol_short!("bonus")),
        (player.clone(), amount),
    );
}

pub fn emit_contract_upgraded(env: &Env, new_wasm_hash: &BytesN<32>) {
    env.events().publish(
        (symbol_short!("admin"), symbol_short!("upgrade")),
        new_wasm_hash,
    );
}
