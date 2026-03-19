#!/usr/bin/env node
/**
 * End-to-end test: sign a start_game transaction with an ed25519 session key
 * and submit it through the relay. Uses the ACTUAL on-chain smart account.
 *
 * Usage: node scripts/test-session-sign.mjs <session-key-secret> <wallet-address>
 *
 * Example:
 *   node scripts/test-session-sign.mjs SXXX... CA4IDV...
 */

import { readFileSync } from "node:fs";
import {
  Keypair,
  Address,
  hash,
  xdr,
  TransactionBuilder,
  Operation,
  rpc as stellarRpc,
  Networks,
} from "@stellar/stellar-sdk";

const ROOT = decodeURIComponent(new URL("..", import.meta.url).pathname).replace(/\/$/, "");

function loadEnv() {
  const envFile = readFileSync(`${ROOT}/.env.local`, "utf8");
  const vars = {};
  for (const line of envFile.split("\n")) {
    const m = line.match(/^(\w+)=(.*)$/);
    if (m) vars[m[1]] = m[2];
  }
  return vars;
}

function loadDevVars() {
  const devFile = readFileSync(`${ROOT}/.dev.vars`, "utf8");
  const vars = {};
  for (const line of devFile.split("\n")) {
    const m = line.match(/^(\w+)=(.*)$/);
    if (m) vars[m[1]] = m[2];
  }
  return vars;
}

const env = loadEnv();
const devVars = loadDevVars();

const SECRET = process.argv[2];
const WALLET = process.argv[3];

if (!SECRET || !WALLET) {
  console.error("Usage: node scripts/test-session-sign.mjs <session-key-secret> <wallet-address>");
  console.error("\nGet the secret from browser localStorage → phantom-session-key → secretKey");
  process.exit(1);
}

const RPC_URL = env.VITE_STELLAR_RPC_URL;
const NETWORK = env.VITE_STELLAR_NETWORK_PASSPHRASE;
const GAME_CONTRACT = env.VITE_PHANTOM_CONTRACT_ID;
const ED25519_VERIFIER = env.VITE_ED25519_VERIFIER_ADDRESS;
const CHANNELS_API_KEY = devVars.CHANNELS_API_KEY;

console.log("=== Session Key E2E Signing Test ===\n");
console.log(`RPC:          ${RPC_URL}`);
console.log(`Network:      ${NETWORK}`);
console.log(`Game:         ${GAME_CONTRACT}`);
console.log(`Ed25519 V:    ${ED25519_VERIFIER}`);
console.log(`Wallet:       ${WALLET}`);

const keypair = Keypair.fromSecret(SECRET);
const rawPubKey = keypair.rawPublicKey();
console.log(`Session pub:  ${Buffer.from(rawPubKey).toString("hex")}`);

// ── Step 1: Build a start_game transaction via simulation ───────────

console.log("\n── Step 1: Simulate start_game ──");

const rpc = new stellarRpc.Server(RPC_URL);

// Use the SAK deployer keypair as fee source
const deployerSeed = hash(new TextEncoder().encode("openzeppelin-smart-account-kit"));
const deployerKp = Keypair.fromRawEd25519Seed(deployerSeed);
console.log(`Fee source:   ${deployerKp.publicKey()}`);

const sourceAccount = await rpc.getAccount(deployerKp.publicKey());

const hostFunc = xdr.HostFunction.hostFunctionTypeInvokeContract(
  new xdr.InvokeContractArgs({
    contractAddress: Address.fromString(GAME_CONTRACT).toScAddress(),
    functionName: "start_game",
    args: [
      xdr.ScVal.scvAddress(Address.fromString(WALLET).toScAddress()),
      // Tier::Standard = 1
      xdr.ScVal.scvU32(1),
      // wager: 500_000_000 (50 PHANTOM)
      xdr.ScVal.scvI128(
        new xdr.Int128Parts({
          lo: xdr.Uint64.fromString("500000000"),
          hi: xdr.Int64.fromString("0"),
        }),
      ),
    ],
  }),
);

const simTx = new TransactionBuilder(sourceAccount, {
  fee: "100",
  networkPassphrase: NETWORK,
})
  .addOperation(Operation.invokeHostFunction({ func: hostFunc, auth: [] }))
  .setTimeout(300)
  .build();

const simResult = await rpc.simulateTransaction(simTx);
if ("error" in simResult) {
  console.error(`Simulation failed: ${simResult.error}`);
  process.exit(1);
}

const authEntries = simResult.result?.auth || [];
console.log(`  Auth entries from simulation: ${authEntries.length}`);

if (authEntries.length === 0) {
  console.error("  No auth entries! Cannot proceed.");
  process.exit(1);
}

// ── Step 2: Sign auth entries with ed25519 session key ──────────────

console.log("\n── Step 2: Sign with ed25519 session key ──");

const { sequence: currentLedger } = await rpc.getLatestLedger();
const sigExpiration = currentLedger + 720;
console.log(`  Current ledger: ${currentLedger}`);
console.log(`  Sig expiration: ${sigExpiration}`);

const signedAuthEntries = [];

for (let i = 0; i < authEntries.length; i++) {
  const entry = authEntries[i];
  const normalizedEntry = xdr.SorobanAuthorizationEntry.fromXDR(entry.toXDR());
  const credentials = normalizedEntry.credentials().address();

  credentials.signatureExpirationLedger(sigExpiration);

  const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new xdr.HashIdPreimageSorobanAuthorization({
      networkId: hash(Buffer.from(NETWORK)),
      nonce: credentials.nonce(),
      signatureExpirationLedger: credentials.signatureExpirationLedger(),
      invocation: normalizedEntry.rootInvocation(),
    }),
  );

  const payload = hash(preimage.toXDR());
  const signature = keypair.sign(payload);

  console.log(
    `  Entry ${i}: payload=${Buffer.from(payload).toString("hex").slice(0, 16)}... sig=${Buffer.from(signature).toString("hex").slice(0, 16)}...`,
  );

  // Verify locally
  if (!keypair.verify(payload, signature)) {
    console.error("  LOCAL VERIFY FAILED!");
    process.exit(1);
  }
  console.log(`  Entry ${i}: local verify OK`);

  // Build signer key
  const signerKey = xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol("External"),
    xdr.ScVal.scvAddress(Address.fromString(ED25519_VERIFIER).toScAddress()),
    xdr.ScVal.scvBytes(rawPubKey),
  ]);

  // Build sig val
  const sigDataScVal = xdr.ScVal.scvBytes(signature);
  const sigVal = xdr.ScVal.scvBytes(sigDataScVal.toXDR());

  const scMapEntry = new xdr.ScMapEntry({ key: signerKey, val: sigVal });

  credentials.signature(xdr.ScVal.scvVec([xdr.ScVal.scvMap([scMapEntry])]));

  signedAuthEntries.push(normalizedEntry);
}

// ── Step 3: Re-simulate with signed auth ────────────────────────────

console.log("\n── Step 3: Re-simulate with signed auth ──");

const freshSource = await rpc.getAccount(deployerKp.publicKey());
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

if ("error" in resimResult) {
  console.error(`\n❌ Re-simulation FAILED: ${resimResult.error}`);

  // Try to get diagnostic info
  if (resimResult.events) {
    console.error("\nDiagnostic events:");
    for (const evt of resimResult.events) {
      console.error(`  ${evt}`);
    }
  }

  // Now try with passkey-style signing to compare
  console.log("\n── Trying to identify the issue ──");
  console.log("The signed auth entry XDR (first):");
  console.log(signedAuthEntries[0].toXDR("base64").slice(0, 200) + "...");

  process.exit(1);
}

console.log("  ✅ Re-simulation SUCCEEDED!");

// ── Step 4: Assemble and submit ─────────────────────────────────────

console.log("\n── Step 4: Submit via Channels ──");

const assembled = stellarRpc.assembleTransaction(resimTx, resimResult).build();
assembled.sign(deployerKp);

// Extract func and auth for relay
const ops = assembled.operations;
const invokeOp = ops[0];
const funcB64 = invokeOp.func.toXDR("base64");
const authB64 = (invokeOp.auth || []).map((a) => a.toXDR("base64"));

console.log(`  func length: ${funcB64.length}`);
console.log(`  auth entries: ${authB64.length}`);

// Submit via Channels
const channelsUrl = "https://channels.openzeppelin.com/testnet";
const channelsRes = await fetch(channelsUrl, {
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

if (channelsResult.data?.hash || channelsResult.hash) {
  const txHash = channelsResult.data?.hash || channelsResult.hash;
  console.log(`\n✅ SUCCESS! Transaction hash: ${txHash}`);
  console.log(`🔗 https://stellar.expert/explorer/testnet/tx/${txHash}`);
} else {
  console.error("\n❌ Submission failed");
  process.exit(1);
}
