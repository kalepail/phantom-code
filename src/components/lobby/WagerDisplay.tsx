import { TIERS } from "@/lib/game";
import type { TierKey } from "@/lib/game";

interface WagerDisplayProps {
  tier: TierKey;
}

export default function WagerDisplay({ tier }: WagerDisplayProps) {
  const config = TIERS[tier];
  const basePayout = config.wager * config.multiplier;
  const unusedGuesses = config.maxRounds - 1;
  const maxPayout = +(basePayout * (1 + 0.1 * unusedGuesses)).toFixed(1);

  return (
    <div className="w-full grid grid-cols-2 gap-2 p-3 bg-surface border border-border rounded-[10px]">
      <div className="flex justify-between items-center px-2 py-1">
        <span className="font-mono text-xs text-muted uppercase tracking-[0.08em]">
          Digits
        </span>
        <span className="font-mono text-sm font-semibold text-foreground">
          0 — 9
        </span>
      </div>
      <div className="flex justify-between items-center px-2 py-1">
        <span className="font-mono text-xs text-muted uppercase tracking-[0.08em]">
          Positions
        </span>
        <span className="font-mono text-sm font-semibold text-foreground">
          4
        </span>
      </div>
      <div className="flex justify-between items-center px-2 py-1">
        <span className="font-mono text-xs text-muted uppercase tracking-[0.08em]">
          Guesses
        </span>
        <span className="font-mono text-sm font-semibold text-foreground">
          {config.maxRounds}
        </span>
      </div>
      <div className="flex justify-between items-center px-2 py-1">
        <span className="font-mono text-xs text-muted uppercase tracking-[0.08em]">
          Max Payout
        </span>
        <span className="font-mono text-sm font-semibold text-primary">
          {maxPayout}
        </span>
      </div>
    </div>
  );
}
