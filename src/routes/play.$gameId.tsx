import { useNavigate } from "@tanstack/react-router";
import { useGameContext } from "@/lib/game-context";
import GameBoard from "@/components/game/GameBoard";

export default function PlayPage() {
  const navigate = useNavigate();
  const {
    gameState,
    submitGuessOnChain,
    giveUp,
  } = useGameContext();

  // If no game state, redirect to lobby
  if (!gameState) {
    // Use setTimeout to avoid rendering issues
    setTimeout(() => navigate({ to: "/" }), 0);
    return (
      <div className="flex items-center justify-center h-[100dvh]">
        <p className="font-mono text-sm text-muted">Redirecting...</p>
      </div>
    );
  }

  return (
    <GameBoard
      gameState={gameState}
      onSubmitGuessOnChain={submitGuessOnChain}
      onGiveUp={giveUp}
    />
  );
}
