#![no_std]

use soroban_sdk::{contract, contractimpl, Bytes, Env};

#[contract]
pub struct StubVerifier;

#[contractimpl]
impl StubVerifier {
    /// Stub verifier that always returns true.
    /// Matches the UltraHonk verifier interface: verify_proof(public_inputs, proof_bytes).
    pub fn verify_proof(_env: Env, _public_inputs: Bytes, _proof_bytes: Bytes) -> Result<bool, soroban_sdk::Error> {
        Ok(true)
    }
}
