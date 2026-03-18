import { Shield } from "lucide-react";

interface VaultHealthProps {
  reserves?: number;
}

export default function VaultHealth({ reserves = 50000 }: VaultHealthProps) {
  return (
    <div className="w-full flex items-center justify-between px-3 py-2 bg-surface border border-border rounded-[10px]">
      <div className="flex items-center gap-2">
        <Shield size={14} className="text-muted" />
        <span className="font-mono text-xs text-muted uppercase tracking-[0.08em]">
          Vault Reserve
        </span>
      </div>
      <span className="font-mono text-xs font-semibold text-muted tabular-nums">
        {reserves.toLocaleString()} PHANTOM
      </span>
    </div>
  );
}
