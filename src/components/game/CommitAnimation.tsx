import { Bolt, Clock3, LockKeyhole, Radar, Sparkles, Waves } from "lucide-react";
import { cn } from "@/lib/utils";

type RoundFlowStage =
  | "idle"
  | "signingCommit"
  | "commitSubmitted"
  | "waitingLedger"
  | "resolving"
  | "entropySealed"
  | "revealing";

interface CommitAnimationProps {
  stage: Exclude<RoundFlowStage, "idle" | "revealing">;
  round: number;
  commitTxHash?: string;
  resolveTxHash?: string;
}

const STAGES = [
  {
    key: "signingCommit",
    label: "Commit tx",
    detail: "Authorizing the guess and shipping it into consensus.",
    icon: LockKeyhole,
  },
  {
    key: "commitSubmitted",
    label: "Commit sealed",
    detail: "Guess hash accepted. The board is now locked for this round.",
    icon: Sparkles,
  },
  {
    key: "waitingLedger",
    label: "Next ledger",
    detail: "Waiting for the next ledger boundary before entropy can be resolved.",
    icon: Clock3,
  },
  {
    key: "resolving",
    label: "Resolve tx",
    detail: "Service resolver is generating and sealing fresh on-chain entropy.",
    icon: Waves,
  },
  {
    key: "entropySealed",
    label: "Entropy ready",
    detail: "Round entropy is sealed. Preparing the reveal sequence now.",
    icon: Bolt,
  },
] as const;

export default function CommitAnimation({
  stage,
  round,
  commitTxHash,
  resolveTxHash,
}: CommitAnimationProps) {
  const stageIndex = STAGES.findIndex((entry) => entry.key === stage);
  const current = STAGES[stageIndex];
  const CurrentIcon = current.icon;

  return (
    <div className="mx-4 mb-3 overflow-hidden rounded-[18px] border border-primary/20 bg-[radial-gradient(circle_at_top,rgba(74,240,192,0.16),rgba(4,12,18,0.92)_58%)] px-4 py-4 text-foreground shadow-[0_20px_50px_rgba(0,0,0,0.28)] animate-fade-in">
      <div className="pointer-events-none absolute" />

      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.24em] text-primary/80">
            Round {round} pipeline
          </div>
          <div className="mt-1 flex items-center gap-2">
            <div className="flex h-10 w-10 items-center justify-center rounded-full border border-primary/25 bg-primary-dim text-primary shadow-[0_0_18px_rgba(74,240,192,0.15)]">
              <CurrentIcon
                size={17}
                className={cn(stage !== "entropySealed" && "animate-stage-beacon")}
              />
            </div>
            <div>
              <div className="font-mono text-sm font-semibold text-foreground">{current.label}</div>
              <div className="text-xs text-muted">{current.detail}</div>
            </div>
          </div>
        </div>

        <div className="rounded-full border border-primary/15 bg-background/40 px-2.5 py-1 font-mono text-[11px] uppercase tracking-[0.18em] text-primary">
          ~20s flow
        </div>
      </div>

      <div className="mt-4 grid grid-cols-5 gap-2">
        {STAGES.map((entry, index) => {
          const done = index < stageIndex;
          const active = index === stageIndex;
          return (
            <div key={entry.key} className="flex flex-col gap-2">
              <div
                className={cn(
                  "h-1.5 rounded-full transition-all duration-500",
                  done && "bg-primary/60",
                  active && "bg-primary shadow-[0_0_16px_rgba(74,240,192,0.3)]",
                  !done && !active && "bg-border/70",
                )}
              />
              <div className="min-h-[34px] text-[10px] uppercase tracking-[0.14em] text-faint">
                {entry.label}
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-4 grid gap-2 md:grid-cols-2">
        <PipelineMeta
          label="Commit tx"
          value={commitTxHash ? compactHash(commitTxHash) : "Awaiting hash"}
          ready={Boolean(commitTxHash)}
        />
        <PipelineMeta
          label="Resolve tx"
          value={resolveTxHash ? compactHash(resolveTxHash) : "Pending resolver"}
          ready={Boolean(resolveTxHash)}
        />
      </div>

      <div className="mt-3 flex items-center gap-2 rounded-[12px] border border-primary/10 bg-background/35 px-3 py-2 text-xs text-muted">
        <Radar size={14} className="text-primary/80" />
        Commit and resolve are separate transactions. The reveal only starts after the resolver tx
        confirms.
      </div>
    </div>
  );
}

function PipelineMeta({ label, value, ready }: { label: string; value: string; ready: boolean }) {
  return (
    <div className="rounded-[12px] border border-border/70 bg-background/45 px-3 py-2">
      <div className="font-mono text-[10px] uppercase tracking-[0.16em] text-faint">{label}</div>
      <div className={cn("mt-1 font-mono text-xs", ready ? "text-primary" : "text-muted")}>
        {value}
      </div>
    </div>
  );
}

function compactHash(hash: string): string {
  if (hash.length <= 18) return hash;
  return `${hash.slice(0, 8)}…${hash.slice(-8)}`;
}
