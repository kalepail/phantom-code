import { useCallback } from "react";
import { Copy } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAudio } from "@/hooks/useAudio";
import { useToast } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import type { FeedbackResult } from "@/lib/game";
import { CODE_LEN } from "@/lib/game";

interface ShareCardProps {
  gameId: string;
  feedbackHistory: FeedbackResult[];
  shareText: string;
  phantomCode: number[];
}

export default function ShareCard({
  gameId,
  feedbackHistory,
  shareText,
  phantomCode,
}: ShareCardProps) {
  const { playSFX } = useAudio();
  const { showToast } = useToast();

  const handleCopy = useCallback(() => {
    try {
      navigator.clipboard.writeText(shareText);
      showToast("Copied to clipboard");
    } catch {
      // Fallback
      const textarea = document.createElement("textarea");
      textarea.value = shareText;
      textarea.style.cssText = "position:fixed;left:-9999px";
      document.body.appendChild(textarea);
      textarea.select();
      try {
        document.execCommand("copy");
        showToast("Copied to clipboard");
      } catch {
        showToast("Could not copy");
      }
      document.body.removeChild(textarea);
    }
    playSFX("tap");
  }, [shareText, playSFX, showToast]);

  return (
    <div className="w-full flex flex-col gap-3">
      {/* Share grid */}
      <div className="p-3 bg-surface border border-border rounded-[10px]">
        <div className="font-mono text-xs text-muted text-center mb-2">
          PhantomCode #{gameId}
        </div>
        <div className="flex flex-col gap-1 items-center">
          {feedbackHistory.map((fb, r) => (
            <div key={r} className="flex gap-1">
              {Array.from({ length: CODE_LEN }).map((_, i) => (
                <div
                  key={i}
                  className={cn(
                    "w-[18px] h-[18px] rounded-[3px]",
                    fb.seals[i]
                      ? "bg-seal"
                      : fb.echoes[i]
                        ? "bg-echo"
                        : "bg-miss",
                  )}
                />
              ))}
            </div>
          ))}
        </div>
      </div>

      <Button variant="secondary" onClick={handleCopy} className="w-full">
        <Copy size={14} />
        Copy Result
      </Button>

      {/* Code reveal */}
      <div className="text-center">
        <span className="font-mono text-xs text-faint uppercase tracking-[0.08em] block mb-2">
          Final Phantom Code
        </span>
        <div className="flex gap-2 justify-center">
          {phantomCode.map((d, i) => (
            <div
              key={i}
              className="w-11 h-12 flex items-center justify-center rounded-[6px] bg-primary-dim border border-primary/30 font-mono text-lg font-bold text-primary"
            >
              {d}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
