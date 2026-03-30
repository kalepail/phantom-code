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
  requestResolveRound,
  submitRelay,
  extractTxHash,
  getTxReturnValue,
  parseStartGameResult,
  parseCommitGuessResult,
  parseResolveRoundResult,
} from "@/lib/stellar/relay";
import {
  buildStartGameTx,
  buildCommitGuessTx,
  buildSettleGameTx,
  getGameRecord,
  getPendingRoundRecord,
  getRoundRecord,
} from "@/lib/stellar/contract";
import { getLatestLedger } from "@/lib/stellar/rpc";
import { useQueryClient } from "@tanstack/react-query";
import { TIERS } from "@/lib/game";
import type { TierKey, GuessResult, PayoutInfo } from "@/lib/game";
import type { ProofResult } from "@/lib/proof";
import { loadPersistedGame, removePersistedGame, savePersistedGame } from "@/lib/game/persistence";

export interface SettlementResult {
  txHash: string;
}

export interface GuessCommitResult {
  txHash: string;
  roundIndex: number;
  commitLedger: number;
  committedAt: number;
}

export interface GuessResolveResult {
  entropy: bigint;
  txHash?: string;
  resolvedAt: number;
}

export interface GuessResolveProgress {
  phase: "waiting_ledger" | "submitting_resolve" | "waiting_confirmation";
  currentLedger?: number;
  targetLedger: number;
}

export interface RestoreGameResult {
  status: "restored" | "not_found" | "forbidden" | "unavailable";
  gameState?: GameState;
  completed?: boolean;
  message?: string;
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
  /** Commit a guess on-chain. Resolution is exposed separately so the UI can model a delayed flow. */
  commitGuess: (guess: number[]) => Promise<GuessCommitResult>;
  /** Resolve the most recently committed guess and return sealed entropy. */
  resolveCommittedGuess: (
    onProgress?: (progress: GuessResolveProgress) => void,
  ) => Promise<GuessResolveResult>;
  /** Process a round locally after receiving on-chain entropy */
  processRound: (guess: number[], entropy: bigint) => GuessResult | null;
  /** Restore a persisted game for a route refresh/deep link. */
  restoreGameById: (gameId: string) => Promise<RestoreGameResult>;
  /** Settle game on-chain with ZK proof */
  settleGame: (proofResult: ProofResult) => Promise<SettlementResult>;
  getPayoutInfo: () => PayoutInfo | null;
  getShareCard: () => string;
  giveUp: () => void;
  resetGame: () => void;
}

const GameContext = createContext<GameContextValue | null>(null);
const ROUND_STATE_RECOVERY_ATTEMPTS = 10;
const ROUND_STATE_RECOVERY_DELAY_MS = 2000;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index++) {
    if (left[index] !== right[index]) {
      return false;
    }
  }
  return true;
}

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
    restoreGame,
    computeGuessHash,
    processRound,
    setPendingRound,
    clearPendingRound,
    getPayoutInfo,
    getShareCard,
    giveUp,
    resetGame,
  } = useGame();

  useEffect(() => {
    if (!gameState) return;
    savePersistedGame(walletState.address, gameState);
  }, [gameState, walletState.address]);

  // Auto-trigger signup bonus on first wallet connection
  useEffect(() => {
    if (!config?.signupBonusEnabled) return;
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
  }, [config?.signupBonusEnabled, walletState.connected, walletState.address, queryClient]);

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

  /** Commit a guess hash on-chain and leave the round pending until resolver-owned resolution. */
  const commitGuess = useCallback(
    async (guess: number[]): Promise<GuessCommitResult> => {
      if (!config) throw new Error("Config not loaded");
      if (!walletState.connected || !walletState.address) {
        throw new Error("Wallet not connected");
      }
      if (gameState?.onChainGameId == null) {
        throw new Error("No active game");
      }
      if (gameState.pendingRoundIndex != null) {
        throw new Error("Resolve the current committed guess before sending another");
      }

      const gameId = gameState.onChainGameId;

      // Compute guess hash BEFORE submitting on-chain
      const guessHashBytes = computeGuessHash(guess);

      const txXdr = await buildCommitGuessTx(config, {
        player: walletState.address,
        gameId,
        guessHash: guessHashBytes,
      });

      // Sign with passkey
      const signed = await signTx(txXdr);
      let txHash: string | undefined;
      const recoverCommittedRound = async (): Promise<GuessCommitResult | null> => {
        for (let attempt = 0; attempt < ROUND_STATE_RECOVERY_ATTEMPTS; attempt++) {
          const pendingRound = await getPendingRoundRecord(config, gameId);
          if (pendingRound && bytesEqual(pendingRound.guessHash, guessHashBytes)) {
            setPendingRound(guess, pendingRound.roundIndex);
            return {
              txHash: txHash ?? "",
              roundIndex: pendingRound.roundIndex,
              commitLedger: pendingRound.commitLedger,
              committedAt: Date.now(),
            };
          }
          if (attempt < ROUND_STATE_RECOVERY_ATTEMPTS - 1) {
            await wait(ROUND_STATE_RECOVERY_DELAY_MS);
          }
        }
        return null;
      };

      try {
        // Submit via relay
        const relayResponse = await submitRelay(signed);
        txHash = extractTxHash(relayResponse);

        // Get round index from confirmed transaction
        const returnValue = await getTxReturnValue(config, txHash);
        const { roundIndex } = parseCommitGuessResult(returnValue);
        const pendingRound = await getPendingRoundRecord(config, gameId);
        if (!pendingRound || !bytesEqual(pendingRound.guessHash, guessHashBytes)) {
          throw new Error("Committed round was not readable on-chain");
        }
        if (pendingRound.roundIndex !== roundIndex) {
          throw new Error("Committed round index did not match on-chain pending state");
        }
        setPendingRound(guess, roundIndex);

        return {
          txHash,
          roundIndex,
          commitLedger: pendingRound.commitLedger,
          committedAt: Date.now(),
        };
      } catch (error) {
        const recoveredRound = await recoverCommittedRound();
        if (recoveredRound) {
          return recoveredRound;
        }
        if (error instanceof Error && error.message.startsWith("Transaction not confirmed after")) {
          throw new Error(error.message.replace("Transaction", "Commit transaction"), {
            cause: error,
          });
        }
        throw error;
      }
    },
    [config, walletState, gameState, signTx, computeGuessHash, setPendingRound],
  );

  const resolveCommittedGuess = useCallback(
    async (onProgress?: (progress: GuessResolveProgress) => void): Promise<GuessResolveResult> => {
      if (!config) throw new Error("Config not loaded");
      if (gameState?.onChainGameId == null) {
        throw new Error("No active game");
      }

      const gameId = gameState.onChainGameId;
      const trackedRoundIndex = gameState.pendingRoundIndex ?? null;
      const recoverResolvedRound = async (
        roundIndex: number,
        txHash?: string,
      ): Promise<GuessResolveResult | null> => {
        for (let attempt = 0; attempt < ROUND_STATE_RECOVERY_ATTEMPTS; attempt++) {
          const resolvedRound = await getRoundRecord(config, gameId, roundIndex);
          if (resolvedRound) {
            return {
              entropy: resolvedRound.entropy,
              txHash,
              resolvedAt: Date.now(),
            };
          }
          if (attempt < ROUND_STATE_RECOVERY_ATTEMPTS - 1) {
            await wait(ROUND_STATE_RECOVERY_DELAY_MS);
          }
        }
        return null;
      };

      const pendingRound = await getPendingRoundRecord(config, gameId);
      if (!pendingRound) {
        if (trackedRoundIndex != null) {
          const recoveredRound = await recoverResolvedRound(trackedRoundIndex);
          if (recoveredRound) {
            return recoveredRound;
          }
        }
        throw new Error("No committed guess is ready to resolve");
      }

      const targetLedger = pendingRound.commitLedger + 1;
      let latestLedger = await getLatestLedger(config);

      while (latestLedger.sequence < targetLedger) {
        onProgress?.({
          phase: "waiting_ledger",
          currentLedger: latestLedger.sequence,
          targetLedger,
        });
        await wait(1000);
        latestLedger = await getLatestLedger(config);
      }

      let lastError: unknown;
      for (let attempt = 1; attempt <= 2; attempt++) {
        let txHash: string | undefined;
        try {
          onProgress?.({
            phase: "submitting_resolve",
            currentLedger: latestLedger.sequence,
            targetLedger,
          });

          const relayResponse = await requestResolveRound(gameId);
          txHash = extractTxHash(relayResponse);

          onProgress?.({
            phase: "waiting_confirmation",
            currentLedger: latestLedger.sequence,
            targetLedger,
          });

          const returnValue = await getTxReturnValue(config, txHash);
          const { entropy } = parseResolveRoundResult(returnValue);

          return {
            entropy,
            txHash,
            resolvedAt: Date.now(),
          };
        } catch (error) {
          lastError = error;

          const recoveredRound = await recoverResolvedRound(pendingRound.roundIndex, txHash);
          if (recoveredRound) {
            return recoveredRound;
          }

          const stillPending = await getPendingRoundRecord(config, gameId);
          const canRetry =
            stillPending != null &&
            stillPending.roundIndex === pendingRound.roundIndex &&
            attempt < 2;
          if (!canRetry) {
            if (
              error instanceof Error &&
              error.message.startsWith("Transaction not confirmed after")
            ) {
              throw new Error(error.message.replace("Transaction", "Resolve transaction"), {
                cause: error,
              });
            }
            throw error;
          }

          await wait(1500 * attempt);
        }
      }

      throw lastError instanceof Error ? lastError : new Error("Round resolution failed");
    },
    [config, gameState],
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

  const restoreGameById = useCallback(
    async (gameId: string): Promise<RestoreGameResult> => {
      if (!config) {
        return {
          status: "unavailable",
          message: "Config is still loading",
        };
      }

      let parsedGameId: bigint;
      try {
        parsedGameId = BigInt(gameId);
      } catch {
        return {
          status: "not_found",
          message: "Invalid game ID",
        };
      }

      const record = await getGameRecord(config, parsedGameId);
      if (!record) {
        removePersistedGame(gameId);
        return {
          status: "not_found",
          message: "Game not found on-chain",
        };
      }

      if (walletState.address && record.player !== walletState.address) {
        return {
          status: "forbidden",
          completed: record.settled,
          message: "This game belongs to a different wallet",
        };
      }

      const snapshot = loadPersistedGame(gameId);
      if (!snapshot) {
        return {
          status: "unavailable",
          completed: record.settled,
          message: record.settled
            ? "This game is complete, but its local state is not available on this device"
            : "This game can only be resumed from the device that started it",
        };
      }

      if (snapshot.owner && snapshot.owner !== record.player) {
        removePersistedGame(gameId);
        return {
          status: "unavailable",
          completed: record.settled,
          message: "Saved local state did not match the on-chain owner",
        };
      }

      if (walletState.address && snapshot.owner && snapshot.owner !== walletState.address) {
        return {
          status: "forbidden",
          completed: record.settled,
          message: "This saved game belongs to a different wallet",
        };
      }

      const restoredState = await restoreGame(snapshot);
      return {
        status: "restored",
        gameState: restoredState,
        completed: restoredState.gameOver || record.settled,
      };
    },
    [config, walletState.address, restoreGame],
  );

  const handleGiveUp = useCallback(() => {
    clearPendingRound();
    giveUp();
  }, [clearPendingRound, giveUp]);

  const handleResetGame = useCallback(() => {
    if (gameState?.gameId) {
      removePersistedGame(gameState.gameId);
    }
    clearPendingRound();
    resetGame();
  }, [clearPendingRound, gameState?.gameId, resetGame]);

  const value = useMemo<GameContextValue>(
    () => ({
      displayBalance,
      airdropping,
      gameState,
      startGame,
      commitGuess,
      resolveCommittedGuess,
      processRound,
      restoreGameById,
      settleGame,
      getPayoutInfo,
      getShareCard,
      giveUp: handleGiveUp,
      resetGame: handleResetGame,
    }),
    [
      displayBalance,
      airdropping,
      gameState,
      startGame,
      commitGuess,
      resolveCommittedGuess,
      processRound,
      restoreGameById,
      settleGame,
      getPayoutInfo,
      getShareCard,
      handleGiveUp,
      handleResetGame,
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
