/**
 * React hook for managing ed25519 session keys.
 *
 * Provides status tracking, enable/disable/refresh controls,
 * and a signTx function that signs silently with the session key.
 *
 * On re-enable: swaps the signer on the existing scoped context rules
 * instead of creating new ones when the scope still matches.
 *
 * On config change (redeployed contract): auto-detects stale
 * localStorage and resets to "none".
 */

import { useState, useEffect, useCallback, useRef } from "react";
import { useConfig } from "@/hooks/useConfig";
import {
  loadSessionKey,
  saveSessionKey,
  clearSessionKey,
  isSessionKeyExpired,
  isSessionKeyStale,
  generateSessionKeypair,
  createSessionKeyRule,
  swapSessionKeySigner,
  refreshSessionKeyRules,
  removeSessionKeyRules,
  signTxWithSessionKey,
  fetchCurrentLedger,
  type SessionPolicyParams,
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

  // Load from localStorage on mount + detect stale keys
  useEffect(() => {
    const stored = loadSessionKey();
    if (!stored) return;

    // Auto-clear if contract or verifier changed (redeployed)
    if (
      config?.phantomContractId &&
      config?.phantomSacId &&
      config?.verifierContractId &&
      config?.sessionPolicyContractId &&
      config?.ed25519VerifierAddress &&
      isSessionKeyStale(
        stored,
        config.phantomContractId,
        config.phantomSacId,
        config.verifierContractId,
        config.sessionPolicyContractId,
        config.ed25519VerifierAddress,
      )
    ) {
      clearSessionKey();
      return;
    }

    setSessionData(stored);
    setStatus("loading");
  }, [
    config?.phantomContractId,
    config?.phantomSacId,
    config?.verifierContractId,
    config?.sessionPolicyContractId,
    config?.ed25519VerifierAddress,
  ]);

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
    if (
      !config?.ed25519VerifierAddress ||
      !config?.phantomContractId ||
      !config?.phantomSacId ||
      !config?.verifierContractId ||
      !config?.sessionPolicyContractId
    ) {
      throw new Error("Session key scope is not fully configured");
    }

    setStatus("loading");
    try {
      const currentLedger = await fetchCurrentLedger(config.rpcUrl);
      currentLedgerRef.current = currentLedger;

      const { secretKey, publicKey, rawPublicKey, keypair } = generateSessionKeypair();
      const policyParams: SessionPolicyParams = {
        phantom_contract: config.phantomContractId,
        token_contract: config.phantomSacId,
        verifier_contract: config.verifierContractId,
      };

      const existing = sessionData ?? loadSessionKey();

      let contextRuleId: number;
      let expiryLedger: number;

      if (
        existing &&
        !isSessionKeyStale(
          existing,
          config.phantomContractId,
          config.phantomSacId,
          config.verifierContractId,
          config.sessionPolicyContractId,
          config.ed25519VerifierAddress,
        )
      ) {
        await swapSessionKeySigner(
          existing.contextRuleId,
          config.ed25519VerifierAddress,
          existing.rawPublicKey,
          keypair.rawPublicKey(),
        );
        contextRuleId = existing.contextRuleId;

        const refreshed = await refreshSessionKeyRules(contextRuleId, currentLedger);
        expiryLedger = refreshed.expiryLedger;
      } else {
        const created = await createSessionKeyRule(
          config.sessionPolicyContractId,
          policyParams,
          config.ed25519VerifierAddress,
          keypair.rawPublicKey(),
          currentLedger,
        );
        contextRuleId = created.contextRuleId;
        expiryLedger = created.expiryLedger;
      }

      const data: SessionKeyData = {
        secretKey,
        publicKey,
        rawPublicKey,
        contextRuleId,
        expiryLedger,
        contractId: config.phantomContractId,
        phantomSacId: config.phantomSacId,
        verifierContractId: config.verifierContractId,
        sessionPolicyContractId: config.sessionPolicyContractId,
        ed25519VerifierAddress: config.ed25519VerifierAddress,
        createdAt: Date.now(),
      };

      saveSessionKey(data);
      setSessionData(data);
      setStatus("active");

      const remainingLedgers = expiryLedger - currentLedger;
      const remainingSecs = remainingLedgers * SECONDS_PER_LEDGER;
      setRemainingDays(Math.floor(remainingSecs / 86400));
    } catch (e) {
      const stored = loadSessionKey();
      setStatus(stored ? "expired" : "none");
      throw e;
    }
  }, [config, sessionData]);

  const refresh = useCallback(async () => {
    const stored = sessionData ?? loadSessionKey();
    if (!stored) throw new Error("No session key to refresh");
    if (!config?.rpcUrl) throw new Error("Config not ready");

    setStatus("loading");
    try {
      const currentLedger = await fetchCurrentLedger(config.rpcUrl);
      currentLedgerRef.current = currentLedger;

      const { expiryLedger } = await refreshSessionKeyRules(stored.contextRuleId, currentLedger);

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
        await removeSessionKeyRules(stored.contextRuleId);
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
