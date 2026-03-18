import { Link } from "@tanstack/react-router";
import WalletButton from "@/components/wallet/WalletButton";
import SessionKeyBadge from "@/components/wallet/SessionKeyBadge";
import { useWallet } from "@/hooks/useWallet";

interface HeaderProps {
  balance: number | null;
  airdropping?: boolean;
}

export default function Header({ balance, airdropping }: HeaderProps) {
  const {
    state,
    sessionKeyStatus,
    sessionKeyRemainingDays,
    enableSessionKey,
    refreshSessionKey,
  } = useWallet();

  return (
    <header className="sticky top-0 z-40 flex items-center justify-between px-4 py-2 border-b border-border bg-background/80 backdrop-blur-sm">
      <Link to="/" className="flex items-center gap-2">
        <svg
          className="w-7 h-7 text-primary animate-pulse-glow"
          viewBox="0 0 48 48"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
        >
          <rect
            x="4"
            y="8"
            width="40"
            height="32"
            rx="4"
            stroke="currentColor"
            strokeWidth="2"
          />
          <circle
            cx="24"
            cy="24"
            r="8"
            stroke="currentColor"
            strokeWidth="2"
            strokeDasharray="4 3"
          />
          <path
            d="M16 24h-4M36 24h-4M24 16v-4M24 32v4"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <circle cx="24" cy="24" r="2" fill="currentColor" />
        </svg>
        <span className="font-mono font-bold text-sm text-foreground">
          Phantom<span className="text-primary">Code</span>
        </span>
      </Link>
      <div className="flex items-center gap-3">
        {state.connected && (
          <SessionKeyBadge
            status={sessionKeyStatus}
            remainingDays={sessionKeyRemainingDays}
            onEnable={enableSessionKey}
            onRefresh={refreshSessionKey}
          />
        )}
        <WalletButton balance={balance} airdropping={airdropping} />
      </div>
    </header>
  );
}
