/**
 * React hook for managing ed25519 session keys.
 *
 * Provides status tracking, enable/disable/refresh controls,
 * and a signTx function that signs silently with the session key.
 */

import { useState, useEffect, useCallback, useRef } from "react";
import { useConfig } from "@/hooks/useConfig";
import {
  loadSessionKey,
  saveSessionKey,
  clearSessionKey,
  isSessionKeyExpired,
  generateSessionKeypair,
  createSessionKeyRule,
  refreshSessionKeyRule,
  removeSessionKeyRule,
  signTxWithSessionKey,
  fetchCurrentLedger,
  type SessionKeyData,
} from "@/lib/wallet/session-key";
import type { SignedWalletTx } from "@/lib/wallet/smart-account";

export type SessionKeyStatus = "active" | "expired" | "none" | "loading";

export interface UseSessionKeyReturn {
  status: SessionKeyStatus;
  remainingDays: number | null;
  enable: () => Promise<void>;
  refresh: () => Promise<void>;
  disable: () => Promise<void>;
  signTx: (txXdr: string) => Promise<SignedWalletTx>;
  clear: () => void;
}

const LEDGER_POLL_INTERVAL = 60_000; // 60s
const SECONDS_PER_LEDGER = 5;

export function useSessionKey(): UseSessionKeyReturn {
  const { config } = useConfig();
  const [status, setStatus] = useState<SessionKeyStatus>("none");
  const [remainingDays, setRemainingDays] = useState<number | null>(null);
  const [sessionData, setSessionData] = useState<SessionKeyData | null>(null);
  const currentLedgerRef = useRef<number>(0);
  const pollRef = useRef<ReturnType<typeof setInterval>>(undefined);

  // Load from localStorage on mount
  useEffect(() => {
    const stored = loadSessionKey();
    if (stored) {
      setSessionData(stored);
      setStatus("loading");
    }
  }, []);

  // Poll current ledger to detect expiry
  useEffect(() => {
    if (!config?.rpcUrl) return;

    const poll = async () => {
      try {
        const ledger = await fetchCurrentLedger(config.rpcUrl);
        currentLedgerRef.current = ledger;

        const stored = sessionData ?? loadSessionKey();
        if (stored) {
          if (isSessionKeyExpired(stored, ledger)) {
            setStatus("expired");
            setRemainingDays(0);
          } else {
            setStatus("active");
            const remainingLedgers = stored.expiryLedger - ledger;
            const remainingSecs = remainingLedgers * SECONDS_PER_LEDGER;
            setRemainingDays(Math.max(0, Math.floor(remainingSecs / 86400)));
          }
        } else {
          setStatus("none");
          setRemainingDays(null);
        }
      } catch {
        // Keep current status on poll failure
      }
    };

    poll();
    pollRef.current = setInterval(poll, LEDGER_POLL_INTERVAL);
    return () => clearInterval(pollRef.current);
  }, [config?.rpcUrl, sessionData]);

  const enable = useCallback(async () => {
    if (!config?.ed25519VerifierAddress || !config?.phantomContractId) {
      throw new Error("ed25519 verifier not configured");
    }

    setStatus("loading");
    try {
      // Fetch current ledger
      const currentLedger = await fetchCurrentLedger(config.rpcUrl);
      currentLedgerRef.current = currentLedger;

      // Generate keypair
      const { secretKey, publicKey, rawPublicKey, keypair } =
        generateSessionKeypair();

      // Create context rule (passkey popup)
      const { contextRuleId, expiryLedger } = await createSessionKeyRule(
        config.ed25519VerifierAddress,
        config.phantomContractId,
        keypair.rawPublicKey(),
        currentLedger,
      );

      const data: SessionKeyData = {
        secretKey,
        publicKey,
        rawPublicKey,
        contextRuleId,
        expiryLedger,
        createdAt: Date.now(),
      };

      saveSessionKey(data);
      setSessionData(data);
      setStatus("active");

      const remainingLedgers = expiryLedger - currentLedger;
      const remainingSecs = remainingLedgers * SECONDS_PER_LEDGER;
      setRemainingDays(Math.floor(remainingSecs / 86400));
    } catch (e) {
      // Restore previous status
      const stored = loadSessionKey();
      setStatus(stored ? "expired" : "none");
      throw e;
    }
  }, [config]);

  const refresh = useCallback(async () => {
    const stored = sessionData ?? loadSessionKey();
    if (!stored) throw new Error("No session key to refresh");
    if (!config?.rpcUrl) throw new Error("Config not ready");

    setStatus("loading");
    try {
      const currentLedger = await fetchCurrentLedger(config.rpcUrl);
      currentLedgerRef.current = currentLedger;

      const { expiryLedger } = await refreshSessionKeyRule(
        stored.contextRuleId,
        currentLedger,
      );

      const updated = { ...stored, expiryLedger };
      saveSessionKey(updated);
      setSessionData(updated);
      setStatus("active");

      const remainingLedgers = expiryLedger - currentLedger;
      const remainingSecs = remainingLedgers * SECONDS_PER_LEDGER;
      setRemainingDays(Math.floor(remainingSecs / 86400));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg === "RULE_REMOVED") {
        // Rule was removed on-chain — clear local data and let user re-enable
        clearSessionKey();
        setSessionData(null);
        setStatus("none");
        setRemainingDays(null);
      } else {
        setStatus("expired");
      }
      throw e;
    }
  }, [config, sessionData]);

  const disable = useCallback(async () => {
    const stored = sessionData ?? loadSessionKey();
    if (stored) {
      try {
        await removeSessionKeyRule(stored.contextRuleId);
      } catch {
        // Fine if removal fails
      }
    }
    clearSessionKey();
    setSessionData(null);
    setStatus("none");
    setRemainingDays(null);
  }, [sessionData]);

  const signTx = useCallback(
    async (txXdr: string): Promise<SignedWalletTx> => {
      const data = sessionData ?? loadSessionKey();
      if (!data) throw new Error("No session key");
      if (!config?.networkPassphrase || !config?.ed25519VerifierAddress || !config?.rpcUrl) {
        throw new Error("Config not ready");
      }

      return signTxWithSessionKey(
        txXdr,
        config.networkPassphrase,
        data,
        config.ed25519VerifierAddress,
        config.rpcUrl,
      );
    },
    [config, sessionData],
  );

  const clear = useCallback(() => {
    clearSessionKey();
    setSessionData(null);
    setStatus("none");
    setRemainingDays(null);
  }, []);

  return { status, remainingDays, enable, refresh, disable, signTx, clear };
}
