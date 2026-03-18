import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "@/components/ui/toast";
import { WalletProvider } from "@/lib/wallet/context";
import { GameProvider } from "@/lib/game-context";
import { router } from "./router";
import "./styles/globals.css";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5,
      retry: 1,
    },
  },
});

function App() {
  return (
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <WalletProvider>
            <GameProvider>
              <RouterProvider router={router} />
            </GameProvider>
          </WalletProvider>
        </ToastProvider>
      </QueryClientProvider>
    </StrictMode>
  );
}

const rootElement = document.getElementById("root")!;
const root = createRoot(rootElement);
root.render(<App />);
