import * as StellarSdk from "@stellar/stellar-sdk";
import type { AppConfig } from "@/hooks/useConfig";
import {
  buildContractTx,
  contractRead,
  scAddress,
  scU64,
  scU32,
  scI128,
  scBytes,
  scBytesN32,
} from "./rpc";

export const PHANTOM_DECIMALS = 7;
export const STROOPS_PER_PHANTOM = 10_000_000n;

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

// --- submit_guess ---

export interface SubmitGuessParams {
  player: string;
  gameId: bigint;
  guessHash: Uint8Array;
}

export async function buildSubmitGuessTx(
  config: AppConfig,
  params: SubmitGuessParams,
): Promise<string> {
  if (!config.phantomContractId) throw new Error("Contract ID not configured");

  // guessHash is 32 bytes, pass as BytesN<32>
  const hashHex = Array.from(params.guessHash)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  return buildContractTx(config, params.player, config.phantomContractId, "submit_guess", [
    scU64(params.gameId),
    scBytesN32(hashHex),
  ]);
}

// --- settle_game ---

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

export interface VaultState {
  totalReserves: bigint;
  activeExposure: bigint;
  gamesActive: number;
}

export async function getVault(config: AppConfig): Promise<VaultState | null> {
  if (!config.phantomContractId) return null;

  const result = await contractRead(config, config.phantomContractId, "get_vault");
  if (!result) return null;

  const native = StellarSdk.scValToNative(result) as Record<string, unknown>;
  return {
    totalReserves: BigInt(native.total_reserves as string),
    activeExposure: BigInt(native.active_exposure as string),
    gamesActive: Number(native.games_active),
  };
}

export interface PlayerStats {
  gamesPlayed: number;
  wins: number;
  totalWagered: bigint;
  totalEarned: bigint;
  signupClaimed: boolean;
}

export async function getPlayerStats(
  config: AppConfig,
  player: string,
): Promise<PlayerStats | null> {
  if (!config.phantomContractId) return null;

  const result = await contractRead(config, config.phantomContractId, "get_stats", [
    scAddress(player),
  ]);
  if (!result) return null;

  const native = StellarSdk.scValToNative(result) as Record<string, unknown>;
  return {
    gamesPlayed: Number(native.games_played),
    wins: Number(native.wins),
    totalWagered: BigInt(native.total_wagered as string),
    totalEarned: BigInt(native.total_earned as string),
    signupClaimed: native.signup_claimed as boolean,
  };
}

export async function getTokenBalance(
  config: AppConfig,
  player: string,
): Promise<bigint> {
  if (!config.phantomSacId) return 0n;

  const result = await contractRead(config, config.phantomSacId, "balance", [
    scAddress(player),
  ]);
  if (!result) return 0n;

  return BigInt(StellarSdk.scValToNative(result) as string);
}
