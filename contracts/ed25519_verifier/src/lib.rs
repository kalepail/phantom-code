#![no_std]

use soroban_sdk::{contract, contractimpl, Bytes, BytesN, Env, Vec};

#[contract]
pub struct Ed25519Verifier;

#[contractimpl]
impl Ed25519Verifier {
    /// Verify an Ed25519 signature against a message hash and public key.
    ///
    /// Called by the smart account contract's `__check_auth` when an
    /// External signer backed by this verifier is used.
    ///
    /// - `signature_payload`: The hash of the auth preimage (32 bytes).
    /// - `key_data`: The 32-byte Ed25519 public key.
    /// - `sig_data`: The 64-byte Ed25519 signature.
    pub fn verify(
        e: Env,
        signature_payload: Bytes,
        key_data: BytesN<32>,
        sig_data: BytesN<64>,
    ) -> bool {
        e.crypto()
            .ed25519_verify(&key_data, &signature_payload, &sig_data);
        true
    }

    /// Returns the canonical byte representation of an Ed25519 public key.
    pub fn canonicalize_key(e: Env, key_data: BytesN<32>) -> Bytes {
        Bytes::from_slice(&e, &key_data.to_array())
    }

    /// Canonicalizes a batch of Ed25519 public keys.
    pub fn batch_canonicalize_key(e: Env, keys_data: Vec<BytesN<32>>) -> Vec<Bytes> {
        let mut result = Vec::new(&e);
        for key in keys_data.iter() {
            result.push_back(Bytes::from_slice(&e, &key.to_array()));
        }
        result
    }
}
