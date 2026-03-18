import {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  type ReactNode,
} from "react";
import {
  initWalletKit,
  tryRestore,
  createWallet as createWalletSdk,
  connectWallet as connectWalletSdk,
  disconnectWallet as disconnectWalletSdk,
  signTx as signTxSdk,
  type WalletState,
  type SignedWalletTx,
} from "./smart-account";
import { useConfig } from "@/hooks/useConfig";

interface WalletContextType {
  state: WalletState;
  loading: boolean;
  error: string | null;
  create: () => Promise<void>;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  signTx: (txXdr: string) => Promise<SignedWalletTx>;
}

const WalletContext = createContext<WalletContextType | null>(null);

export function WalletProvider({ children }: { children: ReactNode }) {
  const { config } = useConfig();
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
      setState({ connected: false, address: null, credentialId: null });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, []);

  const signTx = useCallback(async (txXdr: string): Promise<SignedWalletTx> => {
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
  }, []);

  return (
    <WalletContext.Provider
      value={{ state, loading, error, create, connect, disconnect, signTx }}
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
