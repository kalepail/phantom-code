import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import path from "path";
import { readFileSync } from "fs";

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
  let enabled = false;

  return {
    name: "phantomcode-faucet",
    configureServer(server) {
      try {
        const vars = readFileSync(path.resolve(__dirname, ".dev.vars"), "utf8");
        const adminMatch = vars.match(/ADMIN_SECRET_KEY=(\S+)/);
        const contractMatch = vars.match(/PHANTOM_CONTRACT_ID=(\S+)/);
        if (adminMatch?.[1] && contractMatch?.[1]) {
          enabled = true;
          contractId = contractMatch[1];
          console.log("  🚰 Faucet endpoint enabled (/api/signup)");
        }
      } catch {
        // No .dev.vars
      }

      server.middlewares.use(async (req, res, next) => {
        if (req.url !== "/api/signup" || req.method !== "POST") {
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
          const { address } = JSON.parse(body);
          if (!address) {
            res.writeHead(400, headers);
            return res.end(JSON.stringify({ error: "Missing address" }));
          }

          console.log(`  🚰 Airdrop → ${address}`);

          const { execSync } = await import("child_process");
          execSync(
            `stellar contract invoke --id "${contractId}" --source deployer --network testnet -- signup_bonus --player "${address}"`,
            { encoding: "utf8", timeout: 30000, stdio: ["pipe", "pipe", "pipe"] },
          );

          console.log("  ✅ Success");
          res.writeHead(200, headers);
          res.end(JSON.stringify({ status: "ok", message: "1,000 PHANTOM airdropped!", address }));
        } catch (err: unknown) {
          const stderr = (err as { stderr?: string }).stderr ?? String(err);
          if (stderr.includes("#13") || stderr.includes("Already")) {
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
