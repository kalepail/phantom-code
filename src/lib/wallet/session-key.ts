/**
 * Session Key Module
 *
 * Ephemeral ed25519 keypairs stored in localStorage that sign game
 * transactions silently (no passkey popup). The signer is attached to
 * a single Default smart-account rule guarded by the Phantom session
 * policy contract.
 */

import { Keypair, hash, TransactionBuilder } from "@stellar/stellar-sdk";
import { Address, xdr } from "@stellar/stellar-base";
import { createDefaultContext, createEd25519Signer } from "smart-account-kit";
import { getKit } from "./smart-account";
import type { SignedWalletTx } from "./smart-account";
import { assertAllowedPhantomInvocation, decodePhantomTx } from "@/lib/stellar/phantom-guard";

export interface SessionKeyData {
  secretKey: string;
  publicKey: string;
  rawPublicKey: string;
  contextRuleId: number;
  expiryLedger: number;
  contractId: string;
  phantomSacId: string;
  verifierContractId: string;
  sessionPolicyContractId: string;
  ed25519VerifierAddress: string;
  createdAt: number;
}

export interface SessionPolicyParams {
  phantom_contract: string;
  token_contract: string;
  verifier_contract: string;
}

const STORAGE_KEY = "phantom-session-key";
const DEFAULT_EXPIRY_LEDGERS = 120_960;
const SIGNATURE_EXPIRATION_LEDGERS = 720;

export function loadSessionKey(): SessionKeyData | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;

    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    if (
      typeof parsed.secretKey !== "string" ||
      typeof parsed.publicKey !== "string" ||
      typeof parsed.rawPublicKey !== "string" ||
      typeof parsed.contextRuleId !== "number" ||
      !Number.isFinite(parsed.contextRuleId) ||
      parsed.contextRuleId <= 0 ||
      typeof parsed.expiryLedger !== "number" ||
      typeof parsed.contractId !== "string" ||
      typeof parsed.phantomSacId !== "string" ||
      typeof parsed.verifierContractId !== "string" ||
      typeof parsed.sessionPolicyContractId !== "string" ||
      typeof parsed.ed25519VerifierAddress !== "string" ||
      typeof parsed.createdAt !== "number"
    ) {
      return null;
    }

    return {
      secretKey: parsed.secretKey,
      publicKey: parsed.publicKey,
      rawPublicKey: parsed.rawPublicKey,
      contextRuleId: parsed.contextRuleId,
      expiryLedger: parsed.expiryLedger,
      contractId: parsed.contractId,
      phantomSacId: parsed.phantomSacId,
      verifierContractId: parsed.verifierContractId,
      sessionPolicyContractId: parsed.sessionPolicyContractId,
      ed25519VerifierAddress: parsed.ed25519VerifierAddress,
      createdAt: parsed.createdAt,
    };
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

export function isSessionKeyStale(
  data: SessionKeyData,
  currentContractId: string,
  currentPhantomSacId: string,
  currentVerifierContractId: string,
  currentSessionPolicyContractId: string,
  currentVerifierAddress: string,
): boolean {
  return (
    data.contractId !== currentContractId ||
    data.phantomSacId !== currentPhantomSacId ||
    data.verifierContractId !== currentVerifierContractId ||
    data.sessionPolicyContractId !== currentSessionPolicyContractId ||
    data.ed25519VerifierAddress !== currentVerifierAddress ||
    !Number.isFinite(data.contextRuleId) ||
    data.contextRuleId <= 0
  );
}

export function isSessionKeyExpired(data: SessionKeyData, currentLedger: number): boolean {
  return currentLedger >= data.expiryLedger;
}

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

function buildSigner(ed25519VerifierAddress: string, rawPubKeyHex: string) {
  const pubKeyBytes = new Uint8Array(rawPubKeyHex.match(/.{2}/g)!.map((h) => parseInt(h, 16)));
  return createEd25519Signer(ed25519VerifierAddress, pubKeyBytes);
}

function buildSessionPolicyParams(params: SessionPolicyParams): xdr.ScVal {
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("phantom_contract"),
      val: new Address(params.phantom_contract).toScVal(),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("token_contract"),
      val: new Address(params.token_contract).toScVal(),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol("verifier_contract"),
      val: new Address(params.verifier_contract).toScVal(),
    }),
  ]);
}

export async function createSessionKeyRule(
  sessionPolicyContractId: string,
  policyParams: SessionPolicyParams,
  ed25519VerifierAddress: string,
  rawPublicKey: Uint8Array,
  currentLedger: number,
): Promise<{ contextRuleId: number; expiryLedger: number }> {
  const kit = getKit();
  if (!kit) throw new Error("Wallet kit not initialized");

  const expiryLedger = currentLedger + getExpiryLedgers();
  const signer = createEd25519Signer(ed25519VerifierAddress, rawPublicKey);
  const contextType = createDefaultContext();
  const policies = new Map([[sessionPolicyContractId, buildSessionPolicyParams(policyParams)]]);
  const tx = await kit.rules.add(contextType, "Session Key", [signer], policies, expiryLedger);
  const result = await kit.signAndSubmit(tx);
  if (!result.hash) {
    throw new Error("Failed to create session key rule");
  }

  const contextRuleId = await findSessionKeyRuleId(
    kit,
    ed25519VerifierAddress,
    rawPublicKey,
    expiryLedger,
    sessionPolicyContractId,
  );

  return { contextRuleId, expiryLedger };
}

export async function swapSessionKeySigner(
  contextRuleId: number,
  ed25519VerifierAddress: string,
  oldRawPubKeyHex: string,
  newRawPublicKey: Uint8Array,
): Promise<void> {
  const kit = getKit();
  if (!kit) throw new Error("Wallet kit not initialized");

  const oldSigner = buildSigner(ed25519VerifierAddress, oldRawPubKeyHex);
  try {
    const removeTx = await kit.signers.remove(contextRuleId, oldSigner);
    await kit.signAndSubmit(removeTx);
  } catch {
    // Old signer may already be gone.
  }

  if (!kit.wallet) throw new Error("Wallet not connected");
  const newSigner = createEd25519Signer(ed25519VerifierAddress, newRawPublicKey);
  const addTx = await kit.wallet.add_signer({
    context_rule_id: contextRuleId,
    signer: newSigner,
  });
  await kit.signAndSubmit(addTx);
}

export async function refreshSessionKeyRules(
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
      throw new Error("RULE_REMOVED", { cause: e });
    }
    throw e;
  }
}

export async function removeSessionKeyRules(contextRuleId: number): Promise<void> {
  const kit = getKit();
  if (!kit) throw new Error("Wallet kit not initialized");

  try {
    const tx = await kit.rules.remove(contextRuleId);
    await kit.signAndSubmit(tx);
  } catch {
    // Rule may already be removed.
  }
}

function signAuthEntryWithEd25519(
  entry: xdr.SorobanAuthorizationEntry,
  networkPassphrase: string,
  keypair: Keypair,
  ed25519VerifierAddr: string,
  rawPubKey: Uint8Array,
  expirationLedger: number,
): xdr.SorobanAuthorizationEntry {
  const normalizedEntry = xdr.SorobanAuthorizationEntry.fromXDR(entry.toXDR());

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

  const signerKey = xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol("External"),
    xdr.ScVal.scvAddress(Address.fromString(ed25519VerifierAddr).toScAddress()),
    xdr.ScVal.scvBytes(rawPubKey),
  ]);

  const sigVal = xdr.ScVal.scvBytes(signature);
  const scMapEntry = new xdr.ScMapEntry({
    key: signerKey,
    val: sigVal,
  });

  const currentSig = credentials.signature();
  if (currentSig.switch().name === "scvVoid") {
    credentials.signature(xdr.ScVal.scvVec([xdr.ScVal.scvMap([scMapEntry])]));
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

export async function signTxWithSessionKey(
  txXdr: string,
  networkPassphrase: string,
  sessionData: SessionKeyData,
  ed25519VerifierAddr: string,
  rpcUrl: string,
): Promise<SignedWalletTx> {
  const keypair = Keypair.fromSecret(sessionData.secretKey);
  const rawPubKey = keypair.rawPublicKey();

  const decoded = decodePhantomTx(txXdr, networkPassphrase);
  assertAllowedPhantomInvocation(decoded, sessionData.contractId);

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

function getExpiryLedgers(): number {
  const override =
    typeof window !== "undefined"
      ? (window as unknown as Record<string, unknown>).__SESSION_KEY_EXPIRY_LEDGERS__
      : undefined;
  if (typeof override === "number" && override > 0) return override;
  return DEFAULT_EXPIRY_LEDGERS;
}

async function findSessionKeyRuleId(
  kit: NonNullable<ReturnType<typeof getKit>>,
  ed25519VerifierAddress: string,
  rawPublicKey: Uint8Array,
  expiryLedger: number,
  sessionPolicyContractId: string,
): Promise<number> {
  const rulesTx = await kit.rules.getAll(createDefaultContext());
  const rules = Array.isArray(rulesTx.result) ? rulesTx.result : [];

  const matchingRule = rules
    .filter((rule) => rule.name === "Session Key")
    .filter((rule) => matchesValidUntil(rule.valid_until, expiryLedger))
    .filter((rule) => rule.policies.includes(sessionPolicyContractId))
    .filter((rule) =>
      rule.signers.some((signer) => matchesSigner(signer, ed25519VerifierAddress, rawPublicKey)),
    )
    .toSorted((a, b) => Number(b.id) - Number(a.id))[0];

  if (!matchingRule) {
    throw new Error("Session key rule was created but could not be read back from the wallet");
  }

  return Number(matchingRule.id);
}

function matchesValidUntil(validUntil: unknown, expiryLedger: number): boolean {
  if (typeof validUntil === "number") {
    return validUntil === expiryLedger;
  }
  if (typeof validUntil === "bigint") {
    return Number(validUntil) === expiryLedger;
  }
  if (validUntil && typeof validUntil === "object") {
    const option = validUntil as { tag?: string; values?: unknown[] };
    if (option.tag === "Some" && Array.isArray(option.values) && option.values.length > 0) {
      const value = option.values[0];
      return typeof value === "number"
        ? value === expiryLedger
        : typeof value === "bigint"
          ? Number(value) === expiryLedger
          : false;
    }
  }
  return false;
}

function matchesSigner(
  signer: { tag: string; values: readonly unknown[] },
  verifierAddress: string,
  rawPublicKey: Uint8Array,
): boolean {
  if (signer.tag !== "External" || signer.values.length < 2) {
    return false;
  }

  const [address, keyData] = signer.values;
  if (address !== verifierAddress) {
    return false;
  }

  const candidate =
    keyData instanceof Uint8Array
      ? keyData
      : keyData instanceof ArrayBuffer
        ? new Uint8Array(keyData)
        : null;

  if (!candidate || candidate.length !== rawPublicKey.length) {
    return false;
  }

  return candidate.every((value, index) => value === rawPublicKey[index]);
}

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
