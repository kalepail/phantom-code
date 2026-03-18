/**
 * Session Key Module
 *
 * Ephemeral ed25519 keypairs stored in localStorage that sign game
 * transactions silently (no passkey popup). One initial passkey
 * approval creates an on-chain context rule; subsequent enables
 * swap the signer on the existing rule (one passkey popup each time).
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
  contractId: string; // phantom contract ID this rule is scoped to
  ed25519VerifierAddress: string; // verifier contract used
  createdAt: number; // Date.now() when created
}

// ─── Constants ───────────────────────────────────────────────────────

const STORAGE_KEY = "phantom-session-key";
const DEFAULT_EXPIRY_LEDGERS = 120_960; // ~7 days at 5s/ledger
const SIGNATURE_EXPIRATION_LEDGERS = 720; // ~1 hour for per-tx signatures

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

// ─── Staleness detection ─────────────────────────────────────────────

/** Returns true if stored session key targets a different contract than current config. */
export function isSessionKeyStale(
  data: SessionKeyData,
  currentContractId: string,
  currentVerifierAddress: string,
): boolean {
  return (
    data.contractId !== currentContractId ||
    data.ed25519VerifierAddress !== currentVerifierAddress
  );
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

// ─── Build signer from stored data ───────────────────────────────────

function buildSigner(ed25519VerifierAddress: string, rawPubKeyHex: string) {
  const pubKeyBytes = new Uint8Array(
    rawPubKeyHex.match(/.{2}/g)!.map((h) => parseInt(h, 16)),
  );
  return createEd25519Signer(ed25519VerifierAddress, pubKeyBytes);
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

  const result = await kit.signAndSubmit(tx);
  if (!result.hash) {
    throw new Error("Failed to create session key rule");
  }

  const contextRuleId = extractContextRuleId(
    result as unknown as Record<string, unknown>,
  );

  return { contextRuleId, expiryLedger };
}

// ─── Swap signer on existing rule (one passkey popup) ────────────────

export async function swapSessionKeySigner(
  contextRuleId: number,
  ed25519VerifierAddress: string,
  oldRawPubKeyHex: string,
  newRawPublicKey: Uint8Array,
): Promise<void> {
  const kit = getKit();
  if (!kit) throw new Error("Wallet kit not initialized");

  // Remove old signer
  const oldSigner = buildSigner(ed25519VerifierAddress, oldRawPubKeyHex);
  try {
    const removeTx = await kit.signers.remove(contextRuleId, oldSigner);
    await kit.signAndSubmit(removeTx);
  } catch {
    // Old signer may already be gone — continue
  }

  // Add new signer via wallet client directly
  // (kit.signers only exposes addPasskey/addDelegated, not generic External)
  if (!kit.wallet) throw new Error("Wallet not connected");
  const newSigner = createEd25519Signer(ed25519VerifierAddress, newRawPublicKey);
  const addTx = await kit.wallet.add_signer({
    context_rule_id: contextRuleId,
    signer: newSigner,
  });
  await kit.signAndSubmit(addTx);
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

function signAuthEntryWithEd25519(
  entry: xdr.SorobanAuthorizationEntry,
  networkPassphrase: string,
  keypair: Keypair,
  ed25519VerifierAddr: string,
  rawPubKey: Uint8Array,
  expirationLedger: number,
): xdr.SorobanAuthorizationEntry {
  const normalizedEntry = xdr.SorobanAuthorizationEntry.fromXDR(
    entry.toXDR(),
  );

  const credentials = normalizedEntry.credentials().address();
  credentials.signatureExpirationLedger(expirationLedger);

  const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new xdr.HashIdPreimageSorobanAuthorization({
      networkId: hash(new TextEncoder().encode(networkPassphrase)),
      nonce: credentials.nonce(),
      signatureExpirationLedger: credentials.signatureExpirationLedger(),
      invocation: normalizedEntry.rootInvocation(),
    }),
  );

  const payload = hash(preimage.toXDR());
  const signature = keypair.sign(payload);

  // Signer key: Vec["External", Address(verifier), Bytes(32-byte pubkey)]
  const signerKey = xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol("External"),
    xdr.ScVal.scvAddress(
      Address.fromString(ed25519VerifierAddr).toScAddress(),
    ),
    xdr.ScVal.scvBytes(rawPubKey),
  ]);

  // Sig data: XDR-encoded ScVal wrapping the 64-byte signature
  const sigDataScVal = xdr.ScVal.scvBytes(signature);
  const sigVal = xdr.ScVal.scvBytes(sigDataScVal.toXDR());

  const scMapEntry = new xdr.ScMapEntry({
    key: signerKey,
    val: sigVal,
  });

  const currentSig = credentials.signature();
  if (currentSig.switch().name === "scvVoid") {
    credentials.signature(
      xdr.ScVal.scvVec([xdr.ScVal.scvMap([scMapEntry])]),
    );
  } else {
    currentSig.vec()?.[0].map()?.push(scMapEntry);
  }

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

// ─── Full signTx ─────────────────────────────────────────────────────

export async function signTxWithSessionKey(
  txXdr: string,
  networkPassphrase: string,
  sessionData: SessionKeyData,
  ed25519VerifierAddr: string,
  rpcUrl: string,
): Promise<SignedWalletTx> {
  const keypair = Keypair.fromSecret(sessionData.secretKey);
  const rawPubKey = keypair.rawPublicKey();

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
  try {
    const rv = result.returnValue;
    if (rv && typeof rv === "object" && "id" in (rv as Record<string, unknown>)) {
      return (rv as { id: number }).id;
    }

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
