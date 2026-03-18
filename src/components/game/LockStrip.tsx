import { cn } from "@/lib/utils";

interface LockStripProps {
  lockedPositions: boolean[];
}

export default function LockStrip({ lockedPositions }: LockStripProps) {
  return (
    <div className="flex justify-center gap-6 py-2 px-4 shrink-0">
      {lockedPositions.map((locked, i) => (
        <div
          key={i}
          className={cn(
            "flex items-center justify-center w-8 h-8 rounded-full border-[1.5px] transition-all duration-300",
            locked
              ? "border-seal bg-primary-dim"
              : "border-border",
          )}
        >
          <span
            className={cn(
              "text-sm transition-all duration-300",
              locked ? "text-seal" : "text-faint",
            )}
          >
            {locked ? "\u25CF" : "\u25CB"}
          </span>
        </div>
      ))}
    </div>
  );
}
