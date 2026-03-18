import { cn } from "@/lib/utils";

interface NumberPadProps {
  onDigit: (digit: number) => void;
  onDelete: () => void;
  onSubmit: () => void;
  canSubmit: boolean;
}

export default function NumberPad({
  onDigit,
  onDelete,
  onSubmit,
  canSubmit,
}: NumberPadProps) {
  const digits = [1, 2, 3, 4, 5, 6, 7, 8, 9, 0];

  return (
    <div className="grid grid-cols-6 gap-1 px-4 pb-4 pt-2 shrink-0 max-w-[420px] mx-auto w-full safe-bottom">
      {digits.map((d) => (
        <button
          key={d}
          type="button"
          onClick={() => onDigit(d)}
          className={cn(
            "h-12 flex items-center justify-center rounded-[10px]",
            "bg-surface-2 border border-border",
            "font-mono text-base font-semibold text-foreground",
            "transition-all duration-150",
            "hover:border-border-bright",
            "active:scale-95 active:bg-[rgba(255,255,255,0.1)]",
            "select-none [-webkit-tap-highlight-color:transparent] touch-manipulation",
          )}
        >
          {d}
        </button>
      ))}
      <button
        type="button"
        onClick={onDelete}
        className={cn(
          "h-12 flex items-center justify-center rounded-[10px]",
          "bg-surface-2 border border-border",
          "font-mono text-lg text-foreground",
          "transition-all duration-150",
          "hover:border-border-bright",
          "active:scale-95",
          "select-none [-webkit-tap-highlight-color:transparent] touch-manipulation",
        )}
      >
        &#9003;
      </button>
      <button
        type="button"
        onClick={onSubmit}
        className={cn(
          "h-12 flex items-center justify-center rounded-[10px]",
          "font-mono text-lg font-semibold",
          "transition-all duration-150",
          "active:scale-95",
          "select-none [-webkit-tap-highlight-color:transparent] touch-manipulation",
          canSubmit
            ? "bg-primary text-background border border-primary"
            : "bg-primary-dim border border-primary/25 text-primary",
        )}
      >
        &#10003;
      </button>
    </div>
  );
}
