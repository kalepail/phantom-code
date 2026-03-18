import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center rounded-full px-2.5 py-0.5 font-mono text-xs font-semibold transition-colors",
  {
    variants: {
      variant: {
        default: "bg-surface border border-border text-muted",
        primary: "bg-primary-dim border border-primary/20 text-primary",
        seal: "bg-primary-dim border border-primary/25 text-seal",
        echo: "bg-[rgba(240,200,74,0.15)] border border-echo/25 text-echo",
        danger: "bg-danger-dim border border-danger/25 text-danger",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <div className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}

export { Badge, badgeVariants };
