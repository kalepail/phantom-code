import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import path from "path";
import { readFileSync } from "fs";
import * as StellarSdk from "@stellar/stellar-sdk";

/**
 * Dev-only faucet: handles /api/signup in the Vite dev server (Node.js).
 * Uses the `stellar` CLI to call signup_bonus on the contract.
 * Enabled when ADMIN_SECRET_KEY is present in .dev.vars.
 *
 * The Stellar SDK can't run in Cloudflare's workerd runtime, so this
 * runs in Vite's Node.js process instead. Same URL, same API.
 */
function faucetPlugin(): Plugin {
  let contractId = "";
  let rpcUrl = "";
  let networkPassphrase = "";
  let adminSecret = "";
  let enabled = false;

  function isSignupAlreadyClaimedError(err: unknown) {
    const message =
      err instanceof Error
        ? `${err.message}\n${String((err as { stderr?: unknown }).stderr ?? "")}`
        : String(err);

    return (
      message.includes("SIGNUP_ALREADY_CLAIMED") ||
      message.includes("SignupAlreadyClaimed") ||
      message.includes("Error(Contract, #7)") ||
      message.includes("#7") ||
      message.includes("Already")
    );
  }

  return {
    name: "phantomcode-faucet",
    configureServer(server) {
      try {
        const vars = readFileSync(path.resolve(__dirname, ".dev.vars"), "utf8");
        const adminMatch = vars.match(/ADMIN_SECRET_KEY=(\S+)/);
        const contractMatch = vars.match(/PHANTOM_CONTRACT_ID=(\S+)/);
        const rpcMatch = vars.match(/STELLAR_RPC_URL=(\S+)/);
        const networkMatch = vars.match(/STELLAR_NETWORK_PASSPHRASE=(.+)/);
        if (adminMatch?.[1] && contractMatch?.[1]) {
          enabled = true;
          contractId = contractMatch[1];
          adminSecret = adminMatch[1];
          rpcUrl = rpcMatch?.[1] ?? "https://soroban-testnet.stellar.org";
          networkPassphrase = networkMatch?.[1]?.trim() ?? "Test SDF Network ; September 2015";
          console.log("  🚰 Faucet endpoint enabled (/api/signup)");
          console.log("  🌊 Resolver endpoint enabled (/api/resolve-round)");
        }
      } catch {
        // No .dev.vars
      }

      server.middlewares.use(async (req, res, next) => {
        if (
          (req.url !== "/api/signup" && req.url !== "/api/resolve-round") ||
          req.method !== "POST"
        ) {
          return next();
        }
        if (req.method === "OPTIONS") {
          res.writeHead(204, {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "POST",
            "Access-Control-Allow-Headers": "Content-Type",
          });
          return res.end();
        }
        if (!enabled) {
          res.writeHead(503, {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          });
          return res.end(JSON.stringify({ error: "Add ADMIN_SECRET_KEY to .dev.vars" }));
        }

        let body = "";
        for await (const chunk of req) body += chunk;

        const headers = { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" };

        try {
          if (req.url === "/api/signup") {
            const { address } = JSON.parse(body);
            if (!address) {
              res.writeHead(400, headers);
              return res.end(JSON.stringify({ error: "Missing address" }));
            }

            console.log(`  🚰 Airdrop → ${address}`);

            const { execSync } = await import("child_process");
            execSync(
              `stellar contract invoke --id "${contractId}" --source deployer_commitresolve --network testnet -- signup_bonus --player "${address}"`,
              { encoding: "utf8", timeout: 30000, stdio: ["pipe", "pipe", "pipe"] },
            );

            console.log("  ✅ Success");
            res.writeHead(200, headers);
            return res.end(
              JSON.stringify({ status: "ok", message: "1,000 PHANTOM airdropped!", address }),
            );
          }

          const { gameId } = JSON.parse(body);
          if (!gameId) {
            res.writeHead(400, headers);
            return res.end(JSON.stringify({ error: "Missing gameId" }));
          }

          const rpc = new StellarSdk.rpc.Server(rpcUrl);
          const resolver = StellarSdk.Keypair.fromSecret(adminSecret);
          const contract = new StellarSdk.Contract(contractId);
          const pendingGameId = BigInt(gameId);

          const readAccount = new StellarSdk.Account(
            "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
            "0",
          );
          const pendingTx = new StellarSdk.TransactionBuilder(readAccount, {
            fee: "100",
            networkPassphrase,
          })
            .addOperation(
              contract.call(
                "get_pending_round",
                StellarSdk.nativeToScVal(pendingGameId, { type: "u64" }),
              ),
            )
            .setTimeout(30)
            .build();

          const pendingSim = await rpc.simulateTransaction(pendingTx);
          if (!StellarSdk.rpc.Api.isSimulationSuccess(pendingSim) || !pendingSim.result) {
            res.writeHead(409, headers);
            return res.end(JSON.stringify({ error: "No pending round" }));
          }

          const pending = StellarSdk.scValToNative(pendingSim.result.retval) as {
            commit_ledger: number;
          };

          let latestLedger = await rpc.getLatestLedger();
          while (latestLedger.sequence <= Number(pending.commit_ledger)) {
            await new Promise((resolve) => setTimeout(resolve, 1000));
            latestLedger = await rpc.getLatestLedger();
          }

          const sourceAccount = await rpc.getAccount(resolver.publicKey());
          const resolveTx = new StellarSdk.TransactionBuilder(sourceAccount, {
            fee: "100",
            networkPassphrase,
          })
            .addOperation(
              contract.call(
                "resolve_round",
                StellarSdk.nativeToScVal(pendingGameId, { type: "u64" }),
              ),
            )
            .setTimeout(300)
            .build();

          const resolveSim = await rpc.simulateTransaction(resolveTx);
          if (!StellarSdk.rpc.Api.isSimulationSuccess(resolveSim)) {
            throw new Error(`Resolve simulation failed: ${JSON.stringify(resolveSim)}`);
          }

          const prepared = StellarSdk.rpc.assembleTransaction(resolveTx, resolveSim).build();
          prepared.sign(resolver);
          const sent = await rpc.sendTransaction(prepared);
          if (sent.status === "ERROR") {
            throw new Error(`Resolve submission failed: ${JSON.stringify(sent)}`);
          }

          res.writeHead(200, headers);
          return res.end(JSON.stringify({ success: true, hash: sent.hash }));
        } catch (err: unknown) {
          const stderr = (err as { stderr?: string }).stderr ?? String(err);
          if (req.url === "/api/signup" && isSignupAlreadyClaimedError(err)) {
            res.writeHead(409, headers);
            res.end(
              JSON.stringify({ error: "Already claimed — each wallet can only airdrop once" }),
            );
          } else {
            console.error("  ❌", stderr.slice(0, 150));
            res.writeHead(500, headers);
            res.end(JSON.stringify({ error: "Airdrop failed — check server logs" }));
          }
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [faucetPlugin(), react(), tailwindcss(), cloudflare()],
  server: {
    headers: {
      // Enable SharedArrayBuffer for multithreaded bb.js WASM proof generation.
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "credentialless",
    },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    target: "esnext",
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("@stellar/stellar-sdk")) return "stellar";
          if (id.includes("@noir-lang/") || id.includes("@aztec/bb.js")) return "noir";
        },
      },
    },
  },
  optimizeDeps: {
    exclude: ["@aztec/bb.js", "@noir-lang/noir_js", "@noir-lang/acvm_js", "@noir-lang/noirc_abi"],
  },
});
