import { cn } from "@/lib/utils";
import type { PayoutInfo } from "@/lib/game";

interface PayoutBreakdownProps {
  info: PayoutInfo;
  won: boolean;
  tierLabel: string;
}

export default function PayoutBreakdown({
  info,
  won,
  tierLabel,
}: PayoutBreakdownProps) {
  return (
    <div className="w-full p-4 bg-surface border border-border rounded-[10px] flex flex-col gap-2">
      <div className="flex justify-between items-center">
        <span className="text-xs text-muted">Wager</span>
        <span className="font-mono text-sm font-semibold text-foreground tabular-nums">
          {info.wager} PHANTOM
        </span>
      </div>
      <div className="flex justify-between items-center">
        <span className="text-xs text-muted">
          Base ({tierLabel} {info.multiplier}x)
        </span>
        <span className="font-mono text-sm font-semibold text-foreground tabular-nums">
          {won ? `${info.basePayout} PHANTOM` : "\u2014"}
        </span>
      </div>
      <div className="flex justify-between items-center">
        <span className="text-xs text-muted">
          {won
            ? `Speed bonus (+${info.speedBonusPct}%, ${info.unusedGuesses} unused)`
            : "Speed bonus (\u2014)"}
        </span>
        <span className="font-mono text-sm font-semibold text-foreground tabular-nums">
          {won
            ? `+${(info.finalPayout - info.basePayout).toFixed(1)} PHANTOM`
            : "\u2014"}
        </span>
      </div>
      <div className="flex justify-between items-center pt-2 border-t border-border">
        <span className="text-xs text-foreground font-semibold">
          Total payout
        </span>
        <span className="font-mono text-base font-bold text-primary tabular-nums">
          {won ? `${info.finalPayout} PHANTOM` : "0 PHANTOM"}
        </span>
      </div>
      <div className="flex justify-between items-center">
        <span className="text-xs text-muted">Net profit</span>
        <span
          className={cn(
            "font-mono text-sm font-bold tabular-nums",
            won ? "text-profit" : "text-loss",
          )}
        >
          {won ? `+${info.netProfit}` : `${info.netProfit}`} PHANTOM
        </span>
      </div>
    </div>
  );
}
