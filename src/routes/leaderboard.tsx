import { useState } from "react";
import { Trophy } from "lucide-react";
import { cn } from "@/lib/utils";

type TabKey = "winRate" | "fewestGuesses" | "mostEarned";

const TABS: { key: TabKey; label: string }[] = [
  { key: "winRate", label: "Win Rate" },
  { key: "fewestGuesses", label: "Avg Guesses" },
  { key: "mostEarned", label: "PHANTOM" },
];

interface LeaderboardEntry {
  rank: number;
  address: string;
  value: string;
  games: number;
}

const MOCK_DATA: Record<TabKey, LeaderboardEntry[]> = {
  winRate: [
    { rank: 1, address: "GCXK...7R4Q", value: "92%", games: 48 },
    { rank: 2, address: "GBNE...PL3T", value: "88%", games: 64 },
    { rank: 3, address: "GDJF...9KWM", value: "85%", games: 31 },
    { rank: 4, address: "GATP...H2VN", value: "81%", games: 72 },
    { rank: 5, address: "GCMR...XQ8L", value: "79%", games: 55 },
    { rank: 6, address: "GBYL...4F7D", value: "76%", games: 40 },
    { rank: 7, address: "GDWR...M3KP", value: "74%", games: 29 },
    { rank: 8, address: "GAKN...8TJC", value: "71%", games: 83 },
  ],
  fewestGuesses: [
    { rank: 1, address: "GBNE...PL3T", value: "3.2", games: 64 },
    { rank: 2, address: "GCXK...7R4Q", value: "3.5", games: 48 },
    { rank: 3, address: "GATP...H2VN", value: "3.8", games: 72 },
    { rank: 4, address: "GDJF...9KWM", value: "4.1", games: 31 },
    { rank: 5, address: "GCMR...XQ8L", value: "4.3", games: 55 },
    { rank: 6, address: "GDWR...M3KP", value: "4.5", games: 29 },
    { rank: 7, address: "GBYL...4F7D", value: "4.7", games: 40 },
    { rank: 8, address: "GAKN...8TJC", value: "4.9", games: 83 },
  ],
  mostEarned: [
    { rank: 1, address: "GATP...H2VN", value: "12,480", games: 72 },
    { rank: 2, address: "GAKN...8TJC", value: "9,340", games: 83 },
    { rank: 3, address: "GCMR...XQ8L", value: "7,820", games: 55 },
    { rank: 4, address: "GBNE...PL3T", value: "6,150", games: 64 },
    { rank: 5, address: "GCXK...7R4Q", value: "5,400", games: 48 },
    { rank: 6, address: "GBYL...4F7D", value: "3,900", games: 40 },
    { rank: 7, address: "GDJF...9KWM", value: "2,710", games: 31 },
    { rank: 8, address: "GDWR...M3KP", value: "1,580", games: 29 },
  ],
};

const VALUE_LABELS: Record<TabKey, string> = {
  winRate: "Win %",
  fewestGuesses: "Avg",
  mostEarned: "Earned",
};

export default function LeaderboardPage() {
  const [activeTab, setActiveTab] = useState<TabKey>("winRate");
  const entries = MOCK_DATA[activeTab];

  return (
    <div className="flex flex-col min-h-[calc(100dvh-52px-56px)] px-4 py-6 max-w-[480px] mx-auto w-full">
      {/* Header */}
      <div className="flex items-center gap-3 mb-5">
        <div className="w-10 h-10 rounded-full bg-primary-dim border border-primary/25 flex items-center justify-center">
          <Trophy size={18} className="text-primary" />
        </div>
        <div>
          <h2 className="font-mono text-xl font-bold text-foreground">
            Leaderboard
          </h2>
          <p className="font-mono text-xs text-muted">Top players by performance</p>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-1 p-1 bg-surface border border-border rounded-lg mb-4">
        {TABS.map(({ key, label }) => (
          <button
            key={key}
            type="button"
            onClick={() => setActiveTab(key)}
            className={cn(
              "flex-1 py-2 px-2 rounded-md font-mono text-xs font-semibold transition-all",
              "select-none [-webkit-tap-highlight-color:transparent]",
              activeTab === key
                ? "bg-primary-dim text-primary"
                : "text-muted hover:text-foreground",
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Table header */}
      <div className="grid grid-cols-[2rem_1fr_4rem_3.5rem] gap-2 px-3 py-2 text-xs font-mono font-semibold text-faint uppercase tracking-[0.06em]">
        <span>#</span>
        <span>Player</span>
        <span className="text-right">{VALUE_LABELS[activeTab]}</span>
        <span className="text-right">Games</span>
      </div>

      {/* Entries */}
      <div className="flex flex-col gap-1">
        {entries.map((entry) => (
          <div
            key={entry.rank}
            className={cn(
              "grid grid-cols-[2rem_1fr_4rem_3.5rem] gap-2 items-center px-3 py-3 rounded-[10px] border transition-colors",
              entry.rank <= 3
                ? "bg-surface border-border"
                : "bg-transparent border-transparent",
            )}
          >
            <span
              className={cn(
                "font-mono text-sm font-bold",
                entry.rank === 1 && "text-echo",
                entry.rank === 2 && "text-foreground",
                entry.rank === 3 && "text-muted-foreground",
                entry.rank > 3 && "text-faint",
              )}
            >
              {entry.rank}
            </span>
            <span className="font-mono text-sm text-foreground truncate">
              {entry.address}
            </span>
            <span className="font-mono text-sm font-semibold text-primary text-right tabular-nums">
              {entry.value}
            </span>
            <span className="font-mono text-xs text-muted text-right tabular-nums">
              {entry.games}
            </span>
          </div>
        ))}
      </div>

      {/* Stub marker */}
      <div className="mt-auto pt-4">
        <div className="w-full p-2 px-3 bg-[rgba(240,200,74,0.06)] border border-dashed border-[rgba(240,200,74,0.25)] rounded-[10px] flex flex-col gap-0.5 items-start">
          <span className="text-sm">&#9889;</span>
          <span className="font-mono text-xs font-semibold text-echo">
            STUB: Mock Data
          </span>
          <span className="text-xs text-faint">
            Will be populated from Soroban contract events via Cloudflare KV
          </span>
        </div>
      </div>
    </div>
  );
}
