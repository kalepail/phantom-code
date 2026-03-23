import { Outlet, useRouterState } from "@tanstack/react-router";
import Header from "@/components/layout/Header";
import BottomNav from "@/components/layout/BottomNav";
import { useGameContext } from "@/lib/game-context";

export default function RootLayout() {
  const { displayBalance, airdropping } = useGameContext();
  const routerState = useRouterState();
  const isGameScreen = routerState.location.pathname.startsWith("/play/");

  return (
    <div className="h-[100dvh] flex flex-col">
      {!isGameScreen && <Header balance={displayBalance} airdropping={airdropping} />}
      <main className="flex-1 overflow-y-auto">
        <Outlet />
      </main>
      {!isGameScreen && <BottomNav />}
    </div>
  );
}
