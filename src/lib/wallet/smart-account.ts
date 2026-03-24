import { SmartAccountKit, IndexedDBStorage, MemoryStorage } from "smart-account-kit";
import { TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { assertAllowedPhantomInvocation, decodePhantomTx } from "@/lib/stellar/phantom-guard";

export interface WalletConfig {
  rpcUrl: string;
  networkPassphrase: string;
  accountWasmHash: string;
  webauthnVerifierAddress: string;
  relayerUrl: string;
  phantomContractId?: string;
  rpId?: string;
  rpName?: string;
}

export interface WalletState {
  connected: boolean;
  address: string | null;
  credentialId: string | null;
}

export interface SignedWalletTx {
  func: string;
  auth: string[];
}

let phantomContractIdForSigning: string | null = null;

let kitInstance: SmartAccountKit | null = null;

function createStorage() {
  try {
    return new IndexedDBStorage("phantom-wallet");
  } catch {
    return new MemoryStorage();
  }
}

export function initWalletKit(config: WalletConfig): SmartAccountKit {
  if (kitInstance) return kitInstance;
  phantomContractIdForSigning = config.phantomContractId ?? null;

  const runtimeRpId = typeof window !== "undefined" ? window.location.hostname : undefined;

  kitInstance = new SmartAccountKit({
    rpcUrl: config.rpcUrl,
    networkPassphrase: config.networkPassphrase,
    accountWasmHash: config.accountWasmHash,
    webauthnVerifierAddress: config.webauthnVerifierAddress,
    storage: createStorage(),
    relayerUrl: config.relayerUrl,
    ...(config.rpId || runtimeRpId ? { rpId: config.rpId ?? runtimeRpId } : {}),
    ...(config.rpName && { rpName: config.rpName }),
  });

  return kitInstance;
}

export function setWalletSigningContract(contractId: string | null): void {
  phantomContractIdForSigning = contractId;
}

export function getKit(): SmartAccountKit | null {
  return kitInstance;
}

export async function tryRestore(): Promise<WalletState> {
  const kit = getKit();
  if (!kit) return { connected: false, address: null, credentialId: null };

  try {
    const result = await kit.connectWallet();
    if (result) {
      return {
        connected: true,
        address: result.contractId,
        credentialId: result.credentialId || null,
      };
    }
  } catch {
    // No stored session
  }

  return { connected: false, address: null, credentialId: null };
}

export async function createWallet(
  appName: string = "PhantomCode",
  userName: string = "player",
): Promise<WalletState> {
  const kit = getKit();
  if (!kit) throw new Error("Wallet kit not initialized");

  const result = await kit.createWallet(appName, userName, {
    autoSubmit: true,
    autoFund: true,
    authenticatorSelection: {
      authenticatorAttachment: "platform",
      residentKey: "required",
      userVerification: "preferred",
    },
  });

  return {
    connected: true,
    address: result.contractId,
    credentialId: result.credentialId || null,
  };
}

export async function connectWallet(): Promise<WalletState> {
  const kit = getKit();
  if (!kit) throw new Error("Wallet kit not initialized");

  const result = await kit.connectWallet({ prompt: true });
  if (!result) throw new Error("Connection cancelled");

  return {
    connected: true,
    address: result.contractId,
    credentialId: result.credentialId || null,
  };
}

export async function disconnectWallet(): Promise<void> {
  const kit = getKit();
  if (kit) {
    await kit.disconnect();
  }
}

export async function signTx(txXdr: string): Promise<SignedWalletTx> {
  const kit = getKit();
  if (!kit) throw new Error("Wallet not connected");
  if (!phantomContractIdForSigning) {
    throw new Error("Phantom signing contract is not configured");
  }

  const decoded = decodePhantomTx(txXdr, kit.networkPassphrase);
  assertAllowedPhantomInvocation(decoded, phantomContractIdForSigning);

  const parsed = TransactionBuilder.fromXDR(txXdr, kit.networkPassphrase);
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
    const signedEntry = await kit.signAuthEntry(clone);
    signedAuth.push(signedEntry.toXDR("base64"));
  }

  return {
    func: operation.func.toXDR("base64"),
    auth: signedAuth,
  };
}
