import { createContext, useContext, useState, useCallback, useEffect, type ReactNode } from "react";
import {
  initWalletKit,
  setWalletSigningContract,
  tryRestore,
  createWallet as createWalletSdk,
  connectWallet as connectWalletSdk,
  disconnectWallet as disconnectWalletSdk,
  signTx as signTxSdk,
  type WalletState,
  type SignedWalletTx,
} from "./smart-account";
import { useConfig } from "@/hooks/useConfig";
import { useSessionKey, type SessionKeyStatus } from "@/hooks/useSessionKey";
import { clearSessionKey } from "./session-key";
import { canUseSessionKeyForInvocation, decodePhantomTx } from "@/lib/stellar/phantom-guard";

interface WalletContextType {
  state: WalletState;
  loading: boolean;
  error: string | null;
  create: () => Promise<void>;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  signTx: (txXdr: string) => Promise<SignedWalletTx>;
  sessionKeyStatus: SessionKeyStatus;
  sessionKeyRemainingDays: number | null;
  enableSessionKey: () => Promise<void>;
  refreshSessionKey: () => Promise<void>;
  disableSessionKey: () => Promise<void>;
}

const WalletContext = createContext<WalletContextType | null>(null);

export function WalletProvider({ children }: { children: ReactNode }) {
  const { config } = useConfig();
  const sessionKey = useSessionKey();
  const [state, setState] = useState<WalletState>({
    connected: false,
    address: null,
    credentialId: null,
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [initialized, setInitialized] = useState(false);

  useEffect(() => {
    if (!config || initialized) return;
    if (!config.rpcUrl || !config.accountWasmHash || !config.webauthnVerifierAddress) return;

    try {
      initWalletKit({
        rpcUrl: config.rpcUrl,
        networkPassphrase: config.networkPassphrase,
        accountWasmHash: config.accountWasmHash,
        webauthnVerifierAddress: config.webauthnVerifierAddress,
        relayerUrl: config.channelsBaseUrl,
        phantomContractId: config.phantomContractId ?? undefined,
        rpName: "PhantomCode",
      });
      setInitialized(true);

      tryRestore()
        .then((restored) => {
          if (restored.connected) {
            setState(restored);
          }
        })
        .catch(() => {});
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      console.warn("Wallet initialization failed:", msg);
    }
  }, [config, initialized]);

  useEffect(() => {
    setWalletSigningContract(config?.phantomContractId ?? null);
  }, [config?.phantomContractId]);

  const create = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await createWalletSdk("PhantomCode", "player");
      setState(result);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      throw e;
    } finally {
      setLoading(false);
    }
  }, []);

  const connect = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await connectWalletSdk();
      setState(result);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      throw e;
    } finally {
      setLoading(false);
    }
  }, []);

  const disconnect = useCallback(async () => {
    setLoading(true);
    try {
      await disconnectWalletSdk();
      clearSessionKey();
      setState({ connected: false, address: null, credentialId: null });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, []);

  const signTx = useCallback(
    async (txXdr: string): Promise<SignedWalletTx> => {
      const sessionEligible =
        sessionKey.status === "active" &&
        !!config?.networkPassphrase &&
        !!config?.phantomContractId &&
        canUseSessionKeyForInvocation(
          decodePhantomTx(txXdr, config.networkPassphrase),
          config.phantomContractId,
        );

      // Session keys are scoped to the Phantom contract plus the downstream
      // SAC/verifier contracts needed by player-authorized game flows.
      if (sessionEligible) {
        try {
          return await sessionKey.signTx(txXdr);
        } catch (e) {
          console.warn("Session key signing failed, falling back to passkey:", e);
          // Clear stale session key on auth-related failure
          const msg = e instanceof Error ? e.message : String(e);
          if (
            msg.includes("auth") ||
            msg.includes("invalid") ||
            msg.includes("expired") ||
            msg.includes("not found")
          ) {
            sessionKey.clear();
          }
        }
      }

      // Fallback to passkey signing
      setLoading(true);
      setError(null);
      try {
        return await signTxSdk(txXdr);
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        setError(msg);
        throw e;
      } finally {
        setLoading(false);
      }
    },
    [config?.networkPassphrase, config?.phantomContractId, sessionKey],
  );

  return (
    <WalletContext.Provider
      value={{
        state,
        loading,
        error,
        create,
        connect,
        disconnect,
        signTx,
        sessionKeyStatus: sessionKey.status,
        sessionKeyRemainingDays: sessionKey.remainingDays,
        enableSessionKey: sessionKey.enable,
        refreshSessionKey: sessionKey.refresh,
        disableSessionKey: sessionKey.disable,
      }}
    >
      {children}
    </WalletContext.Provider>
  );
}

export function useWallet() {
  const ctx = useContext(WalletContext);
  if (!ctx) throw new Error("useWallet must be used within WalletProvider");
  return ctx;
}
