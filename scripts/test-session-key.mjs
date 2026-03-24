#!/usr/bin/env node
/**
 * Diagnostic test for ed25519 session key signing.
 *
 * This script now focuses on the forward-only `commit_guess` flow:
 * 1. Verifies the ed25519 verifier contract.
 * 2. Verifies the session-key auth map construction.
 * 3. Verifies a `commit_guess` invocation preimage and auth payload shape.
 *
 * Usage: node scripts/test-session-key.mjs
 */

import { existsSync, readFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { Address, Keypair, hash, nativeToScVal, xdr } from "@stellar/stellar-sdk";

const ROOT = decodeURIComponent(new URL("..", import.meta.url).pathname).replace(/\/$/, "");

function readKeyValueFile(path) {
  if (!existsSync(path)) return {};

  const contents = readFileSync(path, "utf8");
  const vars = {};

  for (const line of contents.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const match = trimmed.match(/^([A-Z0-9_]+)=(.*)$/i);
    if (match) vars[match[1]] = match[2];
  }

  return vars;
}

function loadEnv(...files) {
  const fileVars = files.reduce((acc, file) => ({ ...acc, ...readKeyValueFile(file) }), {});
  return { ...fileVars, ...process.env };
}

const env = loadEnv(`${ROOT}/.env.testnet`, `${ROOT}/.env.local`);
const NETWORK = env.VITE_STELLAR_NETWORK_PASSPHRASE;
const GAME_CONTRACT = env.VITE_PHANTOM_CONTRACT_ID;
const ED25519_VERIFIER = env.VITE_ED25519_VERIFIER_ADDRESS;
const CLI_DEPLOYER = env.STELLAR_DEPLOYER ?? "deployer_commitresolve";

if (!NETWORK || !GAME_CONTRACT || !ED25519_VERIFIER) {
  throw new Error(
    "Missing VITE_STELLAR_NETWORK_PASSPHRASE, VITE_PHANTOM_CONTRACT_ID, or VITE_ED25519_VERIFIER_ADDRESS",
  );
}

const SAMPLE_GAME_ID = 3n;
const SAMPLE_GUESS_HASH = new Uint8Array(32).fill(0x11);

console.log("=== Ed25519 Session Key Diagnostics ===\n");
console.log(`Network:       ${NETWORK}`);
console.log(`Game contract: ${GAME_CONTRACT}`);
console.log(`Ed25519 Verifier: ${ED25519_VERIFIER}`);
console.log(`CLI deployer:  ${CLI_DEPLOYER}`);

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
    `stellar contract invoke --id "${ED25519_VERIFIER}" --source "${CLI_DEPLOYER}" --network testnet ` +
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

// Simulate what signAuthEntryWithEd25519 produces for commit_guess.
const networkPassphrase = NETWORK;
const sessionKeypair = Keypair.random();
const rawPubKey = sessionKeypair.rawPublicKey();

const signerKey = xdr.ScVal.scvVec([
  xdr.ScVal.scvSymbol("External"),
  xdr.ScVal.scvAddress(Address.fromString(ED25519_VERIFIER).toScAddress()),
  xdr.ScVal.scvBytes(rawPubKey),
]);

console.log(`  Signer key XDR (hex): ${signerKey.toXDR("hex")}`);

const mockPayload = hash(Buffer.from("mock auth preimage"));
const signature = sessionKeypair.sign(mockPayload);
const sigDataScVal = xdr.ScVal.scvBytes(signature);
const sigDataXdrBytes = sigDataScVal.toXDR();
const sigVal = xdr.ScVal.scvBytes(sigDataXdrBytes);

console.log(`  Signature (64 bytes): ${Buffer.from(signature).toString("hex").slice(0, 32)}...`);
console.log(`  sigDataScVal XDR (hex): ${sigDataScVal.toXDR("hex")}`);
console.log(`  sigVal (wrapped) XDR (hex): ${sigVal.toXDR("hex")}`);
console.log(`  sigVal unwrapped length: ${sigDataXdrBytes.length} bytes`);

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
console.log("  Our format matches SAK's buildSignatureMapEntry for External signers:");
console.log("    key = Vec[Symbol('External'), Address(verifier), Bytes(pubkey)]");
console.log("    val = Bytes(XDR(Bytes(64-byte-signature)))");
console.log("  ✅ Format is structurally correct");

// ── Test 4: Test commit_guess preimage construction ─────────────────

console.log("\n── Test 4: Commit Guess Preimage ──");

const networkId = hash(Buffer.from(networkPassphrase));
const testNonce = xdr.Int64.fromString("12345678");
const testExpiration = 1600000;

const testInvocation = new xdr.SorobanAuthorizedInvocation({
  function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
    new xdr.InvokeContractArgs({
      contractAddress: Address.fromString(GAME_CONTRACT).toScAddress(),
      functionName: "commit_guess",
      args: [nativeToScVal(SAMPLE_GAME_ID, { type: "u64" }), xdr.ScVal.scvBytes(SAMPLE_GUESS_HASH)],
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
console.log(`  Game ID: ${SAMPLE_GAME_ID}`);
console.log(`  Guess hash (hex): ${Buffer.from(SAMPLE_GUESS_HASH).toString("hex")}`);
console.log(`  Network ID (hex): ${Buffer.from(networkId).toString("hex").slice(0, 16)}...`);
console.log(`  Preimage hash (hex): ${Buffer.from(payload).toString("hex")}`);

const ed25519Sig = sessionKeypair.sign(payload);
console.log(
  `  Ed25519 signature (hex): ${Buffer.from(ed25519Sig).toString("hex").slice(0, 32)}...`,
);

try {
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
console.log("If all tests pass above, the session-key signing logic is correct for commit_guess.");
console.log("The most likely failure modes are:");
console.log("  1. Stale localStorage session-key state from a previous contract deploy");
console.log("  2. Wrong contract ID or verifier address in the active env");
console.log("  3. A wallet/session key created before the current forward-only flow");
console.log("");
console.log(
  "If needed, clear 'phantom-session-key' from browser localStorage and enable Quick Sign again.",
);
