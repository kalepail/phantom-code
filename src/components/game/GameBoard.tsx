import { useState, useCallback, useEffect, useEffectEvent, useRef } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Clock3, LockKeyhole, Sparkles, Waves, X } from "lucide-react";
import { cn } from "@/lib/utils";
import type { GuessResult } from "@/lib/game";
import { useAudio } from "@/hooks/useAudio";
import { useToast } from "@/components/ui/toast";
import { Badge } from "@/components/ui/badge";
import type { GameState } from "@/hooks/useGame";
import type {
  GuessCommitResult,
  GuessResolveProgress,
  GuessResolveResult,
} from "@/lib/game-context";
import GuessRow from "./GuessRow";
import DigitSlot from "./DigitSlot";
import NumberPad from "./NumberPad";
import LockStrip from "./LockStrip";
import CommitAnimation from "./CommitAnimation";

type RoundFlowStage =
  | "idle"
  | "signingCommit"
  | "commitSubmitted"
  | "waitingLedger"
  | "resolving"
  | "entropySealed"
  | "revealing";

interface PendingRoundState {
  guess: number[];
  commitTxHash?: string;
  resolveTxHash?: string;
}

interface GameBoardProps {
  gameState: GameState;
  onCommitGuess: (guess: number[]) => Promise<GuessCommitResult>;
  onResolveCommittedGuess: (
    onProgress?: (progress: GuessResolveProgress) => void,
  ) => Promise<GuessResolveResult>;
  onProcessRound: (guess: number[], entropy: bigint) => GuessResult | null;
  onGiveUp: () => void;
}

const STAGE_LABELS: Record<Exclude<RoundFlowStage, "idle">, string> = {
  signingCommit: "Authorizing commit",
  commitSubmitted: "Commit submitted",
  waitingLedger: "Waiting next ledger",
  resolving: "Resolving",
  entropySealed: "Entropy sealed",
  revealing: "Reveal in progress",
};

function wait(ms: number) {
  return new Promise<void>((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function findNextActiveSlot(
  currentSlot: number,
  input: (number | null)[],
  lockedPositions: boolean[],
): number {
  for (let i = currentSlot + 1; i < 4; i++) {
    if (!lockedPositions[i] && input[i] === null) {
      return i;
    }
  }

  for (let i = 0; i < 4; i++) {
    if (!lockedPositions[i] && input[i] === null && i !== currentSlot) {
      return i;
    }
  }

  for (let i = currentSlot + 1; i < 4; i++) {
    if (!lockedPositions[i]) {
      return i;
    }
  }

  return currentSlot;
}

function findFirstUnlockedSlot(lockedPositions: boolean[]): number {
  for (let i = 0; i < 4; i++) {
    if (!lockedPositions[i]) {
      return i;
    }
  }

  return 0;
}

export default function GameBoard({
  gameState,
  onCommitGuess,
  onResolveCommittedGuess,
  onProcessRound,
  onGiveUp,
}: GameBoardProps) {
  const navigate = useNavigate();
  const { playSFX } = useAudio();
  const { showToast } = useToast();
  const boardRef = useRef<HTMLDivElement>(null);
  const flowRunRef = useRef(0);
  const autoResumeKeyRef = useRef<string | null>(null);
  const currentInputRef = useRef<(number | null)[]>([null, null, null, null]);
  const activeSlotRef = useRef(0);
  const timeoutIdsRef = useRef<number[]>([]);

  const [currentInput, setCurrentInput] = useState<(number | null)[]>([null, null, null, null]);
  const [activeSlot, setActiveSlot] = useState(0);
  const [shaking, setShaking] = useState(false);
  const [flowStage, setFlowStage] = useState<RoundFlowStage>("idle");
  const [pendingRound, setPendingRound] = useState<PendingRoundState | null>(null);
  const [revealingIndex, setRevealingIndex] = useState<number | null>(null);

  const isBusy = flowStage !== "idle";

  const syncCurrentInput = useCallback((next: (number | null)[]) => {
    currentInputRef.current = next;
    setCurrentInput(next);
  }, []);

  const syncActiveSlot = useCallback((next: number) => {
    activeSlotRef.current = next;
    setActiveSlot(next);
  }, []);

  const clearFlowTimers = useCallback(() => {
    timeoutIdsRef.current.forEach((timeoutId) => {
      window.clearTimeout(timeoutId);
    });
    timeoutIdsRef.current = [];
  }, []);

  const scheduleFlowTimeout = useCallback((callback: () => void, ms: number) => {
    const timeoutId = window.setTimeout(() => {
      timeoutIdsRef.current = timeoutIdsRef.current.filter((id) => id !== timeoutId);
      callback();
    }, ms);
    timeoutIdsRef.current.push(timeoutId);
  }, []);

  const resetFlow = useCallback(() => {
    clearFlowTimers();
    setFlowStage("idle");
    setPendingRound(null);
    setRevealingIndex(null);
  }, [clearFlowTimers]);

  const formatRoundFlowError = useCallback((err: unknown) => {
    const message = err instanceof Error ? err.message : "Round submission failed";
    if (message.includes("Resolve transaction not confirmed after")) {
      return "Resolve is taking longer than expected. Your guess is still committed. Press submit to retry the reveal.";
    }
    if (message.includes("Commit transaction not confirmed after")) {
      return "Commit is taking longer than expected. Do not submit a new guess yet.";
    }
    return message;
  }, []);

  useEffect(() => {
    currentInputRef.current = currentInput;
  }, [currentInput]);

  useEffect(() => {
    activeSlotRef.current = activeSlot;
  }, [activeSlot]);

  // Reset input when round changes, preserving locked positions
  useEffect(() => {
    const newInput: (number | null)[] = [null, null, null, null];
    for (let i = 0; i < 4; i++) {
      if (gameState.lockedPositions[i]) {
        newInput[i] = gameState.phantomCode[i];
      }
    }
    syncCurrentInput(newInput);
    syncActiveSlot(findFirstUnlockedSlot(gameState.lockedPositions));
  }, [
    gameState.currentRound,
    gameState.lockedPositions,
    gameState.phantomCode,
    syncActiveSlot,
    syncCurrentInput,
  ]);

  // Scroll board to bottom when new rows or a pending row are added
  useEffect(() => {
    if (boardRef.current) {
      requestAnimationFrame(() => {
        const el = boardRef.current;
        if (el) el.scrollTop = el.scrollHeight;
      });
    }
  }, [gameState.guesses.length, pendingRound]);

  useEffect(() => {
    return () => {
      flowRunRef.current += 1;
      clearFlowTimers();
    };
  }, [clearFlowTimers]);

  const handleDigitInput = useCallback(
    (digit: number) => {
      if (gameState.gameOver || isBusy) return;
      const slot = activeSlotRef.current;
      if (slot < 0 || slot >= 4) return;
      if (gameState.lockedPositions[slot]) return;

      playSFX("place");

      const nextInput = [...currentInputRef.current];
      nextInput[slot] = digit;
      syncCurrentInput(nextInput);
      syncActiveSlot(findNextActiveSlot(slot, nextInput, gameState.lockedPositions));
    },
    [
      gameState.gameOver,
      gameState.lockedPositions,
      isBusy,
      playSFX,
      syncActiveSlot,
      syncCurrentInput,
    ],
  );

  const handleDelete = useCallback(() => {
    if (gameState.gameOver || isBusy) return;
    const slot = activeSlotRef.current;

    if (currentInputRef.current[slot] !== null && !gameState.lockedPositions[slot]) {
      playSFX("delete");
      const nextInput = [...currentInputRef.current];
      nextInput[slot] = null;
      syncCurrentInput(nextInput);
    } else {
      for (let i = slot - 1; i >= 0; i--) {
        if (!gameState.lockedPositions[i]) {
          playSFX("delete");
          syncActiveSlot(i);
          const nextInput = [...currentInputRef.current];
          nextInput[i] = null;
          syncCurrentInput(nextInput);
          break;
        }
      }
    }
  }, [
    gameState.gameOver,
    gameState.lockedPositions,
    isBusy,
    playSFX,
    syncActiveSlot,
    syncCurrentInput,
  ]);

  const handleSubmitResult = useCallback(
    (result: GuessResult, runId: number) => {
      clearFlowTimers();
      setFlowStage("revealing");
      setRevealingIndex(gameState.guesses.length);

      if (result.feedback.sealCount > 0) {
        scheduleFlowTimeout(() => {
          if (flowRunRef.current !== runId) return;
          playSFX("seal");
        }, 600);
      }

      if (!result.gameOver) {
        scheduleFlowTimeout(() => {
          if (flowRunRef.current !== runId) return;
          resetFlow();
        }, 1050);
      }

      if (result.gameOver) {
        scheduleFlowTimeout(() => {
          if (flowRunRef.current !== runId) return;
          playSFX(result.won ? "win" : "lose");
          navigate({
            to: "/results/$gameId",
            params: { gameId: gameState.gameId },
          });
        }, 1650);
      }
    },
    [
      clearFlowTimers,
      gameState.gameId,
      gameState.guesses.length,
      navigate,
      playSFX,
      resetFlow,
      scheduleFlowTimeout,
    ],
  );

  const resolvePendingGuess = useCallback(
    async (
      guess: number[],
      runId: number,
      options?: { commitTxHash?: string; initialDelayMs?: number },
    ) => {
      setPendingRound({
        guess,
        commitTxHash: options?.commitTxHash,
      });
      setFlowStage("commitSubmitted");

      if ((options?.initialDelayMs ?? 0) > 0) {
        await wait(options?.initialDelayMs ?? 0);
        if (flowRunRef.current !== runId) return;
      }

      const resolveResult = await onResolveCommittedGuess((progress) => {
        if (flowRunRef.current !== runId) return;
        if (progress.phase === "waiting_ledger") {
          setFlowStage("waitingLedger");
          return;
        }
        setFlowStage("resolving");
      });
      if (flowRunRef.current !== runId) return;

      setPendingRound((prev) =>
        prev
          ? {
              ...prev,
              resolveTxHash: resolveResult.txHash,
            }
          : prev,
      );
      setFlowStage("entropySealed");
      await wait(900);
      if (flowRunRef.current !== runId) return;

      setPendingRound(null);
      const result = onProcessRound(guess, resolveResult.entropy);
      if (result) {
        handleSubmitResult(result, runId);
        return;
      }

      resetFlow();
      showToast("Reveal could not be completed", { variant: "error" });
    },
    [handleSubmitResult, onProcessRound, onResolveCommittedGuess, resetFlow, showToast],
  );

  const handleSubmit = useCallback(async () => {
    if (gameState.gameOver || flowStage !== "idle") return;

    if (gameState.pendingGuess && gameState.pendingRoundIndex != null) {
      const guess = [...gameState.pendingGuess];
      const runId = flowRunRef.current + 1;
      flowRunRef.current = runId;

      playSFX("submit");
      try {
        await resolvePendingGuess(guess, runId);
      } catch (err) {
        if (flowRunRef.current !== runId) return;

        resetFlow();
        showToast(formatRoundFlowError(err), { variant: "error" });
      }
      return;
    }

    const nextGuess = currentInputRef.current;
    const allFilled = nextGuess.every((value) => value !== null);
    if (!allFilled) {
      playSFX("error");
      setShaking(true);
      window.setTimeout(() => setShaking(false), 300);
      showToast("Fill all positions");
      return;
    }

    const guess = [...(nextGuess as number[])];
    const runId = flowRunRef.current + 1;
    flowRunRef.current = runId;

    playSFX("submit");
    setPendingRound({ guess });
    setFlowStage("signingCommit");

    try {
      const commitResult = await onCommitGuess(guess);
      if (flowRunRef.current !== runId) return;
      await resolvePendingGuess(guess, runId, {
        commitTxHash: commitResult.txHash,
        initialDelayMs: 700,
      });
    } catch (err) {
      if (flowRunRef.current !== runId) return;

      resetFlow();
      showToast(formatRoundFlowError(err), { variant: "error" });
    }
  }, [
    gameState.gameOver,
    gameState.pendingGuess,
    gameState.pendingRoundIndex,
    flowStage,
    formatRoundFlowError,
    onCommitGuess,
    playSFX,
    resetFlow,
    resolvePendingGuess,
    showToast,
  ]);

  useEffect(() => {
    if (!gameState.pendingGuess || gameState.pendingRoundIndex == null || gameState.gameOver) {
      autoResumeKeyRef.current = null;
      return;
    }

    if (flowStage !== "idle") return;

    const pendingKey = `${gameState.gameId}:${gameState.pendingRoundIndex}`;
    if (autoResumeKeyRef.current === pendingKey) return;
    autoResumeKeyRef.current = pendingKey;

    const guess = [...gameState.pendingGuess];
    const runId = flowRunRef.current + 1;
    flowRunRef.current = runId;

    void (async () => {
      try {
        await resolvePendingGuess(guess, runId);
      } catch (err) {
        if (flowRunRef.current !== runId) return;

        resetFlow();
        showToast(formatRoundFlowError(err), { variant: "error" });
      }
    })();
  }, [
    flowStage,
    formatRoundFlowError,
    gameState.gameId,
    gameState.gameOver,
    gameState.pendingGuess,
    gameState.pendingRoundIndex,
    resetFlow,
    resolvePendingGuess,
    showToast,
  ]);

  const handleGiveUp = useCallback(() => {
    if (flowStage !== "idle") return;
    flowRunRef.current += 1;
    resetFlow();
    playSFX("lose");
    onGiveUp();
    navigate({
      to: "/results/$gameId",
      params: { gameId: gameState.gameId },
    });
  }, [gameState.gameId, flowStage, navigate, onGiveUp, playSFX, resetFlow]);

  const handleWindowKeyDown = useEffectEvent((e: KeyboardEvent) => {
    if (gameState.gameOver || isBusy) return;

    if (e.key >= "0" && e.key <= "9") {
      handleDigitInput(Number.parseInt(e.key, 10));
      e.preventDefault();
      return;
    }

    if (e.key === "Backspace" || e.key === "Delete") {
      handleDelete();
      e.preventDefault();
      return;
    }

    if (e.key === "Enter") {
      void handleSubmit();
      e.preventDefault();
      return;
    }

    if (e.key === "ArrowLeft") {
      for (let i = activeSlotRef.current - 1; i >= 0; i--) {
        if (!gameState.lockedPositions[i]) {
          playSFX("tap");
          syncActiveSlot(i);
          break;
        }
      }
      e.preventDefault();
      return;
    }

    if (e.key === "ArrowRight") {
      for (let i = activeSlotRef.current + 1; i < 4; i++) {
        if (!gameState.lockedPositions[i]) {
          playSFX("tap");
          syncActiveSlot(i);
          break;
        }
      }
      e.preventDefault();
    }
  });

  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      handleWindowKeyDown(event);
    };

    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const displayRound = gameState.gameOver ? gameState.currentRound : gameState.currentRound + 1;
  const allFilled = currentInput.every((value) => value !== null);
  const statusLabel = flowStage === "idle" ? "Ready" : STAGE_LABELS[flowStage];
  const commitStage: Exclude<RoundFlowStage, "idle" | "revealing"> =
    flowStage === "idle"
      ? "signingCommit"
      : flowStage === "revealing"
        ? "entropySealed"
        : flowStage;
  const pendingRoundNumber =
    gameState.pendingRoundIndex != null
      ? gameState.pendingRoundIndex + 1
      : gameState.guesses.length + 1;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <div className="flex items-center justify-between px-4 py-2 border-b border-border shrink-0">
        <div className="flex items-center gap-2">
          <span className="font-mono text-sm font-semibold text-foreground">
            Round <span>{displayRound}</span>
            <span className="text-faint font-normal">/{gameState.maxRounds}</span>
          </span>
          {!gameState.gameOver && (
            <div
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.16em]",
                isBusy
                  ? "border-primary/35 bg-primary-dim text-primary"
                  : "border-border bg-surface text-muted",
              )}
            >
              {isBusy ? <Clock3 size={12} /> : <Sparkles size={12} />}
              {statusLabel}
            </div>
          )}
        </div>
        <div className="flex items-center">
          <Badge variant={gameState.sealedCount > 0 ? "seal" : "default"}>
            {gameState.sealedCount}/4 sealed
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleGiveUp}
            disabled={flowStage !== "idle"}
            className="w-10 h-10 flex items-center justify-center rounded-full bg-surface border border-border text-muted hover:border-danger hover:text-danger hover:bg-danger-dim transition-all disabled:opacity-50"
            title="Give Up"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      <LockStrip lockedPositions={gameState.lockedPositions} />

      <div
        ref={boardRef}
        className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 py-3 [-webkit-overflow-scrolling:touch]"
      >
        {gameState.guesses.map((guess, index) => (
          <GuessRow
            key={index}
            guess={guess}
            feedback={gameState.feedbackHistory[index]}
            roundNum={index + 1}
            revealing={revealingIndex === index}
          />
        ))}

        {pendingRound && flowStage !== "revealing" && (
          <PendingGuessRow
            guess={pendingRound.guess}
            roundNum={pendingRoundNumber}
            stage={commitStage}
          />
        )}
      </div>

      {isBusy && flowStage !== "revealing" && (
        <div className="shrink-0">
          <CommitAnimation
            stage={commitStage}
            round={displayRound}
            commitTxHash={pendingRound?.commitTxHash}
            resolveTxHash={pendingRound?.resolveTxHash}
          />
        </div>
      )}

      {!gameState.gameOver && !isBusy && (
        <>
          <div
            className={cn("shrink-0 border-t border-border px-4 py-3", shaking && "animate-shake")}
          >
            <div className="mb-3 flex items-center justify-between rounded-[12px] border border-border/80 bg-surface px-3 py-2">
              <div className="flex items-center gap-2 text-[11px] uppercase tracking-[0.16em] text-muted">
                <Waves size={14} className={cn(isBusy && "animate-stage-beacon text-primary")} />
                Commit then resolve
              </div>
              <span className="font-mono text-[11px] text-faint">
                ~10s commit + ledger wait + ~10s resolve
              </span>
            </div>

            <div className="flex justify-center gap-3">
              {currentInput.map((value, index) => (
                <DigitSlot
                  key={index}
                  value={value}
                  isActive={index === activeSlot && !gameState.lockedPositions[index] && !isBusy}
                  isLocked={gameState.lockedPositions[index]}
                  onClick={() => {
                    if (!gameState.lockedPositions[index] && !isBusy) {
                      playSFX("tap");
                      syncActiveSlot(index);
                    }
                  }}
                />
              ))}
            </div>
          </div>

          <NumberPad
            onDigit={handleDigitInput}
            onDelete={handleDelete}
            onSubmit={handleSubmit}
            canSubmit={allFilled && flowStage === "idle"}
          />
        </>
      )}
    </div>
  );
}

function PendingGuessRow({
  guess,
  roundNum,
  stage,
}: {
  guess: number[];
  roundNum: number;
  stage: Exclude<RoundFlowStage, "idle" | "revealing">;
}) {
  const stageText =
    stage === "signingCommit"
      ? "Awaiting commit confirmation"
      : stage === "commitSubmitted"
        ? "Commit sealed on-chain"
        : stage === "waitingLedger"
          ? "Waiting for the next ledger to unlock entropy"
          : stage === "resolving"
            ? "Resolve in flight"
            : "Entropy sealed, preparing reveal";

  return (
    <div className="relative min-h-[60px] shrink-0 overflow-hidden rounded-[14px] border border-primary/20 bg-[linear-gradient(135deg,rgba(74,240,192,0.08),rgba(255,255,255,0.02))] px-3 py-2.5 animate-row-enter">
      <div className="pointer-events-none absolute inset-0 animate-stage-sweep bg-[linear-gradient(90deg,transparent,rgba(74,240,192,0.08),transparent)]" />
      <div className="relative flex items-center gap-3">
        <span className="w-5 shrink-0 text-center font-mono text-xs text-faint">{roundNum}</span>
        <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 text-[11px] text-muted sm:truncate">{stageText}</div>
          <div className="flex shrink-0 gap-1">
            {guess.map((digit, index) => (
              <div
                key={`${digit}-${index}`}
                className="flex h-10 w-10 items-center justify-center rounded-[8px] border border-primary/20 bg-background/70 font-mono text-lg font-bold text-primary/90 shadow-[0_0_18px_rgba(74,240,192,0.07)]"
              >
                {digit}
              </div>
            ))}
          </div>
        </div>
        <div className="ml-1 shrink-0 text-right">
          <div className="inline-flex items-center gap-1 rounded-full border border-primary/15 bg-background/60 px-2 py-1 font-mono text-[10px] uppercase tracking-[0.18em] text-primary">
            <LockKeyhole size={10} />
            Pending
          </div>
        </div>
      </div>
    </div>
  );
}
