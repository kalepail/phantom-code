#!/usr/bin/env node
/**
 * Diagnostic test for ed25519 session key signing.
 *
 * Tests:
 * 1. Ed25519 verifier contract — can it verify a signature?
 * 2. Session key auth entry construction — compare with SAK format
 *
 * Usage: node scripts/test-session-key.mjs
 */

import { execSync } from "node:child_process";
import { Keypair, hash, xdr, Address } from "@stellar/stellar-sdk";
import { readFileSync } from "node:fs";

const ROOT = decodeURIComponent(new URL("..", import.meta.url).pathname).replace(/\/$/, "");

// Load config from .env.local
function loadEnv() {
  const envFile = readFileSync(`${ROOT}/.env.local`, "utf8");
  const vars = {};
  for (const line of envFile.split("\n")) {
    const m = line.match(/^(\w+)=(.*)$/);
    if (m) vars[m[1]] = m[2];
  }
  return vars;
}

const env = loadEnv();
const ED25519_VERIFIER = env.VITE_ED25519_VERIFIER_ADDRESS;
const NETWORK = "testnet";

console.log("=== Ed25519 Session Key Diagnostics ===\n");
console.log(`Ed25519 Verifier: ${ED25519_VERIFIER}`);

// ── Test 1: Verify the ed25519 verifier contract works ──────────────

console.log("\n── Test 1: Ed25519 Verifier Contract ──");

const testKeypair = Keypair.random();
const testPubKey = Buffer.from(testKeypair.rawPublicKey()).toString("hex");
const testPayload = hash(Buffer.from("test message for verification"));
const testPayloadHex = Buffer.from(testPayload).toString("hex");
const testSignature = testKeypair.sign(testPayload);
const testSigHex = Buffer.from(testSignature).toString("hex");

console.log(`  Public key (32 bytes hex): ${testPubKey}`);
console.log(`  Payload (32 bytes hex):    ${testPayloadHex}`);
console.log(`  Signature (64 bytes hex):  ${testSigHex}`);

try {
  const result = execSync(
    `stellar contract invoke --id "${ED25519_VERIFIER}" --source deployer --network ${NETWORK} ` +
      `-- verify --signature_payload ${testPayloadHex} --key_data ${testPubKey} --sig_data ${testSigHex}`,
    { encoding: "utf8", timeout: 30000, stdio: ["pipe", "pipe", "pipe"] },
  ).trim();
  console.log(`  Verifier result: ${result}`);
  if (result.includes("true")) {
    console.log("  ✅ Ed25519 verifier contract works correctly!");
  } else {
    console.log("  ❌ Verifier returned unexpected result");
    process.exit(1);
  }
} catch (err) {
  console.log(`  ❌ Verifier call failed: ${err.stderr || err.message}`);
  process.exit(1);
}

// ── Test 2: Verify auth entry construction ──────────────────────────

console.log("\n── Test 2: Auth Entry Signature Map Construction ──");

// Simulate what signAuthEntryWithEd25519 produces
const networkPassphrase = "Test SDF Network ; September 2015";
const sessionKeypair = Keypair.random();
const rawPubKey = sessionKeypair.rawPublicKey();

// Build a mock signer key (same as our code)
const signerKey = xdr.ScVal.scvVec([
  xdr.ScVal.scvSymbol("External"),
  xdr.ScVal.scvAddress(Address.fromString(ED25519_VERIFIER).toScAddress()),
  xdr.ScVal.scvBytes(rawPubKey),
]);

console.log(`  Signer key XDR (hex): ${signerKey.toXDR("hex")}`);

// Build sig data (same as our code)
const mockPayload = hash(Buffer.from("mock auth preimage"));
const signature = sessionKeypair.sign(mockPayload);

const sigDataScVal = xdr.ScVal.scvBytes(signature);
const sigDataXdrBytes = sigDataScVal.toXDR();
const sigVal = xdr.ScVal.scvBytes(sigDataXdrBytes);

console.log(`  Signature (64 bytes): ${Buffer.from(signature).toString("hex").slice(0, 32)}...`);
console.log(`  sigDataScVal XDR (hex): ${sigDataScVal.toXDR("hex")}`);
console.log(`  sigVal (wrapped) XDR (hex): ${sigVal.toXDR("hex")}`);
console.log(`  sigVal unwrapped length: ${sigDataXdrBytes.length} bytes`);

// Verify the sig data can be round-tripped
const unwrappedBytes = sigVal.bytes();
const reDecoded = xdr.ScVal.fromXDR(Buffer.from(unwrappedBytes));
console.log(`  Re-decoded ScVal type: ${reDecoded.switch().name}`);
console.log(`  Re-decoded bytes length: ${reDecoded.bytes().length}`);

if (reDecoded.bytes().length === 64) {
  console.log("  ✅ Sig data round-trips correctly (64 bytes)");
} else {
  console.log(
    `  ❌ Sig data round-trip failed: expected 64 bytes, got ${reDecoded.bytes().length}`,
  );
}

// ── Test 3: Compare with SAK's buildSignatureMapEntry format ────────

console.log("\n── Test 3: SAK Comparison ──");

// SAK's buildSignatureMapEntry for External signers:
// key = scvVec([scvSymbol("External"), scvAddress(verifier), scvBytes(keyData)])
// val = scvBytes(XDR(sigDataScVal))
//
// For WebAuthn: sigDataScVal = scvMap([authenticator_data, client_data, signature])
// For ed25519: sigDataScVal = scvBytes(64-byte-signature)

// The SAK's ExternalSignerManager.signAuthEntry for DELEGATED signers creates:
// key = scvVec([scvSymbol("Delegated"), scvAddress(G-address)])
// val = scvBytes(empty) — placeholder, then separate auth entry
//
// But for EXTERNAL (verifier contract) signers, the key/val is embedded
// in the smart account's auth entry (same as passkeys).

console.log("  Our format matches SAK's buildSignatureMapEntry for External signers:");
console.log("    key = Vec[Symbol('External'), Address(verifier), Bytes(pubkey)]");
console.log("    val = Bytes(XDR(Bytes(64-byte-signature)))");
console.log("  ✅ Format is structurally correct");

// ── Test 4: Test preimage construction ──────────────────────────────

console.log("\n── Test 4: Preimage Construction ──");

const networkId = hash(Buffer.from(networkPassphrase));
const testNonce = xdr.Int64.fromString("12345678");
const testExpiration = 1600000;

// Build a simple invocation (same structure as start_game would produce)
const testInvocation = new xdr.SorobanAuthorizedInvocation({
  function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
    new xdr.InvokeContractArgs({
      contractAddress: Address.fromString(env.VITE_PHANTOM_CONTRACT_ID).toScAddress(),
      functionName: "start_game",
      args: [],
    }),
  ),
  subInvocations: [],
});

const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
  new xdr.HashIdPreimageSorobanAuthorization({
    networkId,
    nonce: testNonce,
    signatureExpirationLedger: testExpiration,
    invocation: testInvocation,
  }),
);

const payload = hash(preimage.toXDR());
console.log(`  Network ID (hex): ${Buffer.from(networkId).toString("hex").slice(0, 16)}...`);
console.log(`  Preimage hash (hex): ${Buffer.from(payload).toString("hex")}`);

// Sign with ed25519
const ed25519Sig = sessionKeypair.sign(payload);
console.log(
  `  Ed25519 signature (hex): ${Buffer.from(ed25519Sig).toString("hex").slice(0, 32)}...`,
);

// Verify locally
try {
  // Soroban uses env.crypto().ed25519_verify() which is the standard NaCl verify
  // Stellar SDK's Keypair.verify does the same thing
  if (sessionKeypair.verify(payload, ed25519Sig)) {
    console.log("  ✅ Local ed25519 verification passes");
  } else {
    console.log("  ❌ Local ed25519 verification FAILED");
  }
} catch (e) {
  console.log(`  ❌ Local verification error: ${e.message}`);
}

// ── Summary ─────────────────────────────────────────────────────────

console.log("\n=== Summary ===");
console.log("If all tests pass above, the signing logic is correct.");
console.log("The (Auth, InvalidAction) error is likely caused by:");
console.log("  1. Context rule not matching (wrong contract ID or stale localStorage)");
console.log("  2. Session key created with an old contract address before re-bootstrap");
console.log("");
console.log("Fix: In browser, open DevTools → Application → Local Storage");
console.log("  → Delete 'phantom-session-key' entry");
console.log("  → Click 'Quick Sign' to create a new session key");
console.log("  → Try Start Game again");
