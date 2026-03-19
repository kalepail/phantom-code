import { useState, useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

const PHASES = [
  { message: "Sealing guess", icon: "lock" },
  { message: "Transmitting to chain", icon: "signal" },
  { message: "Phantom code shifting", icon: "shuffle" },
  { message: "Decrypting response", icon: "scan" },
] as const;

const PHASE_DURATION = 1400; // ms per phase

interface CommitAnimationProps {
  /** Whether the TX has been confirmed (triggers acceleration to end) */
  confirmed?: boolean;
}

export default function CommitAnimation({ confirmed }: CommitAnimationProps) {
  const [phaseIndex, setPhaseIndex] = useState(0);
  const intervalRef = useRef<ReturnType<typeof setInterval>>(undefined);

  useEffect(() => {
    intervalRef.current = setInterval(() => {
      setPhaseIndex((prev) => (prev + 1) % PHASES.length);
    }, PHASE_DURATION);

    return () => clearInterval(intervalRef.current);
  }, []);

  // When confirmed, jump to last phase
  useEffect(() => {
    if (confirmed) {
      clearInterval(intervalRef.current);
      setPhaseIndex(PHASES.length - 1);
    }
  }, [confirmed]);

  const phase = PHASES[phaseIndex];

  return (
    <div className="mx-4 px-3 py-3 rounded-[10px] border animate-fade-in bg-surface border-border overflow-hidden relative">
      {/* Shimmer background */}
      <div className="absolute inset-0 animate-shimmer pointer-events-none" />

      <div className="relative flex items-center gap-3">
        {/* Animated icon */}
        <div className="w-8 h-8 flex items-center justify-center rounded-full bg-primary-dim border border-primary/20">
          <PhaseIcon type={phase.icon} />
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs font-semibold text-primary animate-commit-pulse">
              {phase.message}
              <span className="inline-flex w-6 justify-start">
                <DotCycle />
              </span>
            </span>
          </div>
          {/* Progress dots */}
          <div className="mt-1.5 flex gap-1.5">
            {PHASES.map((_, i) => (
              <div
                key={i}
                className={cn(
                  "h-1 flex-1 rounded-full transition-all duration-500",
                  i <= phaseIndex ? "bg-primary/60" : "bg-border",
                )}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Cycling dots animation (...) */
function DotCycle() {
  const [dots, setDots] = useState(1);

  useEffect(() => {
    const timer = setInterval(() => {
      setDots((prev) => (prev % 3) + 1);
    }, 400);
    return () => clearInterval(timer);
  }, []);

  return <span className="font-mono text-xs text-primary">{".".repeat(dots)}</span>;
}

/** Phase-specific icon */
function PhaseIcon({ type }: { type: string }) {
  const cls = "w-4 h-4 text-primary";
  switch (type) {
    case "lock":
      return (
        <svg
          className={cls}
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        >
          <rect x="3" y="7" width="10" height="7" rx="1.5" />
          <path d="M5 7V5a3 3 0 0 1 6 0v2" />
        </svg>
      );
    case "signal":
      return (
        <svg
          className={cls}
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        >
          <path d="M8 12v-2M5 10V7M11 10V5M3 10V8M13 10V3" strokeLinecap="round" />
        </svg>
      );
    case "shuffle":
      return (
        <svg
          className={cn(cls, "animate-spin")}
          style={{ animationDuration: "3s" }}
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        >
          <path d="M2 8a6 6 0 0 1 10.3-4.1M14 8a6 6 0 0 1-10.3 4.1" />
          <path d="M12 2v2.5h-2.5M4 14v-2.5h2.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "scan":
      return (
        <svg
          className={cls}
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        >
          <path d="M2 5V3a1 1 0 0 1 1-1h2M11 2h2a1 1 0 0 1 1 1v2M14 11v2a1 1 0 0 1-1 1h-2M5 14H3a1 1 0 0 1-1-1v-2" />
          <line x1="4" y1="8" x2="12" y2="8" className="animate-commit-pulse" />
        </svg>
      );
    default:
      return null;
  }
}
