import * as StellarSdk from "@stellar/stellar-sdk";
import type { AppConfig } from "@/hooks/useConfig";
import type { SignedWalletTx } from "@/lib/wallet/smart-account";
import { getRpc } from "./rpc";

export interface RelayResponse {
  // OZ Channels format
  success?: boolean;
  data?: {
    transactionId?: string;
    status?: string;
    hash?: string;
  };
  // Flat format (some responses)
  hash?: string;
  transactionId?: string;
  // Legacy fields
  jobId?: string;
  status?: string;
  txHash?: string;
  error?: string;
  message?: string;
}

/** Extract the transaction hash from a relay response (handles multiple formats) */
export function extractTxHash(response: RelayResponse): string {
  const hash = response.data?.hash ?? response.hash ?? response.txHash;
  if (!hash) throw new Error("No transaction hash in relay response");
  return hash;
}

/** Error subclass for transient failures that should be retried */
class RetryableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RetryableError";
  }
}

/**
 * Retry a function with exponential backoff.
 * Retries on RetryableError and network failures (TypeError from fetch).
 * All other errors propagate immediately.
 */
async function withRetry<T>(
  fn: () => Promise<T>,
  maxAttempts = 3,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const retryable =
        err instanceof RetryableError || err instanceof TypeError;
      if (!retryable || attempt === maxAttempts) throw err;
      // Exponential backoff: 1s, 2s, 4s …
      await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)));
    }
  }
  throw lastError;
}

export async function submitRelay(signedTx: SignedWalletTx): Promise<RelayResponse> {
  return withRetry(async () => {
    const res = await fetch("/api/relay", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        func: signedTx.func,
        auth: signedTx.auth,
      }),
    });

    const data = await res.json();

    if (!res.ok) {
      const msg = data.error || data.message || `Relay failed: ${res.status}`;
      // 5xx = relayer hiccup, worth retrying; 4xx = client error, don't retry
      if (res.status >= 500) throw new RetryableError(msg);
      throw new Error(msg);
    }

    return data as RelayResponse;
  });
}

/** Parse the return value from a confirmed Soroban transaction */
export async function getTxReturnValue(
  config: AppConfig,
  txHash: string,
): Promise<StellarSdk.xdr.ScVal> {
  const rpc = getRpc(config);

  // Poll for tx confirmation (max ~30s)
  const maxAttempts = 15;
  for (let i = 0; i < maxAttempts; i++) {
    const result = await rpc.getTransaction(txHash);
    if (result.status === "SUCCESS") {
      if (result.returnValue) {
        return result.returnValue;
      }
      throw new Error("Transaction succeeded but has no return value");
    }
    if (result.status === "FAILED") {
      throw new Error("Transaction failed on-chain");
    }
    // NOT_FOUND — still pending, wait and retry
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error("Transaction not confirmed after 30s");
}

/** Parse start_game return value: game_id: u64 */
export function parseStartGameResult(
  returnValue: StellarSdk.xdr.ScVal,
): { gameId: bigint } {
  const native = StellarSdk.scValToNative(returnValue);
  // Soroban returns Ok(game_id) which scValToNative decodes as bigint
  return { gameId: BigInt(native) };
}

/** Parse submit_guess return value: entropy: u64 */
export function parseSubmitGuessResult(
  returnValue: StellarSdk.xdr.ScVal,
): { entropy: bigint } {
  const native = StellarSdk.scValToNative(returnValue);
  return { entropy: BigInt(native) };
}

export async function requestSignup(address: string): Promise<RelayResponse> {
  return withRetry(async () => {
    const res = await fetch("/api/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address }),
    });

    const data = await res.json();

    if (!res.ok) {
      const msg = data.error || data.message || `Signup failed: ${res.status}`;
      if (res.status >= 500) throw new RetryableError(msg);
      throw new Error(msg);
    }

    return data as RelayResponse;
  });
}
