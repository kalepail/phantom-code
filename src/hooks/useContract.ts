import { useQuery } from "@tanstack/react-query";
import { useConfig } from "@/hooks/useConfig";
import { useWallet } from "@/hooks/useWallet";
import {
  getPlayerStats,
  getTokenBalance,
  type PlayerStats,
} from "@/lib/stellar/contract";

export function usePlayerStats() {
  const { config } = useConfig();
  const { state } = useWallet();

  return useQuery<PlayerStats | null>({
    queryKey: ["playerStats", state.address],
    queryFn: () =>
      config && state.address
        ? getPlayerStats(config, state.address)
        : Promise.resolve(null),
    enabled: !!config?.phantomContractId && !!state.address,
  });
}

export function useTokenBalance() {
  const { config } = useConfig();
  const { state } = useWallet();

  return useQuery<bigint>({
    queryKey: ["tokenBalance", state.address],
    queryFn: () =>
      config && state.address
        ? getTokenBalance(config, state.address)
        : Promise.resolve(0n),
    enabled: !!config?.phantomSacId && !!state.address,
    refetchInterval: 10_000,
  });
}
