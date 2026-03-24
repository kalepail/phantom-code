import { useState, useCallback, useRef } from "react";
import { PhantomCodeEngine } from "@/lib/game";
import type { TierKey, FeedbackResult, GuessResult, PayoutInfo } from "@/lib/game";
import type { PersistedGameState } from "@/lib/game/persistence";

export interface GameState {
  gameId: string;
  tier: TierKey;
  currentRound: number;
  maxRounds: number;
  gameOver: boolean;
  won: boolean;
  guesses: number[][];
  feedbackHistory: FeedbackResult[];
  lockedPositions: boolean[];
  sealedCount: number;
  phantomCode: number[];
  /** On-chain game ID (available after start_game confirms) */
  onChainGameId?: bigint;
  /** Guess hashes for proof generation */
  guessHashes?: Uint8Array[];
  /** Round entropies for proof generation */
  roundEntropies?: bigint[];
  /** Locally tracked guess waiting for resolver entropy */
  pendingGuess?: number[] | null;
  /** Pending on-chain round index */
  pendingRoundIndex?: number | null;
}

/** Build GameState snapshot from the current engine */
function engineToState(engine: PhantomCodeEngine, extra?: Partial<GameState>): GameState {
  return {
    gameId: engine.gameId,
    tier: engine.tier,
    currentRound: engine.currentRound,
    maxRounds: engine.maxRounds,
    gameOver: engine.gameOver,
    won: engine.won,
    guesses: [...engine.guesses],
    feedbackHistory: [...engine.feedbackHistory],
    lockedPositions: engine.lockedPositions,
    sealedCount: engine.sealedCount,
    phantomCode: engine.phantomCode,
    guessHashes: [...engine.guessHashes],
    roundEntropies: [...engine.roundEntropies],
    ...extra,
  };
}

export function useGame() {
  const engineRef = useRef<PhantomCodeEngine | null>(null);
  const [gameState, setGameState] = useState<GameState | null>(null);

  /** Initialize engine after on-chain start_game confirms */
  const initEngine = useCallback(async (tier: TierKey, gameId: bigint): Promise<void> => {
    const engine = await PhantomCodeEngine.create(tier, gameId);
    engineRef.current = engine;
    setGameState(engineToState(engine, { onChainGameId: gameId }));
  }, []);

  /** Compute guess hash for on-chain commitment */
  const computeGuessHash = useCallback((guess: number[]): Uint8Array => {
    const engine = engineRef.current;
    if (!engine) throw new Error("Engine not initialized");
    return engine.computeGuessHash(guess);
  }, []);

  /** Process a round after receiving on-chain entropy */
  const processRound = useCallback((guess: number[], entropy: bigint): GuessResult | null => {
    const engine = engineRef.current;
    if (!engine) return null;

    const result = engine.processRound(guess, entropy);
    if (!result) return null;

    setGameState((prev) =>
      engineToState(engine, {
        onChainGameId: prev?.onChainGameId,
        pendingGuess: null,
        pendingRoundIndex: null,
      }),
    );
    return result;
  }, []);

  const setPendingRound = useCallback((guess: number[], roundIndex: number) => {
    setGameState((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        pendingGuess: [...guess],
        pendingRoundIndex: roundIndex,
      };
    });
  }, []);

  const clearPendingRound = useCallback(() => {
    setGameState((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        pendingGuess: null,
        pendingRoundIndex: null,
      };
    });
  }, []);

  const restoreGame = useCallback(async (snapshot: PersistedGameState): Promise<GameState> => {
    const engine = await PhantomCodeEngine.create(snapshot.tier, BigInt(snapshot.onChainGameId));

    const roundsToReplay = Math.min(snapshot.guesses.length, snapshot.roundEntropies.length);
    for (let index = 0; index < roundsToReplay; index++) {
      const result = engine.processRound(
        snapshot.guesses[index],
        BigInt(snapshot.roundEntropies[index]),
      );
      if (!result) {
        throw new Error(`Failed to restore round ${index + 1}`);
      }
    }

    if (snapshot.gameOver && !engine.gameOver) {
      engine.forceGameOver();
    }

    engineRef.current = engine;

    const restored = engineToState(engine, {
      onChainGameId: BigInt(snapshot.onChainGameId),
      pendingGuess: snapshot.pendingGuess ? [...snapshot.pendingGuess] : null,
      pendingRoundIndex: snapshot.pendingRoundIndex,
    });
    setGameState(restored);
    return restored;
  }, []);

  const getPayoutInfo = useCallback((): PayoutInfo | null => {
    const engine = engineRef.current;
    if (!engine) return null;
    return engine.getPayoutInfo();
  }, []);

  const getShareCard = useCallback((): string => {
    const engine = engineRef.current;
    if (!engine) return "";
    return engine.getShareCard();
  }, []);

  const giveUp = useCallback(() => {
    const engine = engineRef.current;
    if (!engine || engine.gameOver) return;

    engine.forceGameOver();
    setGameState((prev) => engineToState(engine, { onChainGameId: prev?.onChainGameId }));
  }, []);

  const resetGame = useCallback(() => {
    engineRef.current = null;
    setGameState(null);
  }, []);

  return {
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
  };
}
