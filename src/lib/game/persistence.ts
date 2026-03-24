import type { GameState } from "@/hooks/useGame";
import type { TierKey } from "./types";

const STORAGE_KEY = "phantom-code:games:v1";

export interface PersistedGameState {
  version: 1;
  owner: string | null;
  savedAt: number;
  gameId: string;
  tier: TierKey;
  currentRound: number;
  maxRounds: number;
  gameOver: boolean;
  won: boolean;
  guesses: number[][];
  roundEntropies: string[];
  pendingGuess: number[] | null;
  pendingRoundIndex: number | null;
  onChainGameId: string;
}

type PersistedGameMap = Record<string, PersistedGameState>;

function canUseStorage(): boolean {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
}

function readPersistedGames(): PersistedGameMap {
  if (!canUseStorage()) return {};

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as PersistedGameMap;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writePersistedGames(games: PersistedGameMap): void {
  if (!canUseStorage()) return;
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(games));
}

export function savePersistedGame(owner: string | null, state: GameState): void {
  if (state.onChainGameId == null) return;

  const games = readPersistedGames();
  games[state.gameId] = {
    version: 1,
    owner,
    savedAt: Date.now(),
    gameId: state.gameId,
    tier: state.tier,
    currentRound: state.currentRound,
    maxRounds: state.maxRounds,
    gameOver: state.gameOver,
    won: state.won,
    guesses: state.guesses.map((guess) => [...guess]),
    roundEntropies: (state.roundEntropies ?? []).map((entropy) => entropy.toString()),
    pendingGuess: state.pendingGuess ? [...state.pendingGuess] : null,
    pendingRoundIndex: state.pendingRoundIndex ?? null,
    onChainGameId: state.onChainGameId.toString(),
  };
  writePersistedGames(games);
}

export function loadPersistedGame(gameId: string): PersistedGameState | null {
  const games = readPersistedGames();
  return games[gameId] ?? null;
}

export function removePersistedGame(gameId: string): void {
  const games = readPersistedGames();
  if (!games[gameId]) return;
  delete games[gameId];
  writePersistedGames(games);
}
