import { cn } from "@/lib/utils";

interface FeedbackPegProps {
  type: "seal" | "echo" | "miss";
  className?: string;
}

export default function FeedbackPeg({ type, className }: FeedbackPegProps) {
  return (
    <div
      className={cn(
        "w-3 h-3 rounded-full",
        type === "seal" && "bg-seal shadow-[0_0_6px_var(--color-primary-glow)]",
        type === "echo" && "bg-echo",
        type === "miss" && "bg-miss",
        className,
      )}
    />
  );
}
