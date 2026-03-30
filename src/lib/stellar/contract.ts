import * as StellarSdk from "@stellar/stellar-sdk";
import type { AppConfig } from "@/hooks/useConfig";
import {
  buildContractTx,
  contractRead,
  ContractReadError,
  scAddress,
  scU64,
  scU32,
  scI128,
  scBytes,
  scBytesN32,
} from "./rpc";

export const PHANTOM_DECIMALS = 7;
export const STROOPS_PER_PHANTOM = 10_000_000n;

export enum PhantomContractErrorCode {
  GameNotFound = 3,
  NoPendingRound = 11,
  RoundNotFound = 13,
}

function isExpectedContractReadError(
  error: unknown,
  codes: readonly PhantomContractErrorCode[],
): error is ContractReadError {
  return (
    error instanceof ContractReadError &&
    error.contractErrorCode != null &&
    codes.includes(error.contractErrorCode as PhantomContractErrorCode)
  );
}

/** Convert whole PHANTOM to stroops (contract units) */
export function toStroops(phantom: number): bigint {
  return BigInt(Math.round(phantom * 1e7));
}

/** Convert stroops to whole PHANTOM */
export function fromStroops(stroops: bigint): number {
  return Number(stroops) / 1e7;
}

// Contract Tier enum values must match the Soroban contract's Tier enum
function scTier(tier: "novice" | "standard" | "expert"): StellarSdk.xdr.ScVal {
  const tierMap = { novice: 0, standard: 1, expert: 2 };
  return StellarSdk.xdr.ScVal.scvU32(tierMap[tier]);
}

// --- start_game ---

export interface StartGameParams {
  player: string;
  tier: "novice" | "standard" | "expert";
  wager: bigint;
}

export async function buildStartGameTx(
  config: AppConfig,
  params: StartGameParams,
): Promise<string> {
  if (!config.phantomContractId) throw new Error("Contract ID not configured");

  return buildContractTx(config, params.player, config.phantomContractId, "start_game", [
    scAddress(params.player),
    scTier(params.tier),
    scI128(params.wager),
  ]);
}

// --- commit_guess ---

export interface CommitGuessParams {
  player: string;
  gameId: bigint;
  guessHash: Uint8Array;
}

export async function buildCommitGuessTx(
  config: AppConfig,
  params: CommitGuessParams,
): Promise<string> {
  if (!config.phantomContractId) throw new Error("Contract ID not configured");

  const hashHex = Array.from(params.guessHash)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  return buildContractTx(config, params.player, config.phantomContractId, "commit_guess", [
    scU64(params.gameId),
    scBytesN32(hashHex),
  ]);
}

// --- resolve_round ---

export interface SettleGameParams {
  gameId: bigint;
  proof: Uint8Array;
  won: boolean;
  numRounds: number;
}

export async function buildSettleGameTx(
  config: AppConfig,
  player: string,
  params: SettleGameParams,
): Promise<string> {
  if (!config.phantomContractId) throw new Error("Contract ID not configured");

  // Note: public_inputs are constructed by the contract from on-chain RoundData
  return buildContractTx(config, player, config.phantomContractId, "settle_game", [
    scU64(params.gameId),
    scBytes(params.proof),
    StellarSdk.xdr.ScVal.scvBool(params.won),
    scU32(params.numRounds),
  ]);
}

export async function buildRefundAbandonedTx(
  config: AppConfig,
  player: string,
  gameId: bigint,
): Promise<string> {
  if (!config.phantomContractId) throw new Error("Contract ID not configured");

  return buildContractTx(config, player, config.phantomContractId, "refund_abandoned", [
    scU64(gameId),
  ]);
}

// --- signup_bonus ---

export async function buildSignupBonusTx(
  config: AppConfig,
  adminAddress: string,
  player: string,
): Promise<string> {
  if (!config.phantomContractId) throw new Error("Contract ID not configured");

  return buildContractTx(config, adminAddress, config.phantomContractId, "signup_bonus", [
    scAddress(player),
  ]);
}

// --- Read-only views ---

export interface PlayerStats {
  gamesPlayed: number;
  wins: number;
  totalWagered: bigint;
  totalEarned: bigint;
  signupClaimed: boolean;
}

export interface GameRecord {
  player: string;
  tier: number;
  wager: bigint;
  maxGuesses: number;
  roundsPlayed: number;
  lastActionLedger: number;
  settled: boolean;
}

export interface RoundRecord {
  guessHash: Uint8Array;
  entropy: bigint;
}

export interface PendingRoundRecord {
  guessHash: Uint8Array;
  roundIndex: number;
  commitLedger: number;
}

export async function getPlayerStats(
  config: AppConfig,
  player: string,
): Promise<PlayerStats | null> {
  if (!config.phantomContractId) return null;

  const result = await contractRead(config, config.phantomContractId, "get_stats", [
    scAddress(player),
  ]);

  const native = StellarSdk.scValToNative(result) as Record<string, unknown>;
  return {
    gamesPlayed: Number(native.games_played),
    wins: Number(native.wins),
    totalWagered: BigInt(native.total_wagered as string),
    totalEarned: BigInt(native.total_earned as string),
    signupClaimed: native.signup_claimed as boolean,
  };
}

export async function getGameRecord(config: AppConfig, gameId: bigint): Promise<GameRecord | null> {
  if (!config.phantomContractId) return null;

  let result: StellarSdk.xdr.ScVal;
  try {
    result = await contractRead(config, config.phantomContractId, "get_game", [scU64(gameId)]);
  } catch (error) {
    if (isExpectedContractReadError(error, [PhantomContractErrorCode.GameNotFound])) {
      return null;
    }
    throw error;
  }

  const native = StellarSdk.scValToNative(result) as Record<string, unknown>;
  return {
    player: String(native.player),
    tier: Number(native.tier),
    wager: BigInt(native.wager as string),
    maxGuesses: Number(native.max_guesses),
    roundsPlayed: Number(native.rounds_played),
    lastActionLedger: Number(native.last_action_ledger),
    settled: Boolean(native.settled),
  };
}

export async function getRoundRecord(
  config: AppConfig,
  gameId: bigint,
  roundIndex: number,
): Promise<RoundRecord | null> {
  if (!config.phantomContractId) return null;

  let result: StellarSdk.xdr.ScVal;
  try {
    result = await contractRead(config, config.phantomContractId, "get_round", [
      scU64(gameId),
      scU32(roundIndex),
    ]);
  } catch (error) {
    if (isExpectedContractReadError(error, [PhantomContractErrorCode.RoundNotFound])) {
      return null;
    }
    throw error;
  }

  const native = StellarSdk.scValToNative(result) as Record<string, unknown>;
  const guessHash =
    native.guess_hash instanceof Uint8Array
      ? native.guess_hash
      : native.guess_hash instanceof ArrayBuffer
        ? new Uint8Array(native.guess_hash)
        : new Uint8Array();

  return {
    guessHash,
    entropy: BigInt(native.entropy as string),
  };
}

export async function getPendingRoundRecord(
  config: AppConfig,
  gameId: bigint,
): Promise<PendingRoundRecord | null> {
  if (!config.phantomContractId) return null;

  let result: StellarSdk.xdr.ScVal;
  try {
    result = await contractRead(config, config.phantomContractId, "get_pending_round", [
      scU64(gameId),
    ]);
  } catch (error) {
    if (isExpectedContractReadError(error, [PhantomContractErrorCode.NoPendingRound])) {
      return null;
    }
    throw error;
  }

  const native = StellarSdk.scValToNative(result) as Record<string, unknown>;
  const guessHash =
    native.guess_hash instanceof Uint8Array
      ? native.guess_hash
      : native.guess_hash instanceof ArrayBuffer
        ? new Uint8Array(native.guess_hash)
        : new Uint8Array();

  return {
    guessHash,
    roundIndex: Number(native.round_index),
    commitLedger: Number(native.commit_ledger),
  };
}

export async function getTokenBalance(config: AppConfig, player: string): Promise<bigint> {
  if (!config.phantomSacId) return 0n;

  const result = await contractRead(config, config.phantomSacId, "balance", [scAddress(player)]);
  return BigInt(StellarSdk.scValToNative(result) as string);
}
