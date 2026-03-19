#!/usr/bin/env node

/**
 * PhantomCode Testnet Faucet
 *
 * Runs a tiny HTTP server that mints 1,000 PHANTOM to any address.
 * Used during development since the Stellar SDK can't run in Cloudflare Workers.
 *
 * Usage:
 *   node scripts/faucet.mjs                    # Start faucet server on port 3001
 *   node scripts/faucet.mjs --port 3002        # Custom port
 *   node scripts/faucet.mjs --once <address>   # One-shot: mint to address and exit
 */

import { createServer } from "node:http";
import { execSync } from "node:child_process";

const PORT = parseInt(process.argv.find((_, i, a) => a[i - 1] === "--port") ?? "3001", 10);
const ONCE_ADDRESS = process.argv.find((_, i, a) => a[i - 1] === "--once");

// Read contract ID from .dev.vars or env
function getContractId() {
  try {
    const vars = execSync("cat .dev.vars 2>/dev/null || cat .env.local 2>/dev/null || true", {
      encoding: "utf8",
    });
    const match = vars.match(/PHANTOM_CONTRACT_ID=(\S+)/);
    return match?.[1] ?? process.env.PHANTOM_CONTRACT_ID;
  } catch {
    return process.env.PHANTOM_CONTRACT_ID;
  }
}

async function mintPhantom(address) {
  const contractId = getContractId();
  if (!contractId) {
    throw new Error("PHANTOM_CONTRACT_ID not found in .dev.vars or environment");
  }

  console.log(`  Minting PHANTOM to ${address}...`);

  try {
    const result = execSync(
      `stellar contract invoke --id "${contractId}" --source deployer --network testnet -- signup_bonus --player "${address}"`,
      { encoding: "utf8", timeout: 30000, stdio: ["pipe", "pipe", "pipe"] },
    );
    console.log(`  ✅ Airdrop successful`);
    return { status: "ok", message: "1,000 PHANTOM airdropped!", address };
  } catch (err) {
    const stderr = err.stderr ?? err.message ?? String(err);
    if (
      stderr.includes("#13") ||
      stderr.includes("#11") ||
      stderr.includes("SignupAlreadyClaimed") ||
      stderr.includes("Already")
    ) {
      console.log(`  ⚠️ Already claimed for ${address}`);
      return { error: "Signup bonus already claimed for this wallet" };
    }
    // Check for trustline error
    if (stderr.includes("trustline") || stderr.includes("missing for account")) {
      console.log(`  ⚠️ Need trustline — adding...`);
      // The player wallet is a contract (C...) address, trustlines are managed by the SAC
      // This error means the player doesn't have a trustline. For contract accounts,
      // the SAC handles this automatically. The error is likely a different issue.
    }
    console.error(`  ❌ Mint failed:`, stderr.substring(0, 200));
    throw new Error(stderr.substring(0, 200));
  }
}

// One-shot mode
if (ONCE_ADDRESS) {
  try {
    const result = await mintPhantom(ONCE_ADDRESS);
    console.log(JSON.stringify(result, null, 2));
    process.exit(0);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

// Server mode
const server = createServer(async (req, res) => {
  // CORS
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method !== "POST" || req.url !== "/") {
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "POST / only" }));
    return;
  }

  let body = "";
  for await (const chunk of req) body += chunk;

  try {
    const { address } = JSON.parse(body);
    if (!address) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Missing address" }));
      return;
    }

    const result = await mintPhantom(address);
    const status = result.error ? 409 : 200;
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(result));
  } catch (err) {
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: err.message }));
  }
});

server.listen(PORT, () => {
  console.log(`\n🚰 PhantomCode Faucet running on http://localhost:${PORT}`);
  console.log(`   POST / with { "address": "C..." } to mint 1,000 PHANTOM\n`);
});
