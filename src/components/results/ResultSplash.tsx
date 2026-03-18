import { cn } from "@/lib/utils";

interface ResultSplashProps {
  won: boolean;
  roundsUsed: number;
  maxRounds: number;
  gameId: string;
}

export default function ResultSplash({
  won,
  roundsUsed,
  maxRounds,
  gameId,
}: ResultSplashProps) {
  return (
    <div className="text-center animate-fade-in">
      <div className="text-5xl mb-2">{won ? "\uD83D\uDD13" : "\uD83D\uDD12"}</div>
      <h2
        className={cn(
          "font-mono text-2xl font-extrabold",
          won ? "text-seal" : "text-danger",
        )}
      >
        {won ? "Code Cracked" : "Vault Sealed"}
      </h2>
      <p className="font-mono text-sm text-muted mt-1">
        {won
          ? `Cracked in ${roundsUsed} round${roundsUsed > 1 ? "s" : ""}`
          : "The phantom code escaped your grasp"}
      </p>
      <p className="font-mono text-xs text-faint mt-1">
        Game #{gameId} -- {roundsUsed}/{maxRounds} rounds
      </p>
    </div>
  );
}
