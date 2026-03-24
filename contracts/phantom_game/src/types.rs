use soroban_sdk::{contracttype, Address, BytesN};

/// Difficulty tiers: Novice (10 guesses), Standard (7), Expert (5).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Tier {
    Novice = 0,
    Standard = 1,
    Expert = 2,
}

/// Per-tier configuration.
/// base_multiplier is stored in hundredths: 150 = 1.50x, 250 = 2.50x, 500 = 5.00x.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TierConfig {
    pub max_guesses: u32,
    pub min_wager: i128,
    pub max_wager: i128,
    /// Base multiplier in hundredths (150 = 1.50x).
    pub base_multiplier: u32,
}

/// Global contract configuration.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub admin: Address,
    /// Address allowed to resolve committed rounds.
    pub resolver: Address,
    /// SAC token contract address for PHANTOM.
    pub token_id: Address,
    /// UltraHonk verifier contract address.
    pub verifier_id: Address,
    /// Ledgers since the most recent game activity before refund is allowed.
    pub timeout_ledgers: u32,
    /// Abandonment fee in basis points (500 = 5%). Forfeited portion of wager on abandon.
    pub abandon_fee_bp: u32,
    /// Signup bonus amount (in token smallest units, e.g. 1000 * 10^7).
    pub signup_bonus_amount: i128,
    /// Tier configs.
    pub tier_novice: TierConfig,
    pub tier_standard: TierConfig,
    pub tier_expert: TierConfig,
}

/// Active game record stored on-chain.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Game {
    pub player: Address,
    pub tier: Tier,
    pub wager: i128,
    pub max_guesses: u32,
    /// Number of fully resolved rounds.
    pub rounds_played: u32,
    /// Ledger of the most recent player or resolver action.
    pub last_action_ledger: u32,
    pub settled: bool,
}

/// A committed round waiting for resolver-side entropy generation.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingRound {
    pub guess_hash: BytesN<32>,
    pub round_index: u32,
    pub commit_ledger: u32,
}

/// Per-round data stored on-chain.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RoundData {
    /// Poseidon2 hash of 4 guess digits, committed before entropy is resolved.
    pub guess_hash: BytesN<32>,
    /// On-chain entropy generated during delayed resolution.
    pub entropy: u64,
}

/// Per-player stats.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Stats {
    pub games_played: u32,
    pub wins: u32,
    pub total_wagered: i128,
    pub total_earned: i128,
    pub signup_claimed: bool,
}

/// Storage key enum for all contract data.
#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Config,
    NextGameId,
    Game(u64),
    PendingRound(u64),
    Round(u64, u32),
    Stats(Address),
}
