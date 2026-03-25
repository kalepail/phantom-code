import { useQuery } from "@tanstack/react-query";

export interface AppConfig {
  rpcUrl: string;
  networkPassphrase: string;
  phantomContractId: string | null;
  phantomSacId: string | null;
  verifierContractId: string | null;
  sessionPolicyContractId: string | null;
  channelsBaseUrl: string;
  accountWasmHash: string;
  webauthnVerifierAddress: string;
  ed25519VerifierAddress: string;
  signupBonusEnabled: boolean;
}

async function fetchConfig(): Promise<AppConfig> {
  const res = await fetch("/api/config");
  if (!res.ok) throw new Error("Failed to fetch config");
  return res.json();
}

export function useConfig() {
  const {
    data: config,
    isLoading,
    error,
  } = useQuery({
    queryKey: ["config"],
    queryFn: fetchConfig,
    staleTime: Infinity,
    retry: 2,
  });

  return {
    config: config ?? null,
    loading: isLoading,
    error: error ? (error as Error).message : null,
  };
}
