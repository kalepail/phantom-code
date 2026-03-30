import * as StellarSdk from "@stellar/stellar-sdk";
import type { AppConfig } from "@/hooks/useConfig";
import type { SignedWalletTx } from "@/lib/wallet/smart-account";
import { getRpc } from "./rpc";

const TX_CONFIRMATION_ATTEMPTS = 60;
const TX_CONFIRMATION_SLEEP_MS = 1000;

export interface RelayResponse {
  // OZ Channels format
  data?: { hash?: string };
  // Flat format
  hash?: string;
  txHash?: string;
  // Error detail (present on non-ok responses)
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
async function withRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const retryable = err instanceof RetryableError || err instanceof TypeError;
      if (!retryable || attempt === maxAttempts) throw err;
      // Exponential backoff with jitter: ~1s, ~2s, ~4s
      const base = 1000 * 2 ** (attempt - 1);
      const jitter = Math.random() * base * 0.5;
      await new Promise((r) => setTimeout(r, base + jitter));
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

export async function requestResolveRound(gameId: bigint): Promise<RelayResponse> {
  return withRetry(async () => {
    const res = await fetch("/api/resolve-round", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        gameId: gameId.toString(),
      }),
    });

    const data = await res.json();

    if (!res.ok) {
      const msg = data.error || data.message || `Resolver relay failed: ${res.status}`;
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

  const result = await rpc.pollTransaction(txHash, {
    attempts: TX_CONFIRMATION_ATTEMPTS,
    sleepStrategy: () => TX_CONFIRMATION_SLEEP_MS,
  });

  if (result.status === "SUCCESS") {
    if (result.returnValue) {
      return result.returnValue;
    }
    throw new Error("Transaction succeeded but has no return value");
  }

  if (result.status === "FAILED") {
    throw new Error("Transaction failed on-chain");
  }

  const timeoutSeconds = Math.floor((TX_CONFIRMATION_ATTEMPTS * TX_CONFIRMATION_SLEEP_MS) / 1000);
  throw new Error(`Transaction not confirmed after ${timeoutSeconds}s`);
}

/** Parse start_game return value: game_id: u64 */
export function parseStartGameResult(returnValue: StellarSdk.xdr.ScVal): { gameId: bigint } {
  const native = StellarSdk.scValToNative(returnValue);
  // Soroban returns Ok(game_id) which scValToNative decodes as bigint
  return { gameId: BigInt(native) };
}

/** Parse commit_guess return value: round_index: u32 */
export function parseCommitGuessResult(returnValue: StellarSdk.xdr.ScVal): { roundIndex: number } {
  const native = StellarSdk.scValToNative(returnValue);
  return { roundIndex: Number(native) };
}

/** Parse resolve_round return value: entropy: u64 */
export function parseResolveRoundResult(returnValue: StellarSdk.xdr.ScVal): { entropy: bigint } {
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
