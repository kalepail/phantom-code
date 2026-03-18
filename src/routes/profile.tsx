import { User } from "lucide-react";
import { cn } from "@/lib/utils";
import { useGameContext } from "@/lib/game-context";
import { useWallet } from "@/hooks/useWallet";
import { usePlayerStats } from "@/hooks/useContract";
import { fromStroops } from "@/lib/stellar/contract";
import { formatBalance } from "@/lib/utils";

export default function ProfilePage() {
  const { displayBalance } = useGameContext();
  const { state: walletState } = useWallet();
  const { data: stats, isLoading } = usePlayerStats();

  const gamesPlayed = stats?.gamesPlayed ?? 0;
  const wins = stats?.wins ?? 0;
  const winRate = gamesPlayed > 0 ? Math.round((wins / gamesPlayed) * 100) : 0;
  const totalWagered = stats ? fromStroops(stats.totalWagered) : 0;
  const totalEarned = stats ? fromStroops(stats.totalEarned) : 0;
  const netProfit = totalEarned - totalWagered;

  return (
    <div className="flex flex-col min-h-[calc(100dvh-52px-56px)] px-4 py-6 max-w-[480px] mx-auto w-full">
      {/* Header */}
      <div className="flex items-center gap-3 mb-5">
        <div className="w-10 h-10 rounded-full bg-primary-dim border border-primary/25 flex items-center justify-center">
          <User size={18} className="text-primary" />
        </div>
        <div>
          <h2 className="font-mono text-xl font-bold text-foreground">
            Profile
          </h2>
          <p className="font-mono text-xs text-muted truncate">
            {walletState.connected && walletState.address
              ? `${walletState.address.slice(0, 6)}...${walletState.address.slice(-4)}`
              : "Not connected"}
          </p>
        </div>
      </div>

      {/* Balance card */}
      <div className="w-full flex items-center justify-between px-4 py-3 bg-surface border border-border rounded-[10px] mb-4">
        <span className="font-mono text-xs text-muted uppercase tracking-[0.08em]">
          PHANTOM Balance
        </span>
        <span className="font-mono text-lg font-bold text-primary tabular-nums">
          {displayBalance != null ? formatBalance(displayBalance) : "\u2014"}
        </span>
      </div>

      {walletState.connected && isLoading ? (
        <div className="flex-1 flex items-center justify-center">
          <span className="font-mono text-xs text-muted">Loading stats...</span>
        </div>
      ) : walletState.connected ? (
        <>
          {/* Overview stats */}
          <div className="grid grid-cols-2 gap-2 mb-4">
            <StatCard label="Games Played" value={String(gamesPlayed)} />
            <StatCard label="Win Rate" value={`${winRate}%`} highlight />
            <StatCard label="Wins" value={String(wins)} />
            <StatCard
              label="Net Profit"
              value={`${netProfit >= 0 ? "+" : ""}${formatBalance(netProfit)}`}
              highlight
            />
          </div>

          {/* Earned / Wagered */}
          <div className="flex gap-2 mb-5">
            <div className="flex-1 flex flex-col items-center gap-0.5 p-3 bg-surface border border-border rounded-[10px]">
              <span className="font-mono text-lg font-bold text-profit tabular-nums">
                +{formatBalance(totalEarned)}
              </span>
              <span className="font-mono text-xs text-muted uppercase tracking-[0.06em]">
                Earned
              </span>
            </div>
            <div className="flex-1 flex flex-col items-center gap-0.5 p-3 bg-surface border border-border rounded-[10px]">
              <span className="font-mono text-lg font-bold text-loss tabular-nums">
                -{formatBalance(totalWagered)}
              </span>
              <span className="font-mono text-xs text-muted uppercase tracking-[0.06em]">
                Wagered
              </span>
            </div>
          </div>

          {/* Signup bonus status */}
          {stats && (
            <div className="w-full px-4 py-3 bg-surface border border-border rounded-[10px] mb-5">
              <div className="flex items-center justify-between">
                <span className="font-mono text-xs text-muted uppercase tracking-[0.06em]">
                  Signup Bonus
                </span>
                <span
                  className={cn(
                    "font-mono text-xs font-semibold",
                    stats.signupClaimed ? "text-profit" : "text-echo",
                  )}
                >
                  {stats.signupClaimed ? "Claimed" : "Available"}
                </span>
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="mt-auto">
          <div className="w-full p-2 px-3 bg-[rgba(240,200,74,0.06)] border border-dashed border-[rgba(240,200,74,0.25)] rounded-[10px] flex flex-col gap-0.5 items-start">
            <span className="font-mono text-xs font-semibold text-echo">
              Connect Wallet
            </span>
            <span className="text-xs text-faint">
              Connect your passkey wallet to view on-chain stats
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

function StatCard({
  label,
  value,
  highlight,
}: {
  label: string;
  value: string;
  highlight?: boolean;
}) {
  return (
    <div className="flex flex-col items-center gap-0.5 p-3 bg-surface border border-border rounded-[10px]">
      <span
        className={cn(
          "font-mono text-lg font-bold tabular-nums",
          highlight ? "text-primary" : "text-foreground",
        )}
      >
        {value}
      </span>
      <span className="font-mono text-xs text-muted uppercase tracking-[0.06em]">
        {label}
      </span>
    </div>
  );
}
