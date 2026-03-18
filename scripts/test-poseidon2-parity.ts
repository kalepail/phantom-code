/**
 * Poseidon2 cross-language parity check.
 *
 * Computes poseidon2Hash([42, 99]) using Barretenberg (TS side)
 * and compares with the known value from the Noir circuit test.
 *
 * Run: npx tsx scripts/test-poseidon2-parity.ts
 */

import { BarretenbergSync, Fr } from "@aztec/bb.js";

function fieldBytesToBigint(bytes: Uint8Array): bigint {
  let result = 0n;
  for (let i = 0; i < 32; i++) {
    result = (result << 8n) | BigInt(bytes[i]);
  }
  return result;
}

async function main() {
  console.log("Initializing Barretenberg...");
  await BarretenbergSync.initSingleton();
  const bb = BarretenbergSync.getSingleton();

  // Compute poseidon2Hash([42, 99]) -- same as Noir's poseidon2_hash([42, 99], 2)
  const inputs = [new Fr(42n), new Fr(99n)];
  const result: Fr = bb.poseidon2Hash(inputs);
  const hashBigint = fieldBytesToBigint(new Uint8Array(result.toBuffer()));

  const hashHex = "0x" + hashBigint.toString(16).padStart(64, "0");
  const hashDec = hashBigint.toString(10);

  console.log("\n=== Poseidon2 Parity Check ===");
  console.log(`Input: [42, 99]`);
  console.log(`TS result (hex): ${hashHex}`);
  console.log(`TS result (dec): ${hashDec}`);

  // Expected value from Noir test (test_poseidon2_known_value):
  // 0x08880ed96adc902ecd83221346d476db5ceaf3ce9af51bc291396b3ee80a0f09
  const noirExpectedHex = "0x08880ed96adc902ecd83221346d476db5ceaf3ce9af51bc291396b3ee80a0f09";
  const noirExpected = BigInt(noirExpectedHex);

  console.log(`\nNoir expected (hex): ${noirExpectedHex}`);
  console.log(`Noir expected (dec): ${noirExpected.toString(10)}`);

  if (hashBigint === noirExpected) {
    console.log("\nPARITY CHECK: PASS -- TS and Noir produce identical Poseidon2 hashes");
  } else {
    console.error("\nPARITY CHECK: FAIL -- hash mismatch!");
    console.error(`  TS:   ${hashHex}`);
    console.error(`  Noir: ${noirExpectedHex}`);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
