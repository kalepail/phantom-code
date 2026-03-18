import {
  useState,
  useCallback,
  useEffect,
  useRef,
} from "react";
import { useNavigate } from "@tanstack/react-router";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import type { GuessResult } from "@/lib/game";
import { useAudio } from "@/hooks/useAudio";
import { useToast } from "@/components/ui/toast";
import { Badge } from "@/components/ui/badge";
import GuessRow from "./GuessRow";
import DigitSlot from "./DigitSlot";
import NumberPad from "./NumberPad";
import LockStrip from "./LockStrip";
import ProofStatus from "./ProofStatus";
import CommitAnimation from "./CommitAnimation";
import type { GameState } from "@/hooks/useGame";

type CommitPhase = "idle" | "committing" | "revealing";

interface GameBoardProps {
  gameState: GameState;
  onSubmitGuessOnChain: (guess: number[]) => Promise<GuessResult | null>;
  onGiveUp: () => void;
}

export default function GameBoard({
  gameState,
  onSubmitGuessOnChain,
  onGiveUp,
}: GameBoardProps) {
  const navigate = useNavigate();
  const { playSFX } = useAudio();
  const { showToast } = useToast();
  const boardRef = useRef<HTMLDivElement>(null);

  const [currentInput, setCurrentInput] = useState<(number | null)[]>([
    null,
    null,
    null,
    null,
  ]);
  const [activeSlot, setActiveSlot] = useState(0);
  const [shaking, setShaking] = useState(false);
  const [commitPhase, setCommitPhase] = useState<CommitPhase>("idle");
  const [txConfirmed, setTxConfirmed] = useState(false);
  const [revealingIndex, setRevealingIndex] = useState<number | null>(null);
  const [proofStatus, setProofStatus] = useState<
    "idle" | "proving" | "settling" | "done"
  >("idle");

  const isCommitting = commitPhase === "committing";
  const isRevealing = commitPhase === "revealing";

  // Reset input when round changes, preserving locked positions
  useEffect(() => {
    const newInput: (number | null)[] = [null, null, null, null];
    for (let i = 0; i < 4; i++) {
      if (gameState.lockedPositions[i]) {
        newInput[i] = gameState.phantomCode[i];
      }
    }
    setCurrentInput(newInput);

    // Find first unlocked slot
    let firstUnlocked = -1;
    for (let i = 0; i < 4; i++) {
      if (!gameState.lockedPositions[i]) {
        firstUnlocked = i;
        break;
      }
    }
    setActiveSlot(firstUnlocked >= 0 ? firstUnlocked : 0);
  }, [gameState.currentRound, gameState.lockedPositions, gameState.phantomCode]);

  // Scroll board to bottom when new rows are added
  useEffect(() => {
    if (boardRef.current) {
      requestAnimationFrame(() => {
        boardRef.current!.scrollTop = boardRef.current!.scrollHeight;
      });
    }
  }, [gameState.guesses.length]);

  const handleDigitInput = useCallback(
    (digit: number) => {
      if (gameState.gameOver || isRevealing) return;
      if (activeSlot < 0 || activeSlot >= 4) return;
      if (gameState.lockedPositions[activeSlot]) return;

      playSFX("place");

      setCurrentInput((prev) => {
        const next = [...prev];
        next[activeSlot] = digit;
        return next;
      });

      // Auto-advance to next empty unlocked slot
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
    [activeSlot, currentInput, gameState.gameOver, gameState.lockedPositions, isRevealing, playSFX],
  );

  const handleDelete = useCallback(() => {
    if (gameState.gameOver || isRevealing) return;

    if (
      currentInput[activeSlot] !== null &&
      !gameState.lockedPositions[activeSlot]
    ) {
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
  }, [activeSlot, currentInput, gameState.gameOver, gameState.lockedPositions, isRevealing, playSFX]);

  const handleSubmitResult = useCallback(
    (result: GuessResult) => {
      // Enter reveal phase — feedback pegs animate in one by one
      setCommitPhase("revealing");
      setRevealingIndex(gameState.guesses.length); // the newly added row index

      // Play seal sound after stagger delay if any seals
      if (result.feedback.sealCount > 0) {
        setTimeout(() => playSFX("seal"), 600);
      }

      // After reveal animation completes (~800ms), return to idle
      setTimeout(() => {
        setCommitPhase("idle");
        setRevealingIndex(null);
        setTxConfirmed(false);

        // Flash proof indicator after guess commit (real proof runs at settlement)
        setProofStatus("proving");
        setTimeout(() => setProofStatus("idle"), 1500);
      }, 800);

      if (result.gameOver) {
        setTimeout(() => {
          if (result.won) {
            playSFX("win");
          } else {
            playSFX("lose");
          }
          navigate({
            to: "/results/$gameId",
            params: { gameId: gameState.gameId },
          });
        }, 1400);
      }
    },
    [gameState.gameId, gameState.guesses.length, navigate, playSFX],
  );

  const handleSubmit = useCallback(async () => {
    if (gameState.gameOver || commitPhase !== "idle") return;

    const allFilled = currentInput.every((v) => v !== null);
    if (!allFilled) {
      playSFX("error");
      setShaking(true);
      setTimeout(() => setShaking(false), 300);
      showToast("Fill all positions");
      return;
    }

    playSFX("submit");
    const guess = currentInput as number[];

    // Enter commit phase — animation runs while TX processes
    setCommitPhase("committing");
    setTxConfirmed(false);
    try {
      const result = await onSubmitGuessOnChain(guess);
      setTxConfirmed(true);

      // Ensure minimum animation time (1.5s) before revealing
      // This makes even fast TXs feel intentional
      const minDelay = 300;
      setTimeout(() => {
        if (result) {
          handleSubmitResult(result);
        } else {
          setCommitPhase("idle");
          setTxConfirmed(false);
        }
      }, minDelay);
    } catch (err) {
      setCommitPhase("idle");
      setTxConfirmed(false);
      const msg = err instanceof Error ? err.message : "Transaction failed";
      showToast(msg, { variant: "error" });
    }
  }, [
    currentInput,
    gameState.gameOver,
    commitPhase,
    onSubmitGuessOnChain,
    handleSubmitResult,
    playSFX,
    showToast,
  ]);

  const handleGiveUp = useCallback(() => {
    if (commitPhase !== "idle") return;
    playSFX("lose");
    onGiveUp();
    navigate({
      to: "/results/$gameId",
      params: { gameId: gameState.gameId },
    });
  }, [gameState.gameId, commitPhase, onGiveUp, navigate, playSFX]);

  // Keyboard input — allowed during committing (for typing next guess), blocked during revealing
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (gameState.gameOver || isRevealing) return;

      if (e.key >= "0" && e.key <= "9") {
        handleDigitInput(parseInt(e.key, 10));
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
    isRevealing,
    isCommitting,
    handleDigitInput,
    handleDelete,
    handleSubmit,
    playSFX,
  ]);

  const displayRound = gameState.gameOver
    ? gameState.currentRound
    : gameState.currentRound + 1;

  const allFilled = currentInput.every((v) => v !== null);

  return (
    <div className="flex flex-col h-[100dvh] overflow-hidden">
      {/* Game header */}
      <div className="flex items-center justify-between px-4 py-2 border-b border-border shrink-0">
        <div className="flex items-center">
          <span className="font-mono text-sm font-semibold text-foreground">
            Round{" "}
            <span>{displayRound}</span>
            <span className="text-faint font-normal">/{gameState.maxRounds}</span>
          </span>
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
            disabled={commitPhase !== "idle"}
            className="w-10 h-10 flex items-center justify-center rounded-full bg-surface border border-border text-muted hover:border-danger hover:text-danger hover:bg-danger-dim transition-all disabled:opacity-50"
            title="Give Up"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {/* Lock strip */}
      <LockStrip lockedPositions={gameState.lockedPositions} />

      {/* Board */}
      <div
        ref={boardRef}
        className="flex-1 overflow-y-auto px-4 py-2 flex flex-col gap-2 [-webkit-overflow-scrolling:touch]"
      >
        {gameState.guesses.map((guess, i) => (
          <GuessRow
            key={i}
            guess={guess}
            feedback={gameState.feedbackHistory[i]}
            roundNum={i + 1}
            revealing={revealingIndex === i}
          />
        ))}
      </div>

      {/* Commit animation — phased dramatic wait */}
      {isCommitting && <CommitAnimation confirmed={txConfirmed} />}

      {/* Proof status */}
      {commitPhase === "idle" && <ProofStatus status={proofStatus} />}

      {/* Input area — digit entry allowed during committing, submit blocked */}
      {!gameState.gameOver && (
        <>
          <div
            className={cn(
              "px-4 py-3 border-t border-border shrink-0",
              shaking && "animate-shake",
            )}
          >
            <div className="flex justify-center gap-3">
              {currentInput.map((val, i) => (
                <DigitSlot
                  key={i}
                  value={val}
                  isActive={i === activeSlot && !gameState.lockedPositions[i] && !isRevealing}
                  isLocked={gameState.lockedPositions[i]}
                  onClick={() => {
                    if (!gameState.lockedPositions[i] && !isRevealing) {
                      playSFX("tap");
                      setActiveSlot(i);
                    }
                  }}
                />
              ))}
            </div>
          </div>

          {/* Numpad — digits always available, submit blocked during commit/reveal */}
          <NumberPad
            onDigit={handleDigitInput}
            onDelete={handleDelete}
            onSubmit={handleSubmit}
            canSubmit={allFilled && commitPhase === "idle"}
          />
        </>
      )}
    </div>
  );
}
