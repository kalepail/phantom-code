import { createRouter, createRootRoute, createRoute } from "@tanstack/react-router";
import RootLayout from "./routes/__root";
import LobbyPage from "./routes/index";
import PlayPage from "./routes/play.$gameId";
import ResultsPage from "./routes/results.$gameId";
import HowToPlayPage from "./routes/how-to-play";
import LeaderboardPage from "./routes/leaderboard";
import ProfilePage from "./routes/profile";

// Root route
const rootRoute = createRootRoute({
  component: RootLayout,
});

// Child routes
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: LobbyPage,
});

const playRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/play/$gameId",
  component: PlayPage,
});

const resultsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/results/$gameId",
  component: ResultsPage,
});

const howToPlayRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/how-to-play",
  component: HowToPlayPage,
});

const leaderboardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/leaderboard",
  component: LeaderboardPage,
});

const profileRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/profile",
  component: ProfilePage,
});

// Build route tree
const routeTree = rootRoute.addChildren([
  indexRoute,
  playRoute,
  resultsRoute,
  howToPlayRoute,
  leaderboardRoute,
  profileRoute,
]);

// Create router
export const router = createRouter({
  routeTree,
  defaultPreload: "intent",
});

// Type registration
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
