import { cn } from "@/lib/utils";
import type { FeedbackResult } from "@/lib/game";

interface GuessRowProps {
  guess: number[];
  feedback: FeedbackResult;
  roundNum: number;
  /** When true, pegs animate in one at a time */
  revealing?: boolean;
}

export default function GuessRow({ guess, feedback, roundNum, revealing }: GuessRowProps) {
  return (
    <div className="flex shrink-0 items-center gap-2 rounded-[10px] border border-border bg-surface p-2 min-h-[52px] animate-row-enter">
      <span className="font-mono text-xs text-faint w-5 text-center shrink-0">{roundNum}</span>
      <div className="flex gap-1 flex-1 justify-center">
        {guess.map((digit, i) => {
          const isSeal = feedback.seals[i];
          const isEcho = feedback.echoes[i];
          return (
            <div
              key={i}
              className={cn(
                "w-10 h-10 flex items-center justify-center rounded-[6px] font-mono text-lg font-bold transition-all duration-300",
                isSeal && "bg-seal text-background shadow-[0_0_12px_var(--color-primary-glow)]",
                isEcho && "bg-echo text-background",
                !isSeal && !isEcho && "bg-miss text-miss-text",
                !revealing && isSeal && "animate-seal-pop",
                revealing && "animate-peg-reveal",
              )}
              style={{
                ...(isSeal && !revealing ? { animationDelay: `${i * 80}ms` } : {}),
                ...(revealing ? { animationDelay: `${i * 150}ms` } : {}),
              }}
            >
              {digit}
            </div>
          );
        })}
      </div>
      <div
        className={cn("shrink-0 ml-1", revealing && "animate-peg-reveal")}
        style={revealing ? { animationDelay: "600ms" } : undefined}
      >
        <span className="font-mono text-xs text-faint leading-tight">
          <span className="text-seal font-semibold">{feedback.sealCount}S</span>{" "}
          <span className="text-echo font-semibold">{feedback.echoCount}E</span>
        </span>
      </div>
    </div>
  );
}
