import { Link, useRouterState } from "@tanstack/react-router";
import { Home, Gamepad2, Trophy, User } from "lucide-react";
import { cn } from "@/lib/utils";

const navItems = [
  { to: "/" as const, label: "Home", icon: Home },
  { to: "/how-to-play" as const, label: "Rules", icon: Gamepad2 },
  { to: "/leaderboard" as const, label: "Ranks", icon: Trophy },
  { to: "/profile" as const, label: "Profile", icon: User },
];

export default function BottomNav() {
  const routerState = useRouterState();
  const currentPath = routerState.location.pathname;

  // Hide bottom nav during active game
  if (currentPath.startsWith("/play/")) return null;

  return (
    <nav className="fixed bottom-0 left-0 right-0 z-40 border-t border-border bg-background/90 backdrop-blur-sm safe-bottom">
      <div className="flex items-center justify-around max-w-md mx-auto px-2 py-1">
        {navItems.map(({ to, label, icon: Icon }) => {
          const isActive = currentPath === to;
          return (
            <Link
              key={to}
              to={to}
              className={cn(
                "relative flex flex-col items-center gap-0.5 px-3 py-2 rounded-lg transition-colors text-[10px] font-mono",
                isActive
                  ? "text-primary"
                  : "text-muted hover:text-foreground",
              )}
            >
              <Icon size={20} strokeWidth={isActive ? 2.5 : 1.5} />
              <span>{label}</span>
              {isActive && (
                <div className="absolute -bottom-1 left-1/2 -translate-x-1/2 w-8 h-0.5 bg-primary rounded-full" />
              )}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
