import { cn } from "@/lib/utils";
import { TIERS, TIER_KEYS } from "@/lib/game";
import type { TierKey } from "@/lib/game";

interface TierSelectorProps {
  selected: TierKey;
  onSelect: (tier: TierKey) => void;
  balance: number;
}

export default function TierSelector({
  selected,
  onSelect,
  balance,
}: TierSelectorProps) {
  return (
    <div className="w-full flex flex-col gap-2">
      <span className="font-mono text-xs text-muted uppercase tracking-[0.08em] text-center">
        Select Tier
      </span>
      <div className="grid grid-cols-3 gap-2">
        {TIER_KEYS.map((key) => {
          const config = TIERS[key];
          const isSelected = key === selected;
          const canAfford = balance >= config.wager;

          return (
            <button
              key={key}
              type="button"
              onClick={() => {
                if (canAfford) onSelect(key);
              }}
              className={cn(
                "flex flex-col items-center gap-0.5 p-3 rounded-[10px] border-[1.5px] transition-all duration-150",
                "select-none [-webkit-tap-highlight-color:transparent]",
                isSelected
                  ? "border-primary bg-primary-dim shadow-[0_0_12px_var(--color-primary-dim)]"
                  : "border-border bg-surface hover:border-border-bright",
                !canAfford && "opacity-35 pointer-events-none",
              )}
            >
              <span
                className={cn(
                  "font-mono text-sm font-bold",
                  isSelected ? "text-primary" : "text-foreground",
                )}
              >
                {config.label}
              </span>
              <span
                className={cn(
                  "font-mono text-xs font-semibold",
                  isSelected ? "text-primary" : "text-foreground",
                )}
              >
                {config.maxRounds} guesses
              </span>
              <span className="font-mono text-xs text-muted">
                {config.wager} PHANTOM
              </span>
              <span
                className={cn(
                  "font-mono text-xs font-semibold",
                  isSelected ? "text-primary" : "text-faint",
                )}
              >
                {config.multiplier}x
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
