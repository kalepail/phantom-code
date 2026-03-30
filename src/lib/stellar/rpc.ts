import * as StellarSdk from "@stellar/stellar-sdk";
import type { AppConfig } from "@/hooks/useConfig";

let _rpc: StellarSdk.rpc.Server | null = null;

export class ContractReadError extends Error {
  contractId: string;
  method: string;
  contractErrorCode?: number;

  constructor(params: {
    contractId: string;
    method: string;
    message: string;
    contractErrorCode?: number;
  }) {
    super(params.message);
    this.name = "ContractReadError";
    this.contractId = params.contractId;
    this.method = params.method;
    this.contractErrorCode = params.contractErrorCode;
  }
}

function parseContractErrorCode(message: string): number | undefined {
  const match = /Error\(Contract,\s*#(\d+)\)/.exec(message);
  if (!match) return undefined;
  return Number.parseInt(match[1], 10);
}

export function getRpc(config: AppConfig): StellarSdk.rpc.Server {
  if (!_rpc) {
    _rpc = new StellarSdk.rpc.Server(config.rpcUrl, {
      allowHttp: config.rpcUrl.startsWith("http://"),
    });
  }
  return _rpc;
}

export async function simulateTransaction(
  config: AppConfig,
  txXdr: string,
): Promise<StellarSdk.rpc.Api.SimulateTransactionResponse> {
  const rpc = getRpc(config);
  const tx = StellarSdk.TransactionBuilder.fromXDR(txXdr, config.networkPassphrase);
  return rpc.simulateTransaction(tx);
}

export async function getLatestLedger(
  config: AppConfig,
): Promise<StellarSdk.rpc.Api.GetLatestLedgerResponse> {
  const rpc = getRpc(config);
  return rpc.getLatestLedger();
}

export function scAddress(address: string): StellarSdk.xdr.ScVal {
  return StellarSdk.nativeToScVal(StellarSdk.Address.fromString(address), { type: "address" });
}

export function scU64(val: number | bigint): StellarSdk.xdr.ScVal {
  return StellarSdk.nativeToScVal(BigInt(val), { type: "u64" });
}

export function scU32(val: number): StellarSdk.xdr.ScVal {
  return StellarSdk.xdr.ScVal.scvU32(val);
}

export function scI128(val: string | bigint): StellarSdk.xdr.ScVal {
  return StellarSdk.nativeToScVal(BigInt(val), { type: "i128" });
}

export function scVecU32(vals: number[]): StellarSdk.xdr.ScVal {
  return StellarSdk.xdr.ScVal.scvVec(vals.map((v) => StellarSdk.xdr.ScVal.scvU32(v)));
}

export function scBytes(data: Uint8Array): StellarSdk.xdr.ScVal {
  return StellarSdk.xdr.ScVal.scvBytes(data);
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace("0x", "");
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(clean.substring(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function scBytesN32(hex: string): StellarSdk.xdr.ScVal {
  const bytes = hexToBytes(hex);
  if (bytes.length !== 32) throw new Error(`Expected 32 bytes, got ${bytes.length}`);
  return StellarSdk.xdr.ScVal.scvBytes(bytes);
}

export async function contractRead(
  config: AppConfig,
  contractId: string,
  method: string,
  args: StellarSdk.xdr.ScVal[] = [],
): Promise<StellarSdk.xdr.ScVal> {
  const rpc = getRpc(config);

  const account = new StellarSdk.Account(
    "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    "0",
  );

  const contract = new StellarSdk.Contract(contractId);
  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: config.networkPassphrase,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();

  const sim = await rpc.simulateTransaction(tx);

  if (StellarSdk.rpc.Api.isSimulationSuccess(sim) && sim.result) {
    return sim.result.retval;
  }

  const message =
    StellarSdk.rpc.Api.isSimulationError(sim) && sim.error
      ? sim.error
      : `Contract read failed for ${method}`;

  throw new ContractReadError({
    contractId,
    method,
    message,
    contractErrorCode: parseContractErrorCode(message),
  });
}

export async function waitForTransaction(
  config: AppConfig,
  txHash: string,
): Promise<StellarSdk.rpc.Api.GetTransactionResponse> {
  const rpc = getRpc(config);
  const result = await rpc.pollTransaction(txHash, {
    attempts: 30,
  });
  return result;
}

/**
 * Build a contract invocation transaction for signing via Smart Account Kit.
 *
 * Uses a dummy source account because the OZ Channels relay provides its own
 * source. The sourceAddress parameter is unused but kept for API compatibility.
 * The user's C-address (contract account) only appears in the invocation args
 * and auth entries — never as the transaction source.
 */
export async function buildContractTx(
  config: AppConfig,
  _sourceAddress: string,
  contractId: string,
  method: string,
  args: StellarSdk.xdr.ScVal[] = [],
): Promise<string> {
  const rpc = getRpc(config);

  const contract = new StellarSdk.Contract(contractId);
  // Dummy source — OZ Channels relay wraps func+auth in its own tx
  const account = new StellarSdk.Account(
    "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
    "0",
  );

  const tx = new StellarSdk.TransactionBuilder(account, {
    fee: "100000",
    networkPassphrase: config.networkPassphrase,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(300)
    .build();

  const sim = await rpc.simulateTransaction(tx);

  if (!StellarSdk.rpc.Api.isSimulationSuccess(sim)) {
    throw new Error(`Simulation failed: ${JSON.stringify(sim)}`);
  }

  const assembled = StellarSdk.rpc.assembleTransaction(tx, sim);
  return assembled.build().toXDR();
}
