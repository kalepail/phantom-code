import { useState, useCallback, useEffect, useRef } from "react";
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

  const [currentInput, setCurrentInput] = useState<(number | null)[]>([null, null, null, null]);
  const [activeSlot, setActiveSlot] = useState(0);
  const [shaking, setShaking] = useState(false);
  const [flowStage, setFlowStage] = useState<RoundFlowStage>("idle");
  const [pendingRound, setPendingRound] = useState<PendingRoundState | null>(null);
  const [revealingIndex, setRevealingIndex] = useState<number | null>(null);

  const isBusy = flowStage !== "idle";

  const resetFlow = useCallback(() => {
    setFlowStage("idle");
    setPendingRound(null);
    setRevealingIndex(null);
  }, []);

  // Reset input when round changes, preserving locked positions
  useEffect(() => {
    const newInput: (number | null)[] = [null, null, null, null];
    for (let i = 0; i < 4; i++) {
      if (gameState.lockedPositions[i]) {
        newInput[i] = gameState.phantomCode[i];
      }
    }
    setCurrentInput(newInput);

    let firstUnlocked = -1;
    for (let i = 0; i < 4; i++) {
      if (!gameState.lockedPositions[i]) {
        firstUnlocked = i;
        break;
      }
    }
    setActiveSlot(firstUnlocked >= 0 ? firstUnlocked : 0);
  }, [gameState.currentRound, gameState.lockedPositions, gameState.phantomCode]);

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
    };
  }, []);

  const handleDigitInput = useCallback(
    (digit: number) => {
      if (gameState.gameOver || isBusy) return;
      if (activeSlot < 0 || activeSlot >= 4) return;
      if (gameState.lockedPositions[activeSlot]) return;

      playSFX("place");

      setCurrentInput((prev) => {
        const next = [...prev];
        next[activeSlot] = digit;
        return next;
      });

      let next = -1;
      for (let i = activeSlot + 1; i < 4; i++) {
        if (!gameState.lockedPositions[i] && currentInput[i] === null) {
          next = i;
          break;
        }
      }
      if (next === -1) {
        for (let i = 0; i < 4; i++) {
          if (!gameState.lockedPositions[i] && currentInput[i] === null && i !== activeSlot) {
            next = i;
            break;
          }
        }
      }
      if (next === -1) {
        for (let i = activeSlot + 1; i < 4; i++) {
          if (!gameState.lockedPositions[i]) {
            next = i;
            break;
          }
        }
      }
      if (next !== -1) setActiveSlot(next);
    },
    [activeSlot, currentInput, gameState.gameOver, gameState.lockedPositions, isBusy, playSFX],
  );

  const handleDelete = useCallback(() => {
    if (gameState.gameOver || isBusy) return;

    if (currentInput[activeSlot] !== null && !gameState.lockedPositions[activeSlot]) {
      playSFX("delete");
      setCurrentInput((prev) => {
        const next = [...prev];
        next[activeSlot] = null;
        return next;
      });
    } else {
      for (let i = activeSlot - 1; i >= 0; i--) {
        if (!gameState.lockedPositions[i]) {
          setActiveSlot(i);
          playSFX("delete");
          setCurrentInput((prev) => {
            const next = [...prev];
            next[i] = null;
            return next;
          });
          break;
        }
      }
    }
  }, [activeSlot, currentInput, gameState.gameOver, gameState.lockedPositions, isBusy, playSFX]);

  const handleSubmitResult = useCallback(
    (result: GuessResult) => {
      setFlowStage("revealing");
      setRevealingIndex(gameState.guesses.length);

      if (result.feedback.sealCount > 0) {
        window.setTimeout(() => playSFX("seal"), 600);
      }

      window.setTimeout(() => {
        resetFlow();
      }, 1050);

      if (result.gameOver) {
        window.setTimeout(() => {
          playSFX(result.won ? "win" : "lose");
          navigate({
            to: "/results/$gameId",
            params: { gameId: gameState.gameId },
          });
        }, 1650);
      }
    },
    [gameState.gameId, gameState.guesses.length, navigate, playSFX, resetFlow],
  );

  const handleSubmit = useCallback(async () => {
    if (gameState.gameOver || flowStage !== "idle") return;

    const allFilled = currentInput.every((value) => value !== null);
    if (!allFilled) {
      playSFX("error");
      setShaking(true);
      window.setTimeout(() => setShaking(false), 300);
      showToast("Fill all positions");
      return;
    }

    const guess = [...(currentInput as number[])];
    const runId = flowRunRef.current + 1;
    flowRunRef.current = runId;

    playSFX("submit");
    setPendingRound({ guess });
    setFlowStage("signingCommit");

    try {
      const commitResult = await onCommitGuess(guess);
      if (flowRunRef.current !== runId) return;

      setPendingRound((prev) =>
        prev
          ? {
              ...prev,
              commitTxHash: commitResult.txHash,
            }
          : prev,
      );
      setFlowStage("commitSubmitted");

      await wait(700);
      if (flowRunRef.current !== runId) return;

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
        handleSubmitResult(result);
        return;
      }

      resetFlow();
      showToast("Reveal could not be completed", { variant: "error" });
    } catch (err) {
      if (flowRunRef.current !== runId) return;

      resetFlow();
      const message = err instanceof Error ? err.message : "Round submission failed";
      showToast(message, { variant: "error" });
    }
  }, [
    currentInput,
    gameState.gameOver,
    flowStage,
    onCommitGuess,
    onResolveCommittedGuess,
    onProcessRound,
    handleSubmitResult,
    playSFX,
    resetFlow,
    showToast,
  ]);

  const handleGiveUp = useCallback(() => {
    if (flowStage !== "idle") return;
    flowRunRef.current += 1;
    playSFX("lose");
    onGiveUp();
    navigate({
      to: "/results/$gameId",
      params: { gameId: gameState.gameId },
    });
  }, [gameState.gameId, flowStage, onGiveUp, navigate, playSFX]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (gameState.gameOver || isBusy) return;

      if (e.key >= "0" && e.key <= "9") {
        handleDigitInput(Number.parseInt(e.key, 10));
        e.preventDefault();
      } else if (e.key === "Backspace" || e.key === "Delete") {
        handleDelete();
        e.preventDefault();
      } else if (e.key === "Enter") {
        handleSubmit();
        e.preventDefault();
      } else if (e.key === "ArrowLeft") {
        for (let i = activeSlot - 1; i >= 0; i--) {
          if (!gameState.lockedPositions[i]) {
            playSFX("tap");
            setActiveSlot(i);
            break;
          }
        }
        e.preventDefault();
      } else if (e.key === "ArrowRight") {
        for (let i = activeSlot + 1; i < 4; i++) {
          if (!gameState.lockedPositions[i]) {
            playSFX("tap");
            setActiveSlot(i);
            break;
          }
        }
        e.preventDefault();
      }
    };

    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [
    activeSlot,
    gameState.gameOver,
    gameState.lockedPositions,
    isBusy,
    handleDigitInput,
    handleDelete,
    handleSubmit,
    playSFX,
  ]);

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
    <div className="flex flex-col h-[100dvh] overflow-hidden">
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
        className="flex-1 overflow-y-auto px-4 py-3 flex flex-col gap-2 [-webkit-overflow-scrolling:touch]"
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
        <CommitAnimation
          stage={commitStage}
          round={displayRound}
          commitTxHash={pendingRound?.commitTxHash}
          resolveTxHash={pendingRound?.resolveTxHash}
        />
      )}

      {!gameState.gameOver && (
        <>
          <div
            className={cn("px-4 py-3 border-t border-border shrink-0", shaking && "animate-shake")}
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
                      setActiveSlot(index);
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
    <div className="relative overflow-hidden rounded-[14px] border border-primary/20 bg-[linear-gradient(135deg,rgba(74,240,192,0.08),rgba(255,255,255,0.02))] p-3 animate-row-enter">
      <div className="pointer-events-none absolute inset-0 animate-stage-sweep bg-[linear-gradient(90deg,transparent,rgba(74,240,192,0.08),transparent)]" />
      <div className="relative flex items-center gap-2">
        <span className="w-5 shrink-0 text-center font-mono text-xs text-faint">{roundNum}</span>
        <div className="flex flex-1 justify-center gap-1">
          {guess.map((digit, index) => (
            <div
              key={`${digit}-${index}`}
              className="flex h-10 w-10 items-center justify-center rounded-[8px] border border-primary/20 bg-background/70 font-mono text-lg font-bold text-primary/90 shadow-[0_0_18px_rgba(74,240,192,0.07)]"
            >
              {digit}
            </div>
          ))}
        </div>
        <div className="ml-1 shrink-0 text-right">
          <div className="inline-flex items-center gap-1 rounded-full border border-primary/15 bg-background/60 px-2 py-1 font-mono text-[10px] uppercase tracking-[0.18em] text-primary">
            <LockKeyhole size={10} />
            Pending
          </div>
        </div>
      </div>
      <div className="relative mt-2 pl-7 text-[11px] text-muted">{stageText}</div>
    </div>
  );
}
