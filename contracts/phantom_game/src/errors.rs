use soroban_sdk::contracterror;

#[contracterror]
#[derive(Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum PhantomError {
    WagerTooLow = 1,
    WagerTooHigh = 2,
    GameNotFound = 3,
    GameAlreadySettled = 4,
    ProofVerificationFailed = 5,
    TimeoutNotReached = 6,
    SignupAlreadyClaimed = 7,
    InvalidGuessCount = 8,
    GameAlreadyComplete = 9,
    RoundPending = 10,
    NoPendingRound = 11,
    ResolveTooEarly = 12,
    RoundNotFound = 13,
}
