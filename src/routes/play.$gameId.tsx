import { useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useGameContext } from "@/lib/game-context";
import GameBoard from "@/components/game/GameBoard";

export default function PlayPage() {
  const navigate = useNavigate();
  const { gameState, commitGuess, resolveCommittedGuess, processRound, giveUp } = useGameContext();

  // Redirect to lobby if no active game
  useEffect(() => {
    if (!gameState) {
      navigate({ to: "/" });
    }
  }, [gameState, navigate]);

  if (!gameState) {
    return (
      <div className="flex items-center justify-center h-[100dvh]">
        <p className="font-mono text-sm text-muted">Redirecting...</p>
      </div>
    );
  }

  return (
    <GameBoard
      gameState={gameState}
      onCommitGuess={commitGuess}
      onResolveCommittedGuess={resolveCommittedGuess}
      onProcessRound={processRound}
      onGiveUp={giveUp}
    />
  );
}
