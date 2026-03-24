import { Key, Loader2, RefreshCw } from "lucide-react";
import { useToast } from "@/components/ui/toast";
import type { SessionKeyStatus } from "@/hooks/useSessionKey";

interface SessionKeyBadgeProps {
  status: SessionKeyStatus;
  remainingDays: number | null;
  onEnable: () => Promise<void>;
  onRefresh: () => Promise<void>;
}

export default function SessionKeyBadge({
  status,
  remainingDays,
  onEnable,
  onRefresh,
}: SessionKeyBadgeProps) {
  const { showToast } = useToast();

  if (status === "loading") {
    return (
      <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-mono border border-border bg-surface text-muted">
        <Loader2 size={10} className="animate-spin" />
        <span>Session</span>
      </div>
    );
  }

  if (status === "none") {
    return (
      <button
        onClick={async () => {
          try {
            await onEnable();
            showToast("Session key enabled — no more popups!");
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            console.error("Failed to enable session key:", e);
            if (!msg.includes("cancelled") && !msg.includes("NotAllowedError")) {
              showToast(`Failed to enable session key: ${msg}`, { variant: "error" });
            }
          }
        }}
        className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-mono border border-border bg-surface text-muted transition hover:text-foreground hover:border-primary/30"
        title="Enable quick signing — no passkey popups during games"
      >
        <Key size={10} />
        <span>Quick Sign</span>
      </button>
    );
  }

  if (status === "expired") {
    return (
      <button
        onClick={async () => {
          try {
            await onRefresh();
            showToast("Session key refreshed!");
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            console.error("Failed to refresh session key:", e);
            if (msg === "RULE_REMOVED") {
              showToast("Session key expired — enable a new one", {
                variant: "error",
              });
            } else if (!msg.includes("cancelled") && !msg.includes("NotAllowedError")) {
              showToast(`Failed to refresh session key: ${msg}`, { variant: "error" });
            }
          }
        }}
        className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-mono border border-amber-500/30 bg-amber-500/10 text-amber-400 transition hover:bg-amber-500/20"
        title="Session key expired — click to refresh"
      >
        <span className="relative flex h-2 w-2">
          <span className="relative inline-flex h-2 w-2 rounded-full bg-amber-400" />
        </span>
        <span>Expired</span>
        <RefreshCw size={10} />
      </button>
    );
  }

  // status === "active"
  return (
    <div
      className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-mono border border-green-500/20 bg-green-500/10 text-green-400"
      title={`Session key active — ${remainingDays ?? "?"} days remaining`}
    >
      <span className="relative flex h-2 w-2">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-green-400 opacity-40" />
        <span className="relative inline-flex h-2 w-2 rounded-full bg-green-400" />
      </span>
      <span>Session</span>
      {remainingDays != null && <span className="text-green-400/70">{remainingDays}d</span>}
    </div>
  );
}
