import { CODE_LEN, TIERS } from "./constants";
import { computeFeedback } from "./feedback";
import { updateConstraints, type ConstraintState } from "./constraints";
import { deriveCodeFromEntropy } from "./codegen";
import { initBarretenberg, computeGuessHash } from "./seed";
import { calculatePayout } from "./payout";
import type {
  TierKey,
  TierConfig,
  FeedbackResult,
  GuessResult,
  PayoutInfo,
} from "./types";

/**
 * PhantomCode v3 -- Per-Round On-Chain Entropy Engine
 *
 * Each round follows: commit guess hash → receive entropy → derive code → compute feedback.
 * No seeds. Code literally cannot exist before the player commits their guess.
 * ZK proof covers ALL rounds at settlement.
 */
export class PhantomCodeEngine {
  readonly tier: TierKey;
  readonly tierConfig: TierConfig;
  readonly gameId: string;
  readonly maxRounds: number;

  private constraintState: ConstraintState;

  private _guesses: number[][] = [];
  private _feedbackHistory: FeedbackResult[] = [];
  private _guessHashes: Uint8Array[] = [];
  private _roundEntropies: bigint[] = [];
  private _currentRound = 0;
  private _gameOver = false;
  private _won = false;

  /**
   * Private constructor -- use PhantomCodeEngine.create() instead.
   */
  private constructor(tier: TierKey, gameId: string) {
    this.tier = tier;
    this.tierConfig = TIERS[tier] || TIERS.standard;
    this.maxRounds = this.tierConfig.maxRounds;
    this.gameId = gameId;

    // Initialize empty constraint state
    this.constraintState = {
      phantomCode: [0, 0, 0, 0],
      lockedPositions: [false, false, false, false],
      confirmedDigits: new Set(),
      confirmedAbsent: new Set(),
      globallyAbsent: new Set(),
    };
  }

  /**
   * Async factory. Initializes Barretenberg (if needed).
   * No seeds needed -- entropy comes per-round from the chain.
   */
  static async create(tier: TierKey = "standard", gameId: bigint): Promise<PhantomCodeEngine> {
    await initBarretenberg();
    return new PhantomCodeEngine(tier, gameId.toString());
  }

  /** Current round number (0-indexed before first guess, 1+ after) */
  get currentRound(): number {
    return this._currentRound;
  }

  /** Whether the game has ended */
  get gameOver(): boolean {
    return this._gameOver;
  }

  /** Whether the player won */
  get won(): boolean {
    return this._won;
  }

  /** All submitted guesses */
  get guesses(): number[][] {
    return this._guesses;
  }

  /** All feedback history */
  get feedbackHistory(): FeedbackResult[] {
    return this._feedbackHistory;
  }

  /** All guess hashes (for proof generation) */
  get guessHashes(): Uint8Array[] {
    return this._guessHashes;
  }

  /** All round entropies (for proof generation) */
  get roundEntropies(): bigint[] {
    return this._roundEntropies;
  }

  /** Current phantom code (mutable, emergent) */
  get phantomCode(): number[] {
    return [...this.constraintState.phantomCode];
  }

  /** Which positions are currently locked */
  get lockedPositions(): boolean[] {
    return [...this.constraintState.lockedPositions];
  }

  /** Number of sealed positions */
  get sealedCount(): number {
    return this.constraintState.lockedPositions.filter(Boolean).length;
  }

  /** Fraction of positions locked */
  get crystallization(): number {
    return this.sealedCount / CODE_LEN;
  }

  /** Force game over (for give-up) */
  forceGameOver(): void {
    this._gameOver = true;
    this._won = false;
  }

  /**
   * Compute the Poseidon2 hash of a guess (for on-chain commitment).
   * Must be called BEFORE submitting the guess on-chain.
   */
  computeGuessHash(guess: number[]): Uint8Array {
    return computeGuessHash(guess).bytes;
  }

  /**
   * Process a round after receiving on-chain entropy.
   * Called AFTER the submit_guess transaction confirms and returns entropy.
   *
   * 1. Derives code from entropy + current constraints
   * 2. Computes feedback
   * 3. Updates constraints
   * 4. Checks win/loss
   */
  processRound(guess: number[], entropy: bigint): GuessResult | null {
    if (this._gameOver) return null;
    if (guess.length !== CODE_LEN) return null;
    for (const d of guess) {
      if (d < 0 || d >= 10) return null;
    }

    // Step 1: Derive code from entropy + constraints
    const code = deriveCodeFromEntropy(entropy, this.constraintState);
    this.constraintState.phantomCode = code;

    // Step 2: Compute feedback
    const feedback = computeFeedback(guess, code);

    // Step 3: Update constraints
    updateConstraints(this.constraintState, guess, feedback);

    // Store history
    const guessHashResult = computeGuessHash(guess);
    this._guesses.push([...guess]);
    this._feedbackHistory.push(feedback);
    this._guessHashes.push(guessHashResult.bytes);
    this._roundEntropies.push(entropy);
    this._currentRound++;

    // Step 4: Check win/loss
    if (feedback.sealCount === CODE_LEN) {
      this._gameOver = true;
      this._won = true;
    } else if (this._currentRound >= this.maxRounds) {
      this._gameOver = true;
      this._won = false;
    }

    return {
      feedback,
      round: this._currentRound,
      gameOver: this._gameOver,
      won: this._won,
      phantomCode: this._gameOver ? [...this.constraintState.phantomCode] : null,
      lockedPositions: [...this.constraintState.lockedPositions],
    };
  }

  /** Calculate payout information */
  getPayoutInfo(): PayoutInfo {
    return calculatePayout(this.tierConfig, this._currentRound, this._won);
  }

  /** Legacy multiplier getter */
  getPayoutMultiplier(): number {
    if (!this._won) return 0;
    const info = this.getPayoutInfo();
    return +(info.finalPayout / info.wager).toFixed(2);
  }

  /** Generate shareable game card */
  getShareCard(): string {
    const tierLabel = this.tierConfig.label;
    const lines = [`PhantomCode #${this.gameId} [${tierLabel}]`];
    for (let r = 0; r < this._feedbackHistory.length; r++) {
      const fb = this._feedbackHistory[r];
      let row = "";
      for (let i = 0; i < CODE_LEN; i++) {
        if (fb.seals[i]) row += "G";
        else if (fb.echoes[i]) row += "Y";
        else row += "_";
      }
      row += `  Round ${r + 1}`;
      lines.push(row);
    }
    if (this._won) {
      const info = this.getPayoutInfo();
      lines.push(
        `GGGG  CRACKED in ${this._currentRound}/${this.maxRounds}! +${info.netProfit} PHANTOM`,
      );
    } else {
      lines.push(
        `Vault held -- ${this._currentRound}/${this.maxRounds} rounds`,
      );
    }
    return lines.join("\n");
  }
}
