import { Outlet, useRouterState } from "@tanstack/react-router";
import { cn } from "@/lib/utils";
import { useAudio } from "@/hooks/useAudio";
import Header from "@/components/layout/Header";
import BottomNav from "@/components/layout/BottomNav";
import SeoHead from "@/components/layout/SeoHead";
import { useGameContext } from "@/lib/game-context";

export default function RootLayout() {
  const { displayBalance, airdropping } = useGameContext();
  const { initAudio } = useAudio();
  const routerState = useRouterState();
  const isPlayScreen = routerState.location.pathname.startsWith("/play/");
  const isResultsScreen = routerState.location.pathname.startsWith("/results/");
  const isFocusScreen = isPlayScreen || isResultsScreen;

  return (
    <div
      className="h-[100dvh] flex flex-col"
      onPointerDownCapture={initAudio}
      onKeyDownCapture={initAudio}
    >
      <SeoHead pathname={routerState.location.pathname} />
      {!isFocusScreen && <Header balance={displayBalance} airdropping={airdropping} />}
      <main className={cn("flex-1", isPlayScreen ? "min-h-0 overflow-hidden" : "overflow-y-auto")}>
        <Outlet />
      </main>
      {!isFocusScreen && <BottomNav />}
    </div>
  );
}
