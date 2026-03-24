import { useState, useCallback } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Loader2 } from "lucide-react";
import { TIERS } from "@/lib/game";
import type { TierKey } from "@/lib/game";
import { useAudio } from "@/hooks/useAudio";
import { useToast } from "@/components/ui/toast";
import { useGameContext } from "@/lib/game-context";
import { useWallet } from "@/hooks/useWallet";
import { Button } from "@/components/ui/button";
import TierSelector from "@/components/lobby/TierSelector";
import WagerDisplay from "@/components/lobby/WagerDisplay";

export default function LobbyPage() {
  const navigate = useNavigate();
  const { playSFX, initAudio } = useAudio();
  const { showToast } = useToast();
  const { displayBalance, airdropping, gameState, startGame } = useGameContext();
  const { state: walletState } = useWallet();

  const [selectedTier, setSelectedTier] = useState<TierKey>("standard");
  const [starting, setStarting] = useState(false);

  const config = TIERS[selectedTier];

  const bal = displayBalance ?? 0;

  const handleTierSelect = useCallback(
    (tier: TierKey) => {
      setSelectedTier(tier);
      playSFX("tap");
    },
    [playSFX],
  );

  const handleStart = useCallback(async () => {
    initAudio();

    if (gameState) {
      playSFX("tap");
      navigate({
        to: gameState.gameOver ? "/results/$gameId" : "/play/$gameId",
        params: { gameId: gameState.gameId },
      });
      return;
    }

    if (bal < config.wager) {
      playSFX("error");
      showToast("Insufficient PHANTOM balance", { variant: "error" });
      return;
    }

    playSFX("submit");
    setStarting(true);

    try {
      // Start game on-chain (wager deducted, game_id assigned)
      const gameId = await startGame(selectedTier);

      // Navigate to game board after on-chain confirmation
      navigate({
        to: "/play/$gameId",
        params: { gameId },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to start game";
      showToast(msg, { variant: "error" });
    } finally {
      setStarting(false);
    }
  }, [
    bal,
    config.wager,
    gameState,
    selectedTier,
    initAudio,
    playSFX,
    showToast,
    startGame,
    navigate,
  ]);

  const handleHowToPlay = useCallback(() => {
    initAudio();
    playSFX("tap");
    navigate({ to: "/how-to-play" });
  }, [initAudio, playSFX, navigate]);

  const hasPendingGame = Boolean(gameState);
  const pendingGameIsComplete = Boolean(gameState?.gameOver);
  const primaryDisabled =
    !walletState.connected || starting || (!hasPendingGame && bal < config.wager);
  const primaryLabel = hasPendingGame
    ? pendingGameIsComplete
      ? "Return to Claim Reward"
      : "Resume Game"
    : starting
      ? "Starting..."
      : "Start Game";
  const primaryHint = !walletState.connected
    ? "Connect wallet to play"
    : hasPendingGame
      ? pendingGameIsComplete
        ? "Your last run is finished, but the reward flow is not complete yet"
        : "You already have a run in progress"
      : starting
        ? "Signing and submitting to chain (~5s)"
        : bal < config.wager
          ? "Insufficient balance"
          : `Wager ${config.wager} PHANTOM — ${config.maxRounds} guesses — ${config.multiplier}x payout`;

  return (
    <div className="flex items-center justify-center min-h-full px-6 py-8">
      <div className="flex flex-col items-center gap-5 max-w-[400px] w-full">
        {/* Logo */}
        <div className="text-center flex flex-col items-center gap-2">
          <svg
            className="w-14 h-14 text-primary animate-pulse-glow"
            viewBox="0 0 48 48"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
          >
            <rect x="4" y="8" width="40" height="32" rx="4" stroke="currentColor" strokeWidth="2" />
            <circle
              cx="24"
              cy="24"
              r="8"
              stroke="currentColor"
              strokeWidth="2"
              strokeDasharray="4 3"
            />
            <path
              d="M16 24h-4M36 24h-4M24 16v-4M24 32v4"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            />
            <circle cx="24" cy="24" r="2" fill="currentColor" />
          </svg>
          <h1 className="font-mono text-3xl font-extrabold tracking-tight text-foreground">
            Phantom<span className="text-primary">Code</span>
          </h1>
          <p className="font-mono text-xs text-muted uppercase tracking-[0.15em]">
            ZK-Native Deduction Game
          </p>
        </div>

        {/* Balance — only show when wallet connected */}
        {walletState.connected && (
          <div className="w-full flex items-center justify-between px-4 py-3 bg-surface border border-border rounded-[10px]">
            <span className="font-mono text-xs text-muted uppercase tracking-[0.08em]">
              PHANTOM Balance
            </span>
            {airdropping && bal === 0 ? (
              <span className="flex items-center gap-2 font-mono text-sm text-muted">
                <Loader2 size={14} className="animate-spin text-primary" />
                Claiming...
              </span>
            ) : (
              <span className="font-mono text-lg font-bold text-primary tabular-nums">
                {bal.toLocaleString(undefined, { minimumFractionDigits: 1 })}
              </span>
            )}
          </div>
        )}

        {/* Tier selector */}
        <TierSelector selected={selectedTier} onSelect={handleTierSelect} balance={bal} />

        {/* Game info */}
        <WagerDisplay tier={selectedTier} />

        {hasPendingGame && (
          <div className="w-full rounded-[12px] border border-[rgba(74,180,240,0.25)] bg-[rgba(74,180,240,0.06)] px-4 py-3">
            <div className="font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-foreground">
              {pendingGameIsComplete ? "Reward Pending" : "Active Run"}
            </div>
            <p className="mt-1 text-sm text-muted">
              {pendingGameIsComplete
                ? `Game #${gameState?.gameId} is complete. Return to the result screen and wait for the proof and on-chain claim before starting another run.`
                : `Game #${gameState?.gameId} is still active. Finish it before starting a new run.`}
            </p>
          </div>
        )}

        {/* Start button */}
        <Button
          onClick={handleStart}
          disabled={primaryDisabled}
          className="w-full flex flex-col items-center gap-0.5"
          size="lg"
        >
          <span className="font-bold">{primaryLabel}</span>
          <span className="text-xs opacity-60 font-normal">{primaryHint}</span>
        </Button>

        {/* How to play */}
        <Button variant="secondary" onClick={handleHowToPlay} className="w-full">
          How to Play
        </Button>

        {/* Wallet hint — only when not connected */}
        {!walletState.connected && (
          <p className="font-mono text-xs text-muted text-center">
            Connect a passkey wallet to wager PHANTOM
          </p>
        )}
      </div>
    </div>
  );
}
