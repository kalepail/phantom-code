#![no_std]

use soroban_sdk::{contract, contracterror, contractimpl, contracttype, Bytes, BytesN, Env};
use ultrahonk_soroban_verifier::UltraHonkVerifier;

#[contracttype]
#[derive(Clone)]
enum DataKey {
    VkBytes,
    VkHash,
}

#[contracterror]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum UltraHonkVerifierError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidVerificationKey = 3,
    ProofRejected = 4,
}

#[contract]
pub struct UltraHonkVerifierContract;

#[contractimpl]
impl UltraHonkVerifierContract {
    pub fn __constructor(env: Env, vk_bytes: Bytes) -> Result<(), UltraHonkVerifierError> {
        if env.storage().instance().has(&DataKey::VkBytes) {
            return Err(UltraHonkVerifierError::AlreadyInitialized);
        }

        UltraHonkVerifier::new(&env, &vk_bytes)
            .map_err(|_| UltraHonkVerifierError::InvalidVerificationKey)?;
        let vk_hash: BytesN<32> = env.crypto().keccak256(&vk_bytes).into();

        env.storage().instance().set(&DataKey::VkBytes, &vk_bytes);
        env.storage().instance().set(&DataKey::VkHash, &vk_hash);

        Ok(())
    }

    pub fn get_vk_hash(env: Env) -> Result<BytesN<32>, UltraHonkVerifierError> {
        env.storage()
            .instance()
            .get(&DataKey::VkHash)
            .ok_or(UltraHonkVerifierError::NotInitialized)
    }

    pub fn verify_proof(
        env: Env,
        public_inputs: Bytes,
        proof_bytes: Bytes,
    ) -> Result<bool, UltraHonkVerifierError> {
        let vk_bytes: Bytes = env
            .storage()
            .instance()
            .get(&DataKey::VkBytes)
            .ok_or(UltraHonkVerifierError::NotInitialized)?;
        let verifier = UltraHonkVerifier::new(&env, &vk_bytes)
            .map_err(|_| UltraHonkVerifierError::InvalidVerificationKey)?;

        verifier
            .verify(&proof_bytes, &public_inputs)
            .map_err(|_| UltraHonkVerifierError::ProofRejected)?;

        Ok(true)
    }
}

