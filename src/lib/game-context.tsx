import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useGame, type GameState } from "@/hooks/useGame";
import { useWallet } from "@/hooks/useWallet";
import { useConfig } from "@/hooks/useConfig";
import { useTokenBalance } from "@/hooks/useContract";
import {
  requestSignup,
  submitRelay,
  extractTxHash,
  getTxReturnValue,
  parseStartGameResult,
  parseSubmitGuessResult,
} from "@/lib/stellar/relay";
import { buildStartGameTx, buildSubmitGuessTx, buildSettleGameTx } from "@/lib/stellar/contract";
import { useQueryClient } from "@tanstack/react-query";
import { TIERS } from "@/lib/game";
import type { TierKey, GuessResult, PayoutInfo } from "@/lib/game";
import type { ProofResult } from "@/lib/proof";

export interface SettlementResult {
  txHash: string;
}

interface GameContextValue {
  // On-chain PHANTOM balance (divided by 1e7). null when disconnected or loading.
  displayBalance: number | null;
  // True while the auto-airdrop request is in-flight
  airdropping: boolean;

  // Game
  gameState: GameState | null;
  /** Start a game on-chain: builds tx, signs, submits, initializes engine. Returns gameId string. */
  startGame: (tier: TierKey) => Promise<string>;
  /** Submit a guess on-chain: hash → sign → relay → returns entropy (does NOT process round) */
  submitGuessOnChain: (guess: number[]) => Promise<bigint>;
  /** Process a round locally after receiving on-chain entropy */
  processRound: (guess: number[], entropy: bigint) => GuessResult | null;
  /** Settle game on-chain with ZK proof */
  settleGame: (proofResult: ProofResult) => Promise<SettlementResult>;
  getPayoutInfo: () => PayoutInfo | null;
  getShareCard: () => string;
  giveUp: () => void;
  resetGame: () => void;
}

const GameContext = createContext<GameContextValue | null>(null);

export function GameProvider({ children }: { children: ReactNode }) {
  const { state: walletState, signTx } = useWallet();
  const { config } = useConfig();
  const { data: tokenBalance } = useTokenBalance();
  const queryClient = useQueryClient();
  const signupAttemptedRef = useRef<string | null>(null);
  const [airdropping, setAirdropping] = useState(false);
  const {
    gameState,
    initEngine,
    computeGuessHash,
    processRound,
    getPayoutInfo,
    getShareCard,
    giveUp,
    resetGame,
  } = useGame();

  // Auto-trigger signup bonus on first wallet connection
  useEffect(() => {
    if (
      walletState.connected &&
      walletState.address &&
      signupAttemptedRef.current !== walletState.address
    ) {
      signupAttemptedRef.current = walletState.address;
      setAirdropping(true);
      requestSignup(walletState.address)
        .then(() => {
          queryClient.invalidateQueries({ queryKey: ["tokenBalance"] });
        })
        .catch(() => {
          // Signup may fail if already claimed or not configured — that's fine
        })
        .finally(() => setAirdropping(false));
    }
  }, [walletState.connected, walletState.address, queryClient]);

  const displayBalance =
    walletState.connected && tokenBalance != null ? Number(tokenBalance) / 1e7 : null;

  /** Start a game on-chain. Calls start_game, creates engine. Returns gameId string. */
  const startGame = useCallback(
    async (tier: TierKey): Promise<string> => {
      if (!config) throw new Error("Config not loaded");
      if (!walletState.connected || !walletState.address) {
        throw new Error("Wallet not connected");
      }

      const tierConfig = TIERS[tier];
      const wager = BigInt(tierConfig.wager) * 10_000_000n;

      // Build the start_game transaction
      const txXdr = await buildStartGameTx(config, {
        player: walletState.address,
        tier,
        wager,
      });

      // Sign with passkey
      const signed = await signTx(txXdr);

      // Submit via relay
      const relayResponse = await submitRelay(signed);
      const txHash = extractTxHash(relayResponse);

      // Get the return value from the confirmed transaction
      const returnValue = await getTxReturnValue(config, txHash);
      const { gameId } = parseStartGameResult(returnValue);

      // Invalidate balance query since wager was deducted
      queryClient.invalidateQueries({ queryKey: ["tokenBalance"] });

      // Initialize engine with game ID (no seeds needed)
      await initEngine(tier, gameId);

      return gameId.toString();
    },
    [config, walletState, signTx, queryClient, initEngine],
  );

  /** Submit a guess on-chain: hash → sign → relay → returns entropy.
   *  Does NOT process the round — caller must call processRound at the right time
   *  to coordinate with animations. */
  const submitGuessOnChain = useCallback(
    async (guess: number[]): Promise<bigint> => {
      if (!config) throw new Error("Config not loaded");
      if (!walletState.connected || !walletState.address) {
        throw new Error("Wallet not connected");
      }
      if (gameState?.onChainGameId == null) {
        throw new Error("No active game");
      }

      // Compute guess hash BEFORE submitting on-chain
      const guessHashBytes = computeGuessHash(guess);

      // Build submit_guess transaction
      const txXdr = await buildSubmitGuessTx(config, {
        player: walletState.address,
        gameId: gameState.onChainGameId,
        guessHash: guessHashBytes,
      });

      // Sign with passkey
      const signed = await signTx(txXdr);

      // Submit via relay
      const relayResponse = await submitRelay(signed);
      const txHash = extractTxHash(relayResponse);

      // Get entropy from confirmed transaction
      const returnValue = await getTxReturnValue(config, txHash);
      const { entropy } = parseSubmitGuessResult(returnValue);

      return entropy;
    },
    [config, walletState, gameState, signTx, computeGuessHash],
  );

  const settleGame = useCallback(
    async (proofResult: ProofResult): Promise<SettlementResult> => {
      if (!config) throw new Error("Config not loaded");
      if (!walletState.connected || !walletState.address) {
        throw new Error("Wallet not connected");
      }
      if (!gameState || !gameState.gameOver) {
        throw new Error("No completed game to settle");
      }
      if (gameState.onChainGameId == null) {
        throw new Error("Missing game ID for settlement");
      }

      const gameId = gameState.onChainGameId;

      // Build settle_game transaction
      // Note: public_inputs are constructed by the contract from on-chain RoundData
      const txXdr = await buildSettleGameTx(config, walletState.address, {
        gameId,
        proof: proofResult.proof,
        won: gameState.won,
        numRounds: gameState.currentRound,
      });

      // Sign with passkey
      const signed = await signTx(txXdr);

      // Submit via relay
      const relayResponse = await submitRelay(signed);
      const txHash = extractTxHash(relayResponse);

      // Wait for confirmation
      await getTxReturnValue(config, txHash).catch(() => {
        // settle_game returns Result<(), Error> -- we just need it to succeed
      });

      // Invalidate balance and stats queries
      queryClient.invalidateQueries({ queryKey: ["tokenBalance"] });
      queryClient.invalidateQueries({ queryKey: ["playerStats"] });

      return { txHash };
    },
    [config, walletState, gameState, signTx, queryClient],
  );

  const value = useMemo<GameContextValue>(
    () => ({
      displayBalance,
      airdropping,
      gameState,
      startGame,
      submitGuessOnChain,
      processRound,
      settleGame,
      getPayoutInfo,
      getShareCard,
      giveUp,
      resetGame,
    }),
    [
      displayBalance,
      airdropping,
      gameState,
      startGame,
      submitGuessOnChain,
      processRound,
      settleGame,
      getPayoutInfo,
      getShareCard,
      giveUp,
      resetGame,
    ],
  );

  return <GameContext.Provider value={value}>{children}</GameContext.Provider>;
}

export function useGameContext(): GameContextValue {
  const ctx = useContext(GameContext);
  if (!ctx) {
    throw new Error("useGameContext must be used within a GameProvider");
  }
  return ctx;
}
