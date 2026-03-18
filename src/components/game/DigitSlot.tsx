import { cn } from "@/lib/utils";

interface DigitSlotProps {
  value: number | null;
  isActive: boolean;
  isLocked: boolean;
  onClick: () => void;
}

export default function DigitSlot({
  value,
  isActive,
  isLocked,
  onClick,
}: DigitSlotProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "w-[52px] h-[56px] flex items-center justify-center rounded-[10px] border-2 transition-all duration-150",
        "select-none [-webkit-tap-highlight-color:transparent]",
        isLocked
          ? "border-seal bg-primary-dim"
          : isActive
            ? "border-primary bg-surface shadow-[0_0_12px_var(--color-primary-dim)]"
            : value !== null
              ? "border-border-bright bg-surface"
              : "border-border bg-surface",
      )}
    >
      <span
        className={cn(
          "font-mono text-xl font-bold",
          isLocked
            ? "text-primary"
            : value !== null
              ? "text-foreground"
              : "text-faint",
        )}
      >
        {value !== null ? value : "\u2014"}
      </span>
    </button>
  );
}
