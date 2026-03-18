import { useState, useRef, useEffect, useCallback } from "react";
import { Wallet, Loader2, LogOut, Copy, Check, ChevronDown, Key, Trash2 } from "lucide-react";
import { formatBalance } from "@/lib/utils";
import { useWallet } from "@/hooks/useWallet";
import { useConfig } from "@/hooks/useConfig";
import { useToast } from "@/components/ui/toast";

function truncateAddress(addr: string) {
  return `${addr.slice(0, 4)}...${addr.slice(-4)}`;
}

function friendlyError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes("not allowed") || msg.includes("NotAllowedError")) {
    return "Passkey request was cancelled or denied";
  }
  if (msg.includes("not supported") || msg.includes("NotSupportedError")) {
    return "Passkeys are not supported on this device";
  }
  if (msg.includes("timed out") || msg.includes("AbortError")) {
    return "Passkey request timed out";
  }
  if (msg.includes("no credentials") || msg.includes("No credential")) {
    return "No passkey found — try Sign Up first";
  }
  if (msg.includes("network") || msg.includes("fetch")) {
    return "Network error — check your connection";
  }
  if (msg.includes("not initialized") || msg.includes("Kit not")) {
    return "Wallet not ready — try refreshing the page";
  }
  return msg || "Something went wrong";
}

interface WalletButtonProps {
  balance?: number | null;
  airdropping?: boolean;
}

export default function WalletButton({ balance, airdropping }: WalletButtonProps) {
  const {
    state,
    loading,
    error,
    create,
    connect,
    disconnect,
    sessionKeyStatus,
    enableSessionKey,
    disableSessionKey,
  } = useWallet();
  const { config, loading: configLoading } = useConfig();
  const { showToast } = useToast();
  const [menuOpen, setMenuOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const walletReady =
    !!config &&
    !!config.accountWasmHash &&
    !!config.webauthnVerifierAddress;

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const copyAddress = async () => {
    if (state.address) {
      await navigator.clipboard.writeText(state.address);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  // Show errors via toast
  useEffect(() => {
    if (error) {
      showToast(friendlyError(error), { variant: "error" });
    }
  }, [error, showToast]);

  const handleCreate = useCallback(async () => {
    try {
      await create();
      showToast("Wallet created!");
    } catch (e) {
      showToast(friendlyError(e), { variant: "error" });
    }
  }, [create, showToast]);

  const handleConnect = useCallback(async () => {
    try {
      await connect();
      showToast("Signed in!");
    } catch (e) {
      showToast(friendlyError(e), { variant: "error" });
    }
  }, [connect, showToast]);

  if (!state.connected) {
    const notReady = !walletReady && !configLoading;
    return (
      <div className="flex items-center gap-1.5">
        <button
          onClick={handleCreate}
          disabled={loading || notReady}
          title={notReady ? "Wallet not configured" : "Create a new passkey wallet"}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold font-mono border border-border bg-surface text-muted transition hover:text-foreground hover:border-primary/30 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {loading ? <Loader2 size={12} className="animate-spin" /> : <Wallet size={12} />}
          Sign Up
        </button>
        <button
          onClick={handleConnect}
          disabled={loading || notReady}
          title={notReady ? "Wallet not configured" : "Sign in with existing passkey"}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold font-mono bg-primary text-background transition hover:bg-primary/90 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {loading ? <Loader2 size={12} className="animate-spin" /> : <Wallet size={12} />}
          Sign In
        </button>
      </div>
    );
  }

  return (
    <div className="relative flex items-center gap-1.5" ref={menuRef}>
      {(balance != null || airdropping) && (
        <div className="flex items-center gap-2 px-3 py-1 rounded-full bg-primary-dim border border-primary/20">
          {airdropping && (balance == null || balance === 0) ? (
            <Loader2 size={12} className="animate-spin text-primary" />
          ) : (
            <span className="font-mono text-xs font-semibold text-primary tabular-nums">
              {formatBalance(balance ?? 0)} P
            </span>
          )}
        </div>
      )}
      <button
        onClick={() => setMenuOpen(!menuOpen)}
        className="flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold font-mono border border-border bg-surface text-foreground transition hover:border-primary/30"
      >
        <span className="relative flex h-2 w-2">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-green-400 opacity-50" />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-green-400" />
        </span>
        <span className="tabular-nums">{truncateAddress(state.address!)}</span>
        <ChevronDown
          size={12}
          className={`text-muted transition-transform ${menuOpen ? "rotate-180" : ""}`}
        />
      </button>

      {menuOpen && (
        <div className="absolute right-0 top-full z-50 mt-2 w-56 overflow-hidden rounded-xl border border-border bg-background shadow-lg">
          <div className="border-b border-border p-3">
            <p className="text-[10px] uppercase tracking-widest text-muted mb-1">
              Passkey Wallet
            </p>
            <p className="font-mono text-xs text-foreground break-all">
              {state.address}
            </p>
          </div>
          <div className="p-1.5">
            <button
              onClick={copyAddress}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs text-muted transition hover:bg-surface hover:text-foreground"
            >
              {copied ? <Check size={12} className="text-green-400" /> : <Copy size={12} />}
              {copied ? "Copied!" : "Copy Address"}
            </button>
            {sessionKeyStatus === "none" && (
              <button
                onClick={async () => {
                  try {
                    await enableSessionKey();
                    showToast("Session key enabled!");
                    setMenuOpen(false);
                  } catch (e) {
                    const msg = e instanceof Error ? e.message : String(e);
                    if (!msg.includes("cancelled") && !msg.includes("NotAllowedError")) {
                      showToast("Failed to enable session key", { variant: "error" });
                    }
                  }
                }}
                className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs text-muted transition hover:bg-surface hover:text-foreground"
              >
                <Key size={12} />
                Enable Quick Sign
              </button>
            )}
            {(sessionKeyStatus === "active" || sessionKeyStatus === "expired") && (
              <button
                onClick={async () => {
                  try {
                    await disableSessionKey();
                    showToast("Session key removed");
                    setMenuOpen(false);
                  } catch {
                    showToast("Failed to remove session key", { variant: "error" });
                  }
                }}
                className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs text-muted transition hover:bg-surface hover:text-foreground"
              >
                <Trash2 size={12} />
                Remove Session Key
              </button>
            )}
            <button
              onClick={() => {
                disconnect();
                setMenuOpen(false);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs text-red-400 transition hover:bg-red-500/10"
            >
              <LogOut size={12} />
              Disconnect
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
