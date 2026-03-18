import { useState, useCallback } from "react";
import { useNavigate } from "@tanstack/react-router";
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
  const { displayBalance, startGame } = useGameContext();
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

  const canStart = walletState.connected && bal >= config.wager && !starting;

  return (
    <div className="flex items-center justify-center min-h-[calc(100dvh-52px-56px)] px-6 py-8">
      <div className="flex flex-col items-center gap-5 max-w-[400px] w-full">
        {/* Logo */}
        <div className="text-center flex flex-col items-center gap-2">
          <svg
            className="w-14 h-14 text-primary animate-pulse-glow"
            viewBox="0 0 48 48"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
          >
            <rect
              x="4"
              y="8"
              width="40"
              height="32"
              rx="4"
              stroke="currentColor"
              strokeWidth="2"
            />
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
        {walletState.connected && displayBalance != null && (
          <div className="w-full flex items-center justify-between px-4 py-3 bg-surface border border-border rounded-[10px]">
            <span className="font-mono text-xs text-muted uppercase tracking-[0.08em]">
              PHANTOM Balance
            </span>
            <span className="font-mono text-lg font-bold text-primary tabular-nums">
              {bal.toLocaleString(undefined, { minimumFractionDigits: 1 })}
            </span>
          </div>
        )}

        {/* Tier selector */}
        <TierSelector
          selected={selectedTier}
          onSelect={handleTierSelect}
          balance={bal}
        />

        {/* Game info */}
        <WagerDisplay tier={selectedTier} />

        {/* Start button */}
        <Button
          onClick={handleStart}
          disabled={!canStart}
          className="w-full flex flex-col items-center gap-0.5"
          size="lg"
        >
          <span className="font-bold">
            {starting ? "Starting..." : "Start Game"}
          </span>
          <span className="text-xs opacity-60 font-normal">
            {!walletState.connected
              ? "Connect wallet to play"
              : starting
                ? "Signing and submitting to chain (~5s)"
                : bal < config.wager
                  ? "Insufficient balance"
                  : `Wager ${config.wager} PHANTOM — ${config.maxRounds} guesses — ${config.multiplier}x payout`}
          </span>
        </Button>

        {/* How to play */}
        <Button variant="secondary" onClick={handleHowToPlay} className="w-full">
          How to Play
        </Button>

        {/* Airdrop — testnet only, when connected */}
        {walletState.connected && (
          <button
            onClick={async () => {
              playSFX("tap");
              try {
                const res = await fetch("/api/signup", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ address: walletState.address }),
                });
                const data = await res.json();
                if (data.error) {
                  showToast(data.error, { variant: "error" });
                } else {
                  showToast("1,000 PHANTOM airdropped!");
                }
              } catch {
                showToast("Airdrop failed", { variant: "error" });
              }
            }}
            className="w-full px-4 py-2.5 bg-surface border border-dashed border-echo/30 rounded-[10px] font-mono text-xs text-echo hover:bg-echo/5 transition"
          >
            Airdrop 1,000 PHANTOM (testnet)
          </button>
        )}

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
