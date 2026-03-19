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
 * In dev: /api/signup is handled by Vite middleware (Node.js process).
 * In prod: /api/signup would need a separate admin service.
 */

import { ChannelsClient } from "@openzeppelin/relayer-plugin-channels";
import { Keypair, hash, xdr as stellarXdr } from "@stellar/stellar-sdk";

export interface Env {
  STELLAR_RPC_URL: string;
  STELLAR_NETWORK_PASSPHRASE: string;
  PHANTOM_CONTRACT_ID?: string;
  PHANTOM_SAC_ID?: string;
  CHANNELS_API_KEY?: string;
  CHANNELS_BASE_URL?: string;
  ACCOUNT_WASM_HASH?: string;
  WEBAUTHN_VERIFIER_ADDRESS?: string;
  ED25519_VERIFIER_ADDRESS?: string;
}

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-Client-Name, X-Client-Version",
};

function json(data: unknown, status = 200) {
  return Response.json(data, { status, headers: corsHeaders });
}

function getChannelsClient(env: Env): ChannelsClient {
  if (!env.CHANNELS_API_KEY) throw new Error("CHANNELS_API_KEY not configured");
  return new ChannelsClient({
    baseUrl: env.CHANNELS_BASE_URL ?? "https://channels.openzeppelin.com/testnet",
    apiKey: env.CHANNELS_API_KEY,
  });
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
  body: { func?: string; auth?: string[]; xdr?: string },
) {
  const client = getChannelsClient(env);

  if (body.xdr) {
    // Wallet deployment: Channels requires fee == resourceFee.
    // Adjust the fee and re-sign with the deterministic SAK deployer keypair.
    const adjustedXdr = adjustDeployXdrFee(body.xdr, env.STELLAR_NETWORK_PASSPHRASE);

    // Submit directly to Channels API (bypasses SDK fee validation if any)
    const channelsUrl = env.CHANNELS_BASE_URL ?? "https://channels.openzeppelin.com/testnet";
    if (!env.CHANNELS_API_KEY) throw new Error("CHANNELS_API_KEY not configured");
    const channelsRes = await fetch(channelsUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${env.CHANNELS_API_KEY}`,
      },
      body: JSON.stringify({ params: { xdr: adjustedXdr } }),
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
          channelsBaseUrl: "/api/channels",
          accountWasmHash: env.ACCOUNT_WASM_HASH ?? "",
          webauthnVerifierAddress: env.WEBAUTHN_VERIFIER_ADDRESS ?? "",
          ed25519VerifierAddress: env.ED25519_VERIFIER_ADDRESS ?? "",
        });
      }

      // /api/signup — in dev, handled by Vite middleware before this worker.
      if (path === "/api/signup" && request.method === "POST") {
        return json({ error: "Faucet is not available right now" }, 503);
      }

      // Game transaction relay via OZ Channels SDK
      if (path === "/api/relay" && request.method === "POST") {
        const body = (await request.json()) as { func?: string; auth?: string[] };
        try {
          return await handleChannelsSubmit(env, body);
        } catch (relayErr) {
          const msg = relayErr instanceof Error ? relayErr.message : String(relayErr);
          const details = (relayErr as { errorDetails?: unknown })?.errorDetails;
          return json({ error: "Relay submission failed", message: msg, details }, 502);
        }
      }

      // Smart Account Kit relay proxy — handles both submission modes.
      // SAK's RelayerClient POSTs { func, auth } or { xdr } to this endpoint.
      if (path === "/api/channels" && request.method === "POST") {
        const body = (await request.json()) as { func?: string; auth?: string[]; xdr?: string };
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
