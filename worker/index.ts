/**
 * PhantomCode Cloudflare Worker
 *
 * Uses the official @openzeppelin/relayer-plugin-channels SDK for
 * submitting Soroban transactions via OZ Channels.
 *
 * Serves as the relay proxy for both:
 * - Our game transactions (/api/relay)
 * - Smart Account Kit wallet operations (/api/channels)
 *
 * All transactions go through the Channels relayer — zero XLM spent.
 *
 * In dev: /api/signup may be handled by Vite middleware (Node.js process).
 * In prod: /api/signup is handled here when ADMIN_SECRET_KEY is configured.
 */

import { ChannelsClient } from "@openzeppelin/relayer-plugin-channels";
import {
  Account,
  Address,
  Contract,
  Keypair,
  TransactionBuilder,
  hash,
  nativeToScVal,
  rpc as stellarRpc,
  scValToNative,
  xdr as stellarXdr,
} from "@stellar/stellar-sdk";

export interface Env {
  STELLAR_RPC_URL: string;
  STELLAR_NETWORK_PASSPHRASE: string;
  PHANTOM_CONTRACT_ID?: string;
  PHANTOM_SAC_ID?: string;
  VERIFIER_CONTRACT_ID?: string;
  SESSION_POLICY_CONTRACT_ID?: string;
  CHANNELS_API_KEY?: string;
  CHANNELS_BASE_URL?: string;
  ACCOUNT_WASM_HASH?: string;
  WEBAUTHN_VERIFIER_ADDRESS?: string;
  ED25519_VERIFIER_ADDRESS?: string;
  ADMIN_SECRET_KEY?: string;
}

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Client-Name, X-Client-Version",
};

const PHANTOM_RELAY_METHODS = new Set([
  "start_game",
  "commit_guess",
  "settle_game",
  "refund_abandoned",
]);

interface RelayBody {
  func?: string;
  auth?: string[];
  xdr?: string;
  gameId?: string;
}

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: corsHeaders });
}

function getChannelsClient(env: Env): ChannelsClient {
  if (!env.CHANNELS_API_KEY) throw new Error("CHANNELS_API_KEY not configured");
  if (!env.CHANNELS_BASE_URL) throw new Error("CHANNELS_BASE_URL not configured");
  return new ChannelsClient({
    baseUrl: env.CHANNELS_BASE_URL,
    apiKey: env.CHANNELS_API_KEY,
  });
}

function decodeInvokeContract(funcBase64: string) {
  const func = stellarXdr.HostFunction.fromXDR(funcBase64, "base64");
  const funcType = func.switch();
  const isInvokeContract =
    funcType.name === "hostFunctionTypeInvokeContract" ||
    funcType.value === stellarXdr.HostFunctionType.hostFunctionTypeInvokeContract().value;

  if (!isInvokeContract) {
    throw new Error("Only invokeContract host functions are allowed");
  }

  const invoke = func.invokeContract();
  return {
    contractId: Address.fromScAddress(invoke.contractAddress()).toString(),
    method: invoke.functionName().toString(),
  };
}

function validatePhantomRelayBody(
  env: Env,
  body: RelayBody,
  expectedMethod?: string,
): { contractId: string; method: string } {
  if (!env.PHANTOM_CONTRACT_ID) {
    throw new Error("PHANTOM_CONTRACT_ID not configured");
  }
  if (!body.func) {
    throw new Error("Missing func");
  }
  if (!Array.isArray(body.auth) || body.auth.some((entry) => typeof entry !== "string")) {
    throw new Error("Relay auth payload must be an array of base64 XDR strings");
  }

  const decoded = decodeInvokeContract(body.func);
  if (decoded.contractId !== env.PHANTOM_CONTRACT_ID) {
    throw new Error("Relay only accepts Phantom contract invocations");
  }
  if (!PHANTOM_RELAY_METHODS.has(decoded.method)) {
    throw new Error(`Relay method is not allowed: ${decoded.method}`);
  }
  if (expectedMethod && decoded.method !== expectedMethod) {
    throw new Error(`Expected ${expectedMethod}, received ${decoded.method}`);
  }
  return decoded;
}

/**
 * Fix the fee on a signed SAK deploy XDR so Channels accepts it.
 *
 * The SAK sets fee = 2 * resourceFee for safety, but Channels requires
 * fee == resourceFee (it fee-bumps the tx itself). We adjust the fee
 * and re-sign with the deterministic SAK deployer keypair:
 *   seed = hash("openzeppelin-smart-account-kit")
 */
function adjustDeployXdrFee(xdrBase64: string, networkPassphrase: string): string {
  const envelope = stellarXdr.TransactionEnvelope.fromXDR(xdrBase64, "base64");
  if (envelope.switch().name !== "envelopeTypeTx") return xdrBase64;

  const v1 = envelope.v1();
  const txBody = v1.tx();
  const ext = txBody.ext();
  // Check for soroban data extension (value=1). In CF Workers, switch().value
  // may be undefined, so also check the name.
  const extSwitch = ext.switch();
  if (extSwitch.value !== 1 && extSwitch.name !== "1" && String(extSwitch) !== "1")
    return xdrBase64;

  const sorobanData = ext.sorobanData();
  const resourceFee = sorobanData.resourceFee();

  // Only adjust if fee > resourceFee (SAK doubles it)
  if (txBody.fee() <= resourceFee) return xdrBase64;

  // Set fee = resourceFee (ensure it's a number, not Int64)
  txBody.fee(Number(resourceFee));

  // Re-sign with the deterministic SAK deployer keypair
  const deployerKp = Keypair.fromRawEd25519Seed(
    hash(new TextEncoder().encode("openzeppelin-smart-account-kit")),
  );
  const networkIdHash = hash(new TextEncoder().encode(networkPassphrase));
  const envelopeTypeBytes = stellarXdr.EnvelopeType.envelopeTypeTx().toXDR();
  const txBodyBytes = txBody.toXDR();

  const preimage = new Uint8Array(
    networkIdHash.length + envelopeTypeBytes.length + txBodyBytes.length,
  );
  preimage.set(new Uint8Array(networkIdHash), 0);
  preimage.set(new Uint8Array(envelopeTypeBytes), networkIdHash.length);
  preimage.set(new Uint8Array(txBodyBytes), networkIdHash.length + envelopeTypeBytes.length);

  const txHash = hash(preimage);
  const sig = deployerKp.sign(txHash);

  v1.signatures([
    new stellarXdr.DecoratedSignature({
      hint: deployerKp.signatureHint(),
      signature: sig,
    }),
  ]);

  return envelope.toXDR("base64");
}

/**
 * Submit a transaction to OZ Channels.
 * Handles two modes:
 *   { func, auth } → submitSorobanTransaction via SDK (game transactions)
 *   { xdr }        → submitTransaction via SDK (wallet deployment, fee-adjusted)
 */
async function handleChannelsSubmit(
  env: Env,
  body: RelayBody,
  options?: { adjustXdrFee?: boolean },
) {
  const client = getChannelsClient(env);

  if (body.xdr) {
    const shouldAdjustXdrFee = options?.adjustXdrFee ?? true;
    const submittedXdr = shouldAdjustXdrFee
      ? adjustDeployXdrFee(body.xdr, env.STELLAR_NETWORK_PASSPHRASE)
      : body.xdr;

    // Submit directly to Channels API (bypasses SDK fee validation if any)
    if (!env.CHANNELS_BASE_URL) throw new Error("CHANNELS_BASE_URL not configured");
    if (!env.CHANNELS_API_KEY) throw new Error("CHANNELS_API_KEY not configured");
    const channelsUrl = env.CHANNELS_BASE_URL;
    const channelsRes = await fetch(channelsUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${env.CHANNELS_API_KEY}`,
      },
      body: JSON.stringify({ params: { xdr: submittedXdr } }),
    });
    const apiResult = (await channelsRes.json()) as Record<string, unknown>;
    if (apiResult.success === false) {
      const data = apiResult.data as Record<string, unknown> | undefined;
      throw new Error(
        `${apiResult.error ?? data?.code ?? "XDR submission failed"} (${JSON.stringify(data ?? {}).slice(0, 200)})`,
      );
    }
    const data = (apiResult.data ?? apiResult) as Record<string, unknown>;
    const result = {
      hash: (data.hash ?? data.transactionId ?? "") as string,
      transactionId: (data.transactionId ?? "") as string,
      status: (data.status ?? "") as string,
    };
    return json({
      success: true,
      hash: result.hash,
      transactionId: result.transactionId,
      status: result.status,
    });
  }

  if (body.func) {
    // Game transactions: submit func+auth via SDK
    const result = await client.submitSorobanTransaction({
      func: body.func,
      auth: body.auth ?? [],
    });
    return json({
      success: true,
      hash: result.hash,
      transactionId: result.transactionId,
      status: result.status,
    });
  }

  return json({ error: "Missing func or xdr" }, 400);
}

interface PendingRoundView {
  commitLedger: number;
}

interface PlayerStatsView {
  signupClaimed: boolean;
}

function getRpcServer(env: Env) {
  return new stellarRpc.Server(env.STELLAR_RPC_URL);
}

async function readPendingRound(
  env: Env,
  rpc: stellarRpc.Server,
  gameId: bigint,
): Promise<PendingRoundView> {
  if (!env.PHANTOM_CONTRACT_ID) {
    throw new Error("PHANTOM_CONTRACT_ID not configured");
  }

  const contract = new Contract(env.PHANTOM_CONTRACT_ID);
  const account = new Account("GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", "0");
  const tx = new TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: env.STELLAR_NETWORK_PASSPHRASE,
  })
    .addOperation(contract.call("get_pending_round", nativeToScVal(gameId, { type: "u64" })))
    .setTimeout(30)
    .build();

  const sim = await rpc.simulateTransaction(tx);
  if (!stellarRpc.Api.isSimulationSuccess(sim) || !sim.result) {
    throw new Error("Pending round is not available");
  }

  const native = scValToNative(sim.result.retval) as Record<string, unknown>;
  return {
    commitLedger: Number(native.commit_ledger),
  };
}

async function readPlayerStats(
  env: Env,
  rpc: stellarRpc.Server,
  player: string,
): Promise<PlayerStatsView> {
  if (!env.PHANTOM_CONTRACT_ID) {
    throw new Error("PHANTOM_CONTRACT_ID not configured");
  }

  const contract = new Contract(env.PHANTOM_CONTRACT_ID);
  const account = new Account("GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", "0");
  const tx = new TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: env.STELLAR_NETWORK_PASSPHRASE,
  })
    .addOperation(
      contract.call("get_stats", nativeToScVal(Address.fromString(player), { type: "address" })),
    )
    .setTimeout(30)
    .build();

  const sim = await rpc.simulateTransaction(tx);
  if (!stellarRpc.Api.isSimulationSuccess(sim) || !sim.result) {
    throw new Error("Player stats are not available");
  }

  const native = scValToNative(sim.result.retval) as Record<string, unknown>;
  return {
    signupClaimed: Boolean(native.signup_claimed),
  };
}

async function waitForResolvableLedger(
  rpc: stellarRpc.Server,
  commitLedger: number,
): Promise<number> {
  const targetLedger = commitLedger + 1;
  let latest = await rpc.getLatestLedger();
  while (latest.sequence < targetLedger) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    latest = await rpc.getLatestLedger();
  }
  return targetLedger;
}

async function submitResolveRound(env: Env, gameId: bigint): Promise<{ hash: string }> {
  if (!env.ADMIN_SECRET_KEY) {
    throw new Error("ADMIN_SECRET_KEY not configured");
  }
  if (!env.PHANTOM_CONTRACT_ID) {
    throw new Error("PHANTOM_CONTRACT_ID not configured");
  }

  const rpc = getRpcServer(env);
  const resolverKp = Keypair.fromSecret(env.ADMIN_SECRET_KEY);
  const pendingRound = await readPendingRound(env, rpc, gameId);
  await waitForResolvableLedger(rpc, pendingRound.commitLedger);

  const sourceAccount = await rpc.getAccount(resolverKp.publicKey());
  const contract = new Contract(env.PHANTOM_CONTRACT_ID);
  const tx = new TransactionBuilder(sourceAccount, {
    fee: "100",
    networkPassphrase: env.STELLAR_NETWORK_PASSPHRASE,
  })
    .addOperation(contract.call("resolve_round", nativeToScVal(gameId, { type: "u64" })))
    .setTimeout(300)
    .build();

  const sim = await rpc.simulateTransaction(tx);
  if (!stellarRpc.Api.isSimulationSuccess(sim)) {
    throw new Error(`Resolve simulation failed: ${JSON.stringify(sim)}`);
  }

  const assembled = stellarRpc.assembleTransaction(tx, sim).build();
  assembled.sign(resolverKp);
  const sent = await rpc.sendTransaction(assembled);
  if (sent.status === "ERROR") {
    throw new Error(`Resolve submission failed: ${JSON.stringify(sent)}`);
  }
  return { hash: sent.hash };
}

function isSignupAlreadyClaimedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes("SIGNUP_ALREADY_CLAIMED") ||
    msg.includes("SignupAlreadyClaimed") ||
    msg.includes("Error(Contract, #7)")
  );
}

async function submitSignupBonus(env: Env, player: string): Promise<{ hash: string }> {
  if (!env.ADMIN_SECRET_KEY) {
    throw new Error("ADMIN_SECRET_KEY not configured");
  }
  if (!env.PHANTOM_CONTRACT_ID) {
    throw new Error("PHANTOM_CONTRACT_ID not configured");
  }

  const rpc = getRpcServer(env);
  const stats = await readPlayerStats(env, rpc, player);
  if (stats.signupClaimed) {
    throw new Error("SIGNUP_ALREADY_CLAIMED");
  }

  const adminKp = Keypair.fromSecret(env.ADMIN_SECRET_KEY);
  const sourceAccount = await rpc.getAccount(adminKp.publicKey());
  const contract = new Contract(env.PHANTOM_CONTRACT_ID);
  const tx = new TransactionBuilder(sourceAccount, {
    fee: "100",
    networkPassphrase: env.STELLAR_NETWORK_PASSPHRASE,
  })
    .addOperation(
      contract.call("signup_bonus", nativeToScVal(Address.fromString(player), { type: "address" })),
    )
    .setTimeout(300)
    .build();

  const sim = await rpc.simulateTransaction(tx);
  if (!stellarRpc.Api.isSimulationSuccess(sim)) {
    throw new Error(`Signup simulation failed: ${JSON.stringify(sim)}`);
  }

  const assembled = stellarRpc.assembleTransaction(tx, sim).build();
  assembled.sign(adminKp);
  const sent = await rpc.sendTransaction(assembled);
  if (sent.status === "ERROR") {
    throw new Error(`Signup submission failed: ${JSON.stringify(sent)}`);
  }
  return { hash: sent.hash };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    try {
      if (path === "/api/health") {
        return json({ status: "ok", timestamp: Date.now() });
      }

      if (path === "/api/config") {
        return json({
          rpcUrl: env.STELLAR_RPC_URL,
          networkPassphrase: env.STELLAR_NETWORK_PASSPHRASE,
          phantomContractId: env.PHANTOM_CONTRACT_ID ?? null,
          phantomSacId: env.PHANTOM_SAC_ID ?? null,
          verifierContractId: env.VERIFIER_CONTRACT_ID ?? null,
          sessionPolicyContractId: env.SESSION_POLICY_CONTRACT_ID ?? null,
          channelsBaseUrl: "/api/channels",
          accountWasmHash: env.ACCOUNT_WASM_HASH ?? "",
          webauthnVerifierAddress: env.WEBAUTHN_VERIFIER_ADDRESS ?? "",
          ed25519VerifierAddress: env.ED25519_VERIFIER_ADDRESS ?? "",
          signupBonusEnabled: Boolean(env.ADMIN_SECRET_KEY && env.PHANTOM_CONTRACT_ID),
        });
      }

      if (path === "/api/signup" && request.method === "POST") {
        try {
          const body = (await request.json()) as { address?: string };
          if (!body.address) {
            return json({ error: "Missing address" }, 400);
          }

          const result = await submitSignupBonus(env, body.address);
          return json({
            status: "ok",
            message: "Signup bonus granted",
            address: body.address,
            hash: result.hash,
          });
        } catch (signupErr) {
          if (isSignupAlreadyClaimedError(signupErr)) {
            return json({ error: "Already claimed — each wallet can only airdrop once" }, 409);
          }

          const msg = signupErr instanceof Error ? signupErr.message : String(signupErr);
          if (msg.includes("ADMIN_SECRET_KEY not configured")) {
            return json({ error: "Signup bonus is not available right now" }, 503);
          }
          return json({ error: "Signup bonus failed", message: msg }, 502);
        }
      }

      // Game transaction relay via OZ Channels SDK
      if (path === "/api/relay" && request.method === "POST") {
        const body = (await request.json()) as RelayBody;
        try {
          if (body.xdr) {
            return json({ error: "Raw XDR is not accepted on /api/relay" }, 400);
          }
          validatePhantomRelayBody(env, body);
          return await handleChannelsSubmit(env, body);
        } catch (relayErr) {
          const msg = relayErr instanceof Error ? relayErr.message : String(relayErr);
          const details = (relayErr as { errorDetails?: unknown })?.errorDetails;
          return json({ error: "Relay submission failed", message: msg, details }, 502);
        }
      }

      if (path === "/api/resolve-round" && request.method === "POST") {
        const body = (await request.json()) as RelayBody;
        try {
          if (!body.gameId) {
            return json({ error: "Missing gameId" }, 400);
          }
          const gameId = BigInt(body.gameId);
          const result = await submitResolveRound(env, gameId);
          return json({ success: true, hash: result.hash });
        } catch (relayErr) {
          const msg = relayErr instanceof Error ? relayErr.message : String(relayErr);
          const details = (relayErr as { errorDetails?: unknown })?.errorDetails;
          return json({ error: "Resolver submission failed", message: msg, details }, 502);
        }
      }

      // Smart Account Kit relay proxy — handles both submission modes.
      // SAK's RelayerClient POSTs { func, auth } or { xdr } to this endpoint.
      if (path === "/api/channels" && request.method === "POST") {
        const body = (await request.json()) as RelayBody;
        try {
          return await handleChannelsSubmit(env, body);
        } catch (relayErr) {
          const msg = relayErr instanceof Error ? relayErr.message : String(relayErr);
          const details = (relayErr as { errorDetails?: unknown })?.errorDetails;
          // Include error info in the response header so browser dev tools show it
          const responseHeaders = new Headers(corsHeaders);
          responseHeaders.set(
            "X-Error-Details",
            JSON.stringify({ msg, details: details ?? null }).slice(0, 500),
          );
          return Response.json(
            { success: false, error: msg, details: details ?? null },
            { status: 502, headers: responseHeaders },
          );
        }
      }

      if (path === "/api/leaderboard") {
        return json({ status: "preview", entries: [] });
      }

      return json({ error: "Not found" }, 404);
    } catch (err) {
      return json(
        {
          error: "Internal error",
          message: err instanceof Error ? err.message : String(err),
        },
        500,
      );
    }
  },
} satisfies ExportedHandler<Env>;
