/**
 * Session Key Module
 *
 * Ephemeral ed25519 keypairs stored in localStorage that sign game
 * transactions silently (no passkey popup). One initial passkey
 * approval creates an on-chain context rule; subsequent game
 * transactions sign with the ed25519 key.
 */

import {
  Keypair,
  Address,
  hash,
  xdr,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import {
  createEd25519Signer,
  createCallContractContext,
} from "smart-account-kit";
import { getKit } from "./smart-account";
import type { SignedWalletTx } from "./smart-account";

// ─── Types ───────────────────────────────────────────────────────────

export interface SessionKeyData {
  secretKey: string; // S... Stellar secret
  publicKey: string; // G... Stellar public key
  rawPublicKey: string; // hex 32-byte ed25519 public key
  contextRuleId: number; // on-chain rule ID
  expiryLedger: number; // validUntil ledger
  createdAt: number; // Date.now() when created
}

// ─── Constants ───────────────────────────────────────────────────────

const STORAGE_KEY = "phantom-session-key";
const DEFAULT_EXPIRY_LEDGERS = 120_960; // ~7 days at 5s/ledger

// ─── localStorage helpers ────────────────────────────────────────────

export function loadSessionKey(): SessionKeyData | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as SessionKeyData;
  } catch {
    return null;
  }
}

export function saveSessionKey(data: SessionKeyData): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}

export function clearSessionKey(): void {
  localStorage.removeItem(STORAGE_KEY);
}

// ─── Expiry ──────────────────────────────────────────────────────────

export function isSessionKeyExpired(
  data: SessionKeyData,
  currentLedger: number,
): boolean {
  return currentLedger >= data.expiryLedger;
}

// ─── Key generation ──────────────────────────────────────────────────

export function generateSessionKeypair() {
  const kp = Keypair.random();
  return {
    keypair: kp,
    secretKey: kp.secret(),
    publicKey: kp.publicKey(),
    rawPublicKey: Array.from(new Uint8Array(kp.rawPublicKey()))
      .map((b: number) => b.toString(16).padStart(2, "0"))
      .join(""),
  };
}

// ─── Context rule creation (one passkey popup) ───────────────────────

export async function createSessionKeyRule(
  ed25519VerifierAddress: string,
  phantomContractId: string,
  rawPublicKey: Uint8Array,
  currentLedger: number,
): Promise<{ contextRuleId: number; expiryLedger: number }> {
  const kit = getKit();
  if (!kit) throw new Error("Wallet kit not initialized");

  const expiryLedger = currentLedger + getExpiryLedgers();
  const signer = createEd25519Signer(ed25519VerifierAddress, rawPublicKey);
  const contextType = createCallContractContext(phantomContractId);

  const tx = await kit.rules.add(
    contextType,
    "Session Key",
    [signer],
    new Map(),
    expiryLedger,
  );

  // signAndSend triggers the passkey popup
  const result = await kit.signAndSubmit(tx);
  if (!result.hash) {
    throw new Error("Failed to create session key rule");
  }

  // Extract rule ID from the transaction result
  const contextRuleId = extractContextRuleId(result as unknown as Record<string, unknown>);

  return { contextRuleId, expiryLedger };
}

// ─── Context rule refresh (one passkey popup) ────────────────────────

export async function refreshSessionKeyRule(
  contextRuleId: number,
  currentLedger: number,
): Promise<{ expiryLedger: number }> {
  const kit = getKit();
  if (!kit) throw new Error("Wallet kit not initialized");

  const expiryLedger = currentLedger + getExpiryLedgers();

  try {
    const tx = await kit.rules.updateExpiration(contextRuleId, expiryLedger);
    await kit.signAndSubmit(tx);
    return { expiryLedger };
  } catch (e) {
    // If the rule was removed on-chain, we need to create a new one
    const msg = e instanceof Error ? e.message : String(e);
    if (msg.includes("not found") || msg.includes("does not exist")) {
      throw new Error("RULE_REMOVED");
    }
    throw e;
  }
}

// ─── Context rule removal (one passkey popup) ────────────────────────

export async function removeSessionKeyRule(
  contextRuleId: number,
): Promise<void> {
  const kit = getKit();
  if (!kit) throw new Error("Wallet kit not initialized");

  try {
    const tx = await kit.rules.remove(contextRuleId);
    await kit.signAndSubmit(tx);
  } catch {
    // Rule may already be removed — that's fine
  }
}

// ─── Auth entry signing with ed25519 ─────────────────────────────────
//
// Mirrors webauthn-ops.js signAuthEntry():
// 1. Clone entry, set signatureExpirationLedger
// 2. Build HashIdPreimage.envelopeTypeSorobanAuthorization
// 3. payload = hash(preimage.toXDR())
// 4. signature = keypair.sign(payload)
// 5. Build signer key + sig data
// 6. Set on credentials.signature()

function signAuthEntryWithEd25519(
  entry: xdr.SorobanAuthorizationEntry,
  networkPassphrase: string,
  keypair: Keypair,
  ed25519VerifierAddr: string,
  rawPubKey: Uint8Array,
  expirationLedger: number,
): xdr.SorobanAuthorizationEntry {
  // Clone entry
  const normalizedEntry = xdr.SorobanAuthorizationEntry.fromXDR(
    entry.toXDR(),
  );

  const credentials = normalizedEntry.credentials().address();

  // Set expiration
  credentials.signatureExpirationLedger(expirationLedger);

  // Build preimage (same as webauthn-ops.js)
  const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new xdr.HashIdPreimageSorobanAuthorization({
      networkId: hash(new TextEncoder().encode(networkPassphrase)),
      nonce: credentials.nonce(),
      signatureExpirationLedger: credentials.signatureExpirationLedger(),
      invocation: normalizedEntry.rootInvocation(),
    }),
  );

  const payload = hash(preimage.toXDR());

  // Sign with ed25519 keypair (64-byte signature)
  const signature = keypair.sign(payload);

  // Build signer key: Vec["External", Address, Bytes(pubkey)]
  const signerKey = xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol("External"),
    xdr.ScVal.scvAddress(
      Address.fromString(ed25519VerifierAddr).toScAddress(),
    ),
    xdr.ScVal.scvBytes(rawPubKey),
  ]);

  // Build sig data: BytesN<64> encoded as ScVal then wrapped in scvBytes
  // The smart account extracts the bytes from the val and passes them
  // to the verifier's verify() as sig_data: BytesN<64>
  const sigDataScVal = xdr.ScVal.scvBytes(signature);
  const sigDataXdrBytes = sigDataScVal.toXDR();
  const sigVal = xdr.ScVal.scvBytes(sigDataXdrBytes);

  const scMapEntry = new xdr.ScMapEntry({
    key: signerKey,
    val: sigVal,
  });

  // Set on credentials.signature() — same pattern as webauthn-ops.js
  const currentSig = credentials.signature();
  if (currentSig.switch().name === "scvVoid") {
    credentials.signature(
      xdr.ScVal.scvVec([xdr.ScVal.scvMap([scMapEntry])]),
    );
  } else {
    currentSig.vec()?.[0].map()?.push(scMapEntry);
  }

  // Sort signature map if multiple signers
  const sigMap = credentials.signature().vec()?.[0].map();
  if (sigMap && sigMap.length > 1) {
    sigMap.sort((a, b) => {
      const aKeyXdr = a.key().toXDR("hex");
      const bKeyXdr = b.key().toXDR("hex");
      return aKeyXdr.localeCompare(bKeyXdr);
    });
  }

  return normalizedEntry;
}

// ─── Full signTx replacement ─────────────────────────────────────────

const SIGNATURE_EXPIRATION_LEDGERS = 720; // ~1 hour, matches SAK default

export async function signTxWithSessionKey(
  txXdr: string,
  networkPassphrase: string,
  sessionData: SessionKeyData,
  ed25519VerifierAddr: string,
  rpcUrl: string,
): Promise<SignedWalletTx> {
  const keypair = Keypair.fromSecret(sessionData.secretKey);
  const rawPubKey = keypair.rawPublicKey();

  // Fetch current ledger for signature expiration (must be short-lived, not rule expiry)
  const currentLedger = await fetchCurrentLedger(rpcUrl);
  const sigExpiration = currentLedger + SIGNATURE_EXPIRATION_LEDGERS;

  const parsed = TransactionBuilder.fromXDR(txXdr, networkPassphrase);
  if (!("operations" in parsed)) {
    throw new Error("Expected a transaction envelope with operations");
  }

  if (parsed.operations.length !== 1) {
    throw new Error("Expected exactly one operation");
  }

  const operation = parsed.operations[0];
  if (operation.type !== "invokeHostFunction") {
    throw new Error("Expected an invokeHostFunction operation");
  }

  const signedAuth: string[] = [];
  for (const entry of operation.auth ?? []) {
    const clone = xdr.SorobanAuthorizationEntry.fromXDR(entry.toXDR());
    const signedEntry = signAuthEntryWithEd25519(
      clone,
      networkPassphrase,
      keypair,
      ed25519VerifierAddr,
      rawPubKey,
      sigExpiration,
    );
    signedAuth.push(signedEntry.toXDR("base64"));
  }

  return {
    func: operation.func.toXDR("base64"),
    auth: signedAuth,
  };
}

// ─── Helpers ─────────────────────────────────────────────────────────

function getExpiryLedgers(): number {
  // Allow override for testing
  const override =
    typeof window !== "undefined"
      ? (window as unknown as Record<string, unknown>).__SESSION_KEY_EXPIRY_LEDGERS__
      : undefined;
  if (typeof override === "number" && override > 0) return override;
  return DEFAULT_EXPIRY_LEDGERS;
}

function extractContextRuleId(
  result: Record<string, unknown>,
): number {
  // The context rule ID is returned as the result value of add_context_rule.
  // It's nested in the transaction result. We try to extract it.
  // If we can't extract it, we search for the rule on-chain.
  try {
    const rv = result.returnValue;
    if (rv && typeof rv === "object" && "id" in (rv as Record<string, unknown>)) {
      return (rv as { id: number }).id;
    }

    // Try parsing as XDR ScVal if it's a string
    if (typeof rv === "string") {
      const scVal = xdr.ScVal.fromXDR(rv, "base64");
      const map = scVal.map();
      if (map) {
        for (const entry of map) {
          if (
            entry.key().switch().name === "scvSymbol" &&
            entry.key().sym().toString() === "id"
          ) {
            return entry.val().u32();
          }
        }
      }
    }
  } catch {
    // Fall through
  }

  // Fallback: search for the rule on-chain
  // This is async but we need a sync return. Use a sentinel
  // and let the caller update it after verifying.
  console.warn(
    "Could not extract context rule ID from result, using 0 as placeholder",
  );
  return 0;
}

// ─── Fetch current ledger ────────────────────────────────────────────

export async function fetchCurrentLedger(rpcUrl: string): Promise<number> {
  const response = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "getLatestLedger",
    }),
  });

  const data = (await response.json()) as {
    result?: { sequence?: number };
  };
  if (!data.result?.sequence) {
    throw new Error("Failed to fetch current ledger");
  }
  return data.result.sequence;
}
