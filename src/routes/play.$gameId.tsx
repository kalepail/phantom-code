import { useEffect, useState } from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { useGameContext } from "@/lib/game-context";
import { Button } from "@/components/ui/button";
import GameBoard from "@/components/game/GameBoard";

export default function PlayPage() {
  const { gameId } = useParams({ from: "/play/$gameId" });
  const navigate = useNavigate();
  const { gameState, commitGuess, resolveCommittedGuess, processRound, giveUp, restoreGameById } =
    useGameContext();
  const [restoreState, setRestoreState] = useState<"loading" | "ready" | "error">("loading");
  const [restoreMessage, setRestoreMessage] = useState<string | null>(null);

  useEffect(() => {
    if (gameState?.gameId === gameId) {
      setRestoreState("ready");
      setRestoreMessage(null);
      if (gameState.gameOver) {
        navigate({ to: "/results/$gameId", params: { gameId } });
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
          if (result.gameState?.gameOver || result.completed) {
            navigate({ to: "/results/$gameId", params: { gameId } });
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
          <h2 className="font-mono text-lg font-bold text-foreground">Game Unavailable</h2>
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
        <p className="font-mono text-sm text-muted">Loading game...</p>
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
