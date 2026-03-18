use soroban_sdk::contracterror;

#[contracterror]
#[derive(Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum PhantomError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidTier = 3,
    WagerTooLow = 4,
    WagerTooHigh = 5,
    InsufficientVault = 6,
    ExposureLimitExceeded = 7,
    GameNotFound = 8,
    GameAlreadySettled = 9,
    NotGamePlayer = 10,
    ProofVerificationFailed = 11,
    TimeoutNotReached = 12,
    SignupAlreadyClaimed = 13,
    NotAdmin = 14,
    InvalidGuessCount = 15,
    InvalidGuessDigit = 16,
    GameAlreadyComplete = 17,
}
