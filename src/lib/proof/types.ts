import type { FeedbackResult } from "@/lib/game";

/** Inputs required to generate a proof for a completed game */
export interface ProofInputs {
  guessHashes: Uint8Array[];       // 32 bytes per round
  roundEntropies: bigint[];        // u64 per round
  guesses: number[][];             // private: actual digits
  feedbackHistory: FeedbackResult[];  // private
  numRounds: number;
  won: boolean;
  tierMaxGuesses: number;
}

/** Result of proof generation */
export interface ProofResult {
  proof: Uint8Array;
  publicInputs: string[];
  verificationKey: Uint8Array;
}

/** Stages of proof generation for progress reporting */
export type ProofStage =
  | "loading"
  | "compiling"
  | "witnessing"
  | "proving"
  | "done";

/** Human-readable labels for proof stages */
export const PROOF_STAGE_LABELS: Record<ProofStage, string> = {
  loading: "Loading circuit...",
  compiling: "Compiling witness...",
  witnessing: "Generating witness...",
  proving: "Generating UltraHonk proof...",
  done: "Proof complete",
};
