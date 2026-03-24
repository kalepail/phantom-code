import * as StellarSdk from "@stellar/stellar-sdk";

export const PHANTOM_WRITE_METHODS = [
  "start_game",
  "commit_guess",
  "settle_game",
  "refund_abandoned",
] as const;
export const PHANTOM_SESSION_METHODS = [
  "start_game",
  "commit_guess",
  "settle_game",
  "refund_abandoned",
] as const;

export type PhantomWriteMethod = (typeof PHANTOM_WRITE_METHODS)[number];
export type PhantomSessionMethod = (typeof PHANTOM_SESSION_METHODS)[number];

export interface PhantomInvocation {
  contractId: string;
  method: string;
}

function isInvokeContractHostFunction(func: StellarSdk.xdr.HostFunction): boolean {
  const hostType = func.switch();
  return (
    hostType.name === "hostFunctionTypeInvokeContract" ||
    hostType.value === StellarSdk.xdr.HostFunctionType.hostFunctionTypeInvokeContract().value
  );
}

export function decodePhantomFunc(funcBase64: string): PhantomInvocation {
  const func = StellarSdk.xdr.HostFunction.fromXDR(funcBase64, "base64");
  if (!isInvokeContractHostFunction(func)) {
    throw new Error("Only invokeContract host functions are allowed");
  }

  const invocation = func.invokeContract();
  return {
    contractId: StellarSdk.Address.fromScAddress(invocation.contractAddress()).toString(),
    method: invocation.functionName().toString(),
  };
}

export function decodePhantomTx(
  txXdr: string,
  networkPassphrase: string,
): PhantomInvocation & { authCount: number } {
  const parsed = StellarSdk.TransactionBuilder.fromXDR(txXdr, networkPassphrase);
  if (!("operations" in parsed)) {
    throw new Error("Expected a transaction envelope with operations");
  }
  if (parsed.operations.length !== 1) {
    throw new Error("Expected exactly one operation");
  }

  const operation = parsed.operations[0];
  if (operation.type !== "invokeHostFunction") {
    throw new Error("Expected an invokeHostFunction operation");
  }

  const decoded = decodePhantomFunc(operation.func.toXDR("base64"));
  return {
    ...decoded,
    authCount: operation.auth?.length ?? 0,
  };
}

export function isPhantomWriteMethod(method: string): method is PhantomWriteMethod {
  return (PHANTOM_WRITE_METHODS as readonly string[]).includes(method);
}

export function isPhantomSessionMethod(method: string): method is PhantomSessionMethod {
  return (PHANTOM_SESSION_METHODS as readonly string[]).includes(method);
}

export function assertAllowedPhantomInvocation(
  invocation: PhantomInvocation,
  expectedContractId: string,
  allowedMethods: readonly string[] = PHANTOM_WRITE_METHODS,
): PhantomWriteMethod {
  if (invocation.contractId !== expectedContractId) {
    throw new Error("Invocation targets an unexpected contract");
  }
  if (!allowedMethods.includes(invocation.method)) {
    throw new Error(`Invocation method is not allowed: ${invocation.method}`);
  }
  return invocation.method as PhantomWriteMethod;
}

export function canUseSessionKeyForInvocation(
  invocation: PhantomInvocation,
  expectedContractId: string,
): invocation is PhantomInvocation & { method: PhantomSessionMethod } {
  return invocation.contractId === expectedContractId && isPhantomSessionMethod(invocation.method);
}
