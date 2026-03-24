#!/usr/bin/env node
/**
 * End-to-end test: sign a commit_guess transaction with an ed25519 session key
 * and submit it through the relay. Uses the current fresh testnet/dev env.
 *
 * Usage:
 *   node scripts/test-session-sign.mjs <session-key-secret> <game-id> [guess]
 *
 * Example:
 *   node scripts/test-session-sign.mjs SXXX... 3 1234
 */

import { existsSync, readFileSync } from "node:fs";
import {
  Address,
  Account,
  Contract,
  Keypair,
  hash,
  nativeToScVal,
  scValToNative,
  TransactionBuilder,
  Operation,
  rpc as stellarRpc,
  xdr,
} from "@stellar/stellar-sdk";
import { BarretenbergSync, Fr } from "@aztec/bb.js";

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

function parseGuessDigits(value) {
  const trimmed = value.trim();
  if (!/^\d{4}$/.test(trimmed)) {
    throw new Error(`Guess must be exactly 4 digits, got "${value}"`);
  }
  return trimmed.split("").map((digit) => Number.parseInt(digit, 10));
}

async function computeGuessHash(guessDigits) {
  await BarretenbergSync.initSingleton();
  const bb = BarretenbergSync.getSingleton();
  const fieldInputs = guessDigits.map((digit) => new Fr(BigInt(digit)));
  const hashResult = bb.poseidon2Hash(fieldInputs);
  return new Uint8Array(hashResult.toBuffer());
}

async function readPendingRound(rpc, contractId, gameId, networkPassphrase) {
  const readAccount = new Account("GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", "0");
  const contract = new Contract(contractId);
  const tx = new TransactionBuilder(readAccount, {
    fee: "100",
    networkPassphrase,
  })
    .addOperation(contract.call("get_pending_round", nativeToScVal(gameId, { type: "u64" })))
    .setTimeout(30)
    .build();

  const sim = await rpc.simulateTransaction(tx);
  if (!stellarRpc.Api.isSimulationSuccess(sim) || !sim.result) {
    throw new Error("Pending round is not available");
  }

  const native = scValToNative(sim.result.retval);
  const guessHash =
    native.guess_hash instanceof Uint8Array
      ? native.guess_hash
      : native.guess_hash instanceof ArrayBuffer
        ? new Uint8Array(native.guess_hash)
        : new Uint8Array();

  return {
    guessHash,
    roundIndex: Number(native.round_index),
    commitLedger: Number(native.commit_ledger),
  };
}

async function waitForTransactionSuccess(rpc, txHash) {
  const maxAttempts = 20;
  for (let i = 0; i < maxAttempts; i++) {
    const result = await rpc.getTransaction(txHash);
    if (result.status === "SUCCESS") return result;
    if (result.status === "FAILED") {
      throw new Error(`Transaction failed on-chain: ${txHash}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }

  throw new Error(`Transaction not confirmed after ${maxAttempts * 2}s: ${txHash}`);
}

function buildCommitGuessHostFunc(contractId, gameId, guessHash) {
  return xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({
      contractAddress: Address.fromString(contractId).toScAddress(),
      functionName: "commit_guess",
      args: [nativeToScVal(gameId, { type: "u64" }), xdr.ScVal.scvBytes(guessHash)],
    }),
  );
}

function signAuthEntries(
  authEntries,
  sessionKeypair,
  verifierAddress,
  signatureExpirationLedger,
  networkPassphrase,
) {
  const rawPubKey = sessionKeypair.rawPublicKey();
  const signedAuthEntries = [];

  for (const entry of authEntries) {
    const normalizedEntry = xdr.SorobanAuthorizationEntry.fromXDR(entry.toXDR());
    const credentials = normalizedEntry.credentials().address();
    credentials.signatureExpirationLedger(signatureExpirationLedger);

    const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
      new xdr.HashIdPreimageSorobanAuthorization({
        networkId: hash(Buffer.from(networkPassphrase)),
        nonce: credentials.nonce(),
        signatureExpirationLedger: credentials.signatureExpirationLedger(),
        invocation: normalizedEntry.rootInvocation(),
      }),
    );

    const payload = hash(preimage.toXDR());
    const signature = sessionKeypair.sign(payload);

    const signerKey = xdr.ScVal.scvVec([
      xdr.ScVal.scvSymbol("External"),
      xdr.ScVal.scvAddress(Address.fromString(verifierAddress).toScAddress()),
      xdr.ScVal.scvBytes(rawPubKey),
    ]);

    const sigDataScVal = xdr.ScVal.scvBytes(signature);
    const sigVal = xdr.ScVal.scvBytes(sigDataScVal.toXDR());
    const scMapEntry = new xdr.ScMapEntry({ key: signerKey, val: sigVal });

    credentials.signature(xdr.ScVal.scvVec([xdr.ScVal.scvMap([scMapEntry])]));
    signedAuthEntries.push(normalizedEntry);
  }

  return signedAuthEntries;
}

const env = loadEnv(
  `${ROOT}/.env.testnet`,
  `${ROOT}/.env.local`,
  `${ROOT}/.dev.vars.testnet`,
  `${ROOT}/.dev.vars`,
);

const SECRET = process.argv[2];
const GAME_ID_ARG = process.argv[3];
const GUESS_ARG = process.argv[4] ?? "1234";

if (!SECRET || !GAME_ID_ARG) {
  console.error("Usage: node scripts/test-session-sign.mjs <session-key-secret> <game-id> [guess]");
  console.error("\nExample: node scripts/test-session-sign.mjs SXXX... 3 1234");
  process.exit(1);
}

const GAME_ID = BigInt(GAME_ID_ARG);
const GUESS_DIGITS = parseGuessDigits(GUESS_ARG);
const RPC_URL = env.VITE_STELLAR_RPC_URL;
const NETWORK = env.VITE_STELLAR_NETWORK_PASSPHRASE;
const GAME_CONTRACT = env.VITE_PHANTOM_CONTRACT_ID;
const ED25519_VERIFIER = env.VITE_ED25519_VERIFIER_ADDRESS;
const CHANNELS_API_KEY = env.CHANNELS_API_KEY;
const CHANNELS_BASE_URL = env.CHANNELS_BASE_URL ?? "https://channels.openzeppelin.com/testnet";

if (!RPC_URL || !NETWORK || !GAME_CONTRACT || !ED25519_VERIFIER) {
  throw new Error(
    "Missing VITE_STELLAR_RPC_URL, VITE_STELLAR_NETWORK_PASSPHRASE, VITE_PHANTOM_CONTRACT_ID, or VITE_ED25519_VERIFIER_ADDRESS",
  );
}

if (!CHANNELS_API_KEY) {
  throw new Error("Missing CHANNELS_API_KEY in .dev.vars or .dev.vars.testnet");
}

console.log("=== Session Key Commit Guess E2E Test ===\n");
console.log(`RPC:          ${RPC_URL}`);
console.log(`Network:      ${NETWORK}`);
console.log(`Game:         ${GAME_CONTRACT}`);
console.log(`Game ID:      ${GAME_ID}`);
console.log(`Guess:        ${GUESS_ARG}`);
console.log(`Ed25519 V:    ${ED25519_VERIFIER}`);

const sessionKeypair = Keypair.fromSecret(SECRET);
const guessHash = await computeGuessHash(GUESS_DIGITS);

console.log(`Session pub:  ${Buffer.from(sessionKeypair.rawPublicKey()).toString("hex")}`);
console.log(`Guess hash:   ${Buffer.from(guessHash).toString("hex")}`);

// ── Step 1: Build a commit_guess transaction via simulation ─────────

console.log("\n── Step 1: Simulate commit_guess ──");

const rpc = new stellarRpc.Server(RPC_URL, { allowHttp: RPC_URL.startsWith("http://") });

// Use the SAK deployer keypair as fee source, matching the relay setup.
const deployerSeed = hash(new TextEncoder().encode("openzeppelin-smart-account-kit"));
const feeSourceKp = Keypair.fromRawEd25519Seed(deployerSeed);
const sourceAccount = await rpc.getAccount(feeSourceKp.publicKey());
const hostFunc = buildCommitGuessHostFunc(GAME_CONTRACT, GAME_ID, guessHash);

const simTx = new TransactionBuilder(sourceAccount, {
  fee: "100",
  networkPassphrase: NETWORK,
})
  .addOperation(Operation.invokeHostFunction({ func: hostFunc, auth: [] }))
  .setTimeout(300)
  .build();

const simResult = await rpc.simulateTransaction(simTx);
if (!stellarRpc.Api.isSimulationSuccess(simResult) || !simResult.result) {
  console.error(`Simulation failed: ${JSON.stringify(simResult)}`);
  process.exit(1);
}

const authEntries = simResult.result.auth || [];
console.log(`  Auth entries from simulation: ${authEntries.length}`);

if (authEntries.length === 0) {
  console.error("  No auth entries. The smart-account flow did not request signer approval.");
  process.exit(1);
}

// ── Step 2: Sign auth entries with ed25519 session key ──────────────

console.log("\n── Step 2: Sign with ed25519 session key ──");

const { sequence: currentLedger } = await rpc.getLatestLedger();
const sigExpiration = currentLedger + 720;
console.log(`  Current ledger: ${currentLedger}`);
console.log(`  Sig expiration: ${sigExpiration}`);

const signedAuthEntries = signAuthEntries(
  authEntries,
  sessionKeypair,
  ED25519_VERIFIER,
  sigExpiration,
  NETWORK,
);

for (let i = 0; i < signedAuthEntries.length; i++) {
  const signedEntry = signedAuthEntries[i];
  console.log(`  Entry ${i}: local signature map OK`);
  if (!signedEntry) {
    console.error(`  Entry ${i}: missing signed auth entry`);
    process.exit(1);
  }
}

// ── Step 3: Re-simulate with signed auth ────────────────────────────

console.log("\n── Step 3: Re-simulate with signed auth ──");

const freshSource = await rpc.getAccount(feeSourceKp.publicKey());
const resimTx = new TransactionBuilder(freshSource, {
  fee: "100",
  networkPassphrase: NETWORK,
})
  .addOperation(
    Operation.invokeHostFunction({
      func: hostFunc,
      auth: signedAuthEntries,
    }),
  )
  .setTimeout(300)
  .build();

const resimResult = await rpc.simulateTransaction(resimTx);
if (!stellarRpc.Api.isSimulationSuccess(resimResult)) {
  console.error(`\n❌ Re-simulation FAILED: ${JSON.stringify(resimResult)}`);
  process.exit(1);
}

console.log("  ✅ Re-simulation SUCCEEDED!");

// ── Step 4: Assemble and submit ─────────────────────────────────────

console.log("\n── Step 4: Submit via Channels ──");

const assembled = stellarRpc.assembleTransaction(resimTx, resimResult).build();
assembled.sign(feeSourceKp);

const invokeOp = assembled.operations[0];
const funcB64 = invokeOp.func.toXDR("base64");
const authB64 = (invokeOp.auth || []).map((a) => a.toXDR("base64"));

console.log(`  func length: ${funcB64.length}`);
console.log(`  auth entries: ${authB64.length}`);

const channelsRes = await fetch(CHANNELS_BASE_URL, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Authorization: `Bearer ${CHANNELS_API_KEY}`,
  },
  body: JSON.stringify({
    params: {
      func: funcB64,
      auth: authB64,
    },
  }),
});

const channelsResult = await channelsRes.json();
console.log(`  Channels response:`, JSON.stringify(channelsResult, null, 2));

const txHash = channelsResult.data?.hash || channelsResult.hash || channelsResult.transactionId;
if (!txHash) {
  console.error("\n❌ Submission failed");
  process.exit(1);
}

console.log(`  Submitted tx hash: ${txHash}`);

// ── Step 5: Wait for confirmation and verify the pending round ─────

console.log("\n── Step 5: Verify on-chain pending round ──");

const confirmed = await waitForTransactionSuccess(rpc, txHash);
const confirmedRoundIndex = Number(scValToNative(confirmed.returnValue));
console.log(`  Confirmed round index: ${confirmedRoundIndex}`);

const pendingRound = await readPendingRound(rpc, GAME_CONTRACT, GAME_ID, NETWORK);
const pendingGuessHashHex = Buffer.from(pendingRound.guessHash).toString("hex");
console.log(`  Pending round index: ${pendingRound.roundIndex}`);
console.log(`  Pending commit ledger: ${pendingRound.commitLedger}`);
console.log(`  Pending guess hash: ${pendingGuessHashHex}`);

if (pendingRound.roundIndex !== confirmedRoundIndex) {
  throw new Error(
    `Pending round index mismatch: tx=${confirmedRoundIndex} on-chain=${pendingRound.roundIndex}`,
  );
}

if (pendingGuessHashHex !== Buffer.from(guessHash).toString("hex")) {
  throw new Error("Stored guess hash does not match the submitted guess hash");
}

// ── Step 6: Prove a second commit is blocked while pending ──────────

console.log("\n── Step 6: Verify second commit is blocked ──");

const blockedGuess = GUESS_DIGITS.map((digit, index) => (index === 3 ? (digit + 1) % 10 : digit));
const blockedHash = await computeGuessHash(blockedGuess);
const blockedHostFunc = buildCommitGuessHostFunc(GAME_CONTRACT, GAME_ID, blockedHash);
const blockedTx = new TransactionBuilder(freshSource, {
  fee: "100",
  networkPassphrase: NETWORK,
})
  .addOperation(Operation.invokeHostFunction({ func: blockedHostFunc, auth: [] }))
  .setTimeout(300)
  .build();

const blockedSim = await rpc.simulateTransaction(blockedTx);
if (stellarRpc.Api.isSimulationSuccess(blockedSim)) {
  throw new Error(
    "Second commit_guess unexpectedly simulated successfully while the round is pending",
  );
}

console.log("  ✅ Second commit_guess was blocked while the round was pending");

console.log(
  "\n✅ SUCCESS! commit_guess is signed, submitted, stored, and protected against reuse.",
);
