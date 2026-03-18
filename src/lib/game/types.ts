/** A single digit 0-9 */
export type Digit = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

/** A 4-digit code */
export type Code = [Digit, Digit, Digit, Digit];

/** Tier identifier */
export type TierKey = "novice" | "standard" | "expert";

/** Configuration for a difficulty tier */
export interface TierConfig {
  wager: number;
  multiplier: number;
  maxRounds: number;
  label: string;
}

/** Per-position feedback result */
export interface FeedbackResult {
  seals: [boolean, boolean, boolean, boolean];
  echoes: [boolean, boolean, boolean, boolean];
  sealCount: number;
  echoCount: number;
}

/** Result returned from submitting a guess */
export interface GuessResult {
  feedback: FeedbackResult;
  round: number;
  gameOver: boolean;
  won: boolean;
  phantomCode: number[] | null;
  lockedPositions: boolean[];
}

/** Payout information */
export interface PayoutInfo {
  wager: number;
  basePayout: number;
  unusedGuesses: number;
  speedBonusPct: number;
  finalPayout: number;
  netProfit: number;
  multiplier: number;
  maxRounds: number;
}

/** Serializable game state for storage/transfer */
export interface GameSnapshot {
  tier: TierKey;
  gameId: string;
  currentRound: number;
  maxRounds: number;
  gameOver: boolean;
  won: boolean;
  guesses: number[][];
  feedbackHistory: FeedbackResult[];
  lockedPositions: boolean[];
  phantomCode: number[];
}
