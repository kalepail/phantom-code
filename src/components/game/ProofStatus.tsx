import { cn } from "@/lib/utils";
import type { ProofStage } from "@/lib/proof";

interface ProofStatusProps {
  status: "idle" | "proving" | "settling" | "done" | "error";
  stage?: ProofStage | null;
  stageMessage?: string | null;
  error?: string | null;
}

export default function ProofStatus({
  status,
  stage,
  stageMessage,
  error,
}: ProofStatusProps) {
  if (status === "idle") return null;

  const isError = status === "error";
  const isDone = status === "done" || stage === "done";

  return (
    <div
      className={cn(
        "mx-4 px-3 py-2 rounded-[10px] border animate-fade-in",
        isError
          ? "bg-danger-dim border-danger/25"
          : isDone
            ? "bg-primary-dim border-primary/25"
            : "bg-[rgba(240,200,74,0.06)] border-dashed border-[rgba(240,200,74,0.25)]",
      )}
    >
      <div className="flex items-center gap-2">
        {!isError && !isDone && (
          <span className="inline-block w-3 h-3 border-2 border-echo border-t-transparent rounded-full animate-spin" />
        )}
        {isDone && <span className="text-sm text-primary">&#10003;</span>}
        {isError && <span className="text-sm text-danger">&#10007;</span>}
        <span
          className={cn(
            "font-mono text-xs font-semibold",
            isError ? "text-danger" : isDone ? "text-primary" : "text-echo",
          )}
        >
          {isError && (error || "Proof generation failed")}
          {!isError && stageMessage}
          {!isError && !stageMessage && status === "proving" && "Generating proof..."}
          {!isError && !stageMessage && status === "settling" && "Settling on-chain..."}
          {!isError && !stageMessage && status === "done" && "Proof verified"}
        </span>
      </div>
      {stage && !isError && !isDone && (
        <div className="mt-1 flex gap-1">
          {(["loading", "witnessing", "proving"] as const).map((s) => (
            <div
              key={s}
              className={cn(
                "h-1 flex-1 rounded-full transition-all duration-500",
                stageIndex(stage) >= stageIndex(s)
                  ? "bg-echo"
                  : "bg-border",
              )}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function stageIndex(stage: ProofStage | string): number {
  const order: Record<string, number> = {
    loading: 0,
    compiling: 1,
    witnessing: 1,
    proving: 2,
    done: 3,
  };
  return order[stage] ?? -1;
}
