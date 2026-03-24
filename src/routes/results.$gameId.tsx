import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useGameContext } from "@/lib/game-context";
import { useWallet } from "@/hooks/useWallet";
import { useAudio } from "@/hooks/useAudio";
import { useProver } from "@/hooks/useProver";
import { TIERS } from "@/lib/game";
import type { ProofInputs, ProofStage } from "@/lib/proof";
import { Button } from "@/components/ui/button";
import ResultSplash from "@/components/results/ResultSplash";
import PayoutBreakdown from "@/components/results/PayoutBreakdown";
import ShareCard from "@/components/results/ShareCard";

type SettlementState =
  | { status: "idle" }
  | { status: "proving"; stage: string; message: string }
  | { status: "settling" }
  | { status: "settled"; txHash: string }
  | { status: "error"; message: string };

export default function ResultsPage() {
  const { gameId } = useParams({ from: "/results/$gameId" });
  const navigate = useNavigate();
  const { playSFX } = useAudio();
  const { gameState, getPayoutInfo, getShareCard, resetGame, settleGame, restoreGameById } =
    useGameContext();
  const { state: walletState } = useWallet();
  const { generateProof, stage: proofStage, stageMessage: proofMessage } = useProver();
  const [settlement, setSettlement] = useState<SettlementState>({ status: "idle" });
  const [restoreState, setRestoreState] = useState<"loading" | "ready" | "error">("loading");
  const [restoreMessage, setRestoreMessage] = useState<string | null>(null);
  const settlementStarted = useRef(false);

  // Build proof inputs once when game is over (stable reference for effect)
  const proofInputs = useMemo((): ProofInputs | null => {
    if (
      !gameState?.gameOver ||
      gameState.onChainGameId == null ||
      !gameState.guessHashes?.length ||
      !gameState.roundEntropies?.length
    ) {
      return null;
    }
    const tierConfig = TIERS[gameState.tier];
    return {
      guessHashes: gameState.guessHashes,
      roundEntropies: gameState.roundEntropies,
      guesses: gameState.guesses,
      feedbackHistory: gameState.feedbackHistory,
      numRounds: gameState.currentRound,
      won: gameState.won,
      tierMaxGuesses: tierConfig.maxRounds,
    };
  }, [
    gameState?.gameOver,
    gameState?.onChainGameId,
    gameState?.guessHashes,
    gameState?.roundEntropies,
    gameState?.guesses,
    gameState?.feedbackHistory,
    gameState?.currentRound,
    gameState?.won,
    gameState?.tier,
  ]);

  const startSettlement = useCallback(async () => {
    if (!walletState.connected || !proofInputs || settlementStarted.current) {
      return;
    }

    settlementStarted.current = true;

    try {
      setSettlement({ status: "proving", stage: "loading", message: "Initializing..." });

      const proofResult = await generateProof(proofInputs);

      setSettlement({ status: "settling" });

      const result = await settleGame(proofResult);

      setSettlement({ status: "settled", txHash: result.txHash });
    } catch (err) {
      settlementStarted.current = false;
      const message = err instanceof Error ? err.message : "Settlement failed";
      console.error("[settlement]", message);
      setSettlement({ status: "error", message });
    }
  }, [walletState.connected, proofInputs, generateProof, settleGame]);

  // Auto-trigger settlement when wallet is connected and proof inputs are ready
  useEffect(() => {
    if (!walletState.connected || !proofInputs) {
      return;
    }

    (async () => {
      await startSettlement();
    })();
  }, [walletState.connected, proofInputs, startSettlement]);

  const handlePlayAgain = useCallback(() => {
    playSFX("submit");
    resetGame();
    navigate({ to: "/" });
  }, [playSFX, resetGame, navigate]);

  const handleRetryClaim = useCallback(() => {
    playSFX("submit");
    setSettlement({ status: "idle" });
    settlementStarted.current = false;
    void startSettlement();
  }, [playSFX, startSettlement]);

  useEffect(() => {
    if (gameState?.gameId === gameId) {
      setRestoreState("ready");
      setRestoreMessage(null);
      if (!gameState.gameOver) {
        navigate({ to: "/play/$gameId", params: { gameId } });
      }
      return;
    }

    let cancelled = false;
    setRestoreState("loading");
    setRestoreMessage(null);

    void restoreGameById(gameId)
      .then((result) => {
        if (cancelled) return;
        if (result.status === "restored") {
          setRestoreState("ready");
          if (!result.gameState?.gameOver && !result.completed) {
            navigate({ to: "/play/$gameId", params: { gameId } });
          }
          return;
        }
        setRestoreState("error");
        setRestoreMessage(result.message ?? "Unable to load this game");
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setRestoreState("error");
        setRestoreMessage(error instanceof Error ? error.message : "Unable to load this game");
      });

    return () => {
      cancelled = true;
    };
  }, [gameId, gameState?.gameId, gameState?.gameOver, navigate, restoreGameById]);

  if (restoreState === "error") {
    return (
      <div className="flex min-h-full items-center justify-center px-6 py-8">
        <div className="flex w-full max-w-[400px] flex-col gap-4 rounded-[12px] border border-border bg-surface p-5">
          <h2 className="font-mono text-lg font-bold text-foreground">Results Unavailable</h2>
          <p className="text-sm text-muted">{restoreMessage}</p>
          <Button onClick={() => navigate({ to: "/" })} className="w-full">
            Back to Lobby
          </Button>
        </div>
      </div>
    );
  }

  if (restoreState === "loading" || !gameState || gameState.gameId !== gameId) {
    return (
      <div className="flex items-center justify-center h-[100dvh]">
        <p className="font-mono text-sm text-muted">Loading results...</p>
      </div>
    );
  }

  const info = getPayoutInfo();
  const shareText = getShareCard();
  const tierConfig = TIERS[gameState.tier];
  const claimStillRunning =
    walletState.connected && settlement.status !== "settled" && settlement.status !== "error";
  const showRetryClaim = walletState.connected && settlement.status === "error";
  const canPlayAgain = !walletState.connected || settlement.status === "settled";

  return (
    <div className="flex items-center justify-center min-h-full px-6 py-8">
      <div className="flex flex-col items-center gap-4 max-w-[400px] w-full animate-fade-in">
        {/* Splash */}
        <ResultSplash
          won={gameState.won}
          roundsUsed={gameState.currentRound}
          maxRounds={gameState.maxRounds}
          gameId={gameState.gameId}
        />

        {/* Stats */}
        <div className="flex gap-6 p-4 bg-surface border border-border rounded-[10px] w-full justify-center">
          <div className="flex flex-col items-center gap-0.5">
            <span className="font-mono text-lg font-bold text-foreground tabular-nums">
              {gameState.currentRound}
            </span>
            <span className="text-xs text-muted uppercase tracking-[0.08em]">Rounds</span>
          </div>
          <div className="flex flex-col items-center gap-0.5">
            <span className="font-mono text-lg font-bold text-foreground tabular-nums">
              {gameState.sealedCount}/4
            </span>
            <span className="text-xs text-muted uppercase tracking-[0.08em]">Seals</span>
          </div>
          <div className="flex flex-col items-center gap-0.5">
            <span
              className={`font-mono text-lg font-bold tabular-nums ${
                gameState.won ? "text-profit" : "text-loss"
              }`}
            >
              {info && gameState.won
                ? `+${info.netProfit.toFixed(1)}`
                : info
                  ? `-${info.wager}`
                  : "\u2014"}
            </span>
            <span className="text-xs text-muted uppercase tracking-[0.08em]">Payout</span>
          </div>
        </div>

        {/* Payout breakdown */}
        {info && <PayoutBreakdown info={info} won={gameState.won} tierLabel={tierConfig.label} />}

        {/* Share card */}
        <ShareCard
          gameId={gameState.gameId}
          feedbackHistory={gameState.feedbackHistory}
          shareText={shareText}
          phantomCode={gameState.phantomCode}
        />

        {walletState.connected && (
          <div
            className={`w-full rounded-[12px] border px-4 py-3 ${
              claimStillRunning
                ? "border-[rgba(74,180,240,0.25)] bg-[rgba(74,180,240,0.06)]"
                : settlement.status === "error"
                  ? "border-[rgba(240,74,74,0.25)] bg-[rgba(240,74,74,0.06)]"
                  : "border-[rgba(74,240,120,0.25)] bg-[rgba(74,240,120,0.06)]"
            }`}
          >
            <div className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-foreground">
              {claimStillRunning
                ? "Reward Claim In Progress"
                : settlement.status === "error"
                  ? "Reward Claim Needs Attention"
                  : "Reward Claimed"}
            </div>
            <p className="mt-1 text-sm text-muted">
              {claimStillRunning
                ? "Wait here until the proof is generated and the settlement transaction lands on-chain. Do not start another game yet."
                : settlement.status === "error"
                  ? "The game is still here, but the reward was not claimed. Retry the claim before starting a new run."
                  : "This run is fully settled on-chain. You can safely start another game."}
            </p>
          </div>
        )}

        {/* Settlement status */}
        {walletState.connected ? (
          <SettlementStatus
            settlement={settlement}
            proofStage={proofStage}
            proofMessage={proofMessage}
          />
        ) : (
          <div className="w-full p-2 px-3 bg-[rgba(240,200,74,0.06)] border border-dashed border-[rgba(240,200,74,0.25)] rounded-[10px] flex flex-col gap-0.5 items-start">
            <span className="font-mono text-xs font-semibold text-echo">Demo Mode</span>
            <span className="text-xs text-faint">
              Connect a wallet to settle games on-chain and earn real PHANTOM
            </span>
          </div>
        )}

        {showRetryClaim ? (
          <Button onClick={handleRetryClaim} className="w-full" size="lg">
            Retry Claim
          </Button>
        ) : (
          <Button onClick={handlePlayAgain} disabled={!canPlayAgain} className="w-full" size="lg">
            {claimStillRunning ? "Claiming Reward..." : "Play Again"}
          </Button>
        )}

        {claimStillRunning && (
          <p className="text-center text-xs text-faint">
            This updates automatically when your reward is ready.
          </p>
        )}
      </div>
    </div>
  );
}

function SettlementStatus({
  settlement,
  proofStage,
  proofMessage,
}: {
  settlement: SettlementState;
  proofStage: ProofStage | null;
  proofMessage: string | null;
}) {
  switch (settlement.status) {
    case "idle":
      return (
        <div className="w-full p-2 px-3 bg-[rgba(74,240,120,0.06)] border border-[rgba(74,240,120,0.25)] rounded-[10px] flex flex-col gap-0.5 items-start">
          <span className="font-mono text-xs font-semibold text-foreground">
            Preparing Reward Claim
          </span>
          <span className="text-xs text-muted">Preparing proof inputs...</span>
        </div>
      );
    case "proving": {
      const displayMessage = proofMessage ?? settlement.message;
      const progressWidth =
        proofStage === "loading"
          ? "20%"
          : proofStage === "compiling"
            ? "35%"
            : proofStage === "witnessing"
              ? "50%"
              : proofStage === "proving"
                ? "80%"
                : proofStage === "done"
                  ? "100%"
                  : "10%";
      return (
        <div className="w-full p-2 px-3 bg-[rgba(74,180,240,0.06)] border border-[rgba(74,180,240,0.25)] rounded-[10px] flex flex-col gap-1 items-start">
          <span className="font-mono text-xs font-semibold text-foreground">
            Generating Reward Proof...
          </span>
          <span className="text-xs text-muted">{displayMessage}</span>
          <div className="w-full bg-[rgba(255,255,255,0.05)] rounded-full h-1 mt-0.5">
            <div
              className="bg-[rgba(74,180,240,0.6)] h-1 rounded-full transition-all duration-500"
              style={{ width: progressWidth }}
            />
          </div>
        </div>
      );
    }
    case "settling":
      return (
        <div className="w-full p-2 px-3 bg-[rgba(74,180,240,0.06)] border border-[rgba(74,180,240,0.25)] rounded-[10px] flex flex-col gap-0.5 items-start">
          <span className="font-mono text-xs font-semibold text-foreground">
            Claiming on Soroban...
          </span>
          <span className="text-xs text-muted">
            Signing and submitting the settle_game transaction
          </span>
        </div>
      );
    case "settled":
      return (
        <div className="w-full p-2 px-3 bg-[rgba(74,240,120,0.06)] border border-[rgba(74,240,120,0.25)] rounded-[10px] flex flex-col gap-0.5 items-start">
          <span className="font-mono text-xs font-semibold text-foreground">
            Reward Claimed On-chain
          </span>
          <a
            href={`https://stellar.expert/explorer/testnet/tx/${settlement.txHash}`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs text-primary hover:underline truncate max-w-full"
          >
            View on Stellar Expert →
          </a>
        </div>
      );
    case "error":
      return (
        <div className="w-full p-2 px-3 bg-[rgba(240,74,74,0.06)] border border-[rgba(240,74,74,0.25)] rounded-[10px] flex flex-col gap-0.5 items-start">
          <span className="font-mono text-xs font-semibold text-loss">Reward Claim Failed</span>
          <span className="text-xs text-muted">{settlement.message}</span>
        </div>
      );
  }
}
