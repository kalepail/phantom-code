/**
 * Code generation cross-language parity check.
 *
 * Derives a code from entropy=42 with empty constraints using the TS engine,
 * then compares with the known value from the Noir circuit test.
 *
 * Run: npx tsx scripts/test-codegen-parity.ts
 */

import { BarretenbergSync, Fr } from "@aztec/bb.js";

// --- Inline the minimal logic needed (avoid import path alias issues) ---

function fieldBytesToBigint(bytes: Uint8Array): bigint {
  let result = 0n;
  for (let i = 0; i < 32; i++) {
    result = (result << 8n) | BigInt(bytes[i]);
  }
  return result;
}

function poseidon2Hash(...inputs: bigint[]): bigint {
  const bb = BarretenbergSync.getSingleton();
  const fieldInputs = inputs.map((i) => new Fr(i));
  const result: Fr = bb.poseidon2Hash(fieldInputs);
  return fieldBytesToBigint(new Uint8Array(result.toBuffer()));
}

const CODE_LEN = 4;
const NUM_DIGITS = 10;

interface ConstraintState {
  lockedPositions: boolean[];
  phantomCode: number[];
  confirmedDigits: Set<number>;
  confirmedAbsent: Set<string>;
  globallyAbsent: Set<number>;
}

/**
 * Derive code from entropy + constraints.
 * This is a direct copy of src/lib/game/codegen.ts::deriveCodeFromEntropy
 * to avoid path alias resolution issues in standalone scripts.
 */
function deriveCodeFromEntropy(entropy: bigint, state: ConstraintState): number[] {
  const code: number[] = [0, 0, 0, 0];
  const assigned: boolean[] = [false, false, false, false];

  const lockedPos = state.lockedPositions;
  const lockedDigit: number[] = [];
  for (let i = 0; i < CODE_LEN; i++) {
    lockedDigit.push(lockedPos[i] ? state.phantomCode[i] : 0);
  }

  const confirmed: boolean[] = Array(NUM_DIGITS).fill(false);
  for (const d of state.confirmedDigits) {
    confirmed[d] = true;
  }

  const everPositive: boolean[] = [...confirmed];

  const forbiddenPair: boolean[][] = Array.from({ length: CODE_LEN }, () =>
    Array(NUM_DIGITS).fill(false),
  );
  for (const key of state.confirmedAbsent) {
    const [posStr, digitStr] = key.split(":");
    forbiddenPair[Number(posStr)][Number(digitStr)] = true;
  }

  const digitGuessed: boolean[] = Array(NUM_DIGITS).fill(false);
  for (const d of state.globallyAbsent) {
    digitGuessed[d] = true;
  }
  for (const d of state.confirmedDigits) {
    digitGuessed[d] = true;
  }
  for (let p = 0; p < CODE_LEN; p++) {
    for (let d = 0; d < NUM_DIGITS; d++) {
      if (forbiddenPair[p][d]) {
        digitGuessed[d] = true;
      }
    }
  }

  // Phase 0: Copy locked positions
  for (let p = 0; p < CODE_LEN; p++) {
    if (lockedPos[p]) {
      code[p] = lockedDigit[p];
      assigned[p] = true;
    }
  }

  // Phase 1: Place confirmed digits at valid unlocked positions
  for (let d = 0; d < NUM_DIGITS; d++) {
    if (!confirmed[d]) continue;

    let alreadyPlaced = false;
    for (let p = 0; p < CODE_LEN; p++) {
      if (lockedPos[p] && lockedDigit[p] === d) {
        alreadyPlaced = true;
        break;
      }
    }
    if (alreadyPlaced) continue;

    const validPositions: number[] = [];
    for (let p = 0; p < CODE_LEN; p++) {
      if (!assigned[p] && !forbiddenPair[p][d]) {
        validPositions.push(p);
      }
    }

    if (validPositions.length > 0) {
      const hash = poseidon2Hash(entropy, BigInt(d));
      const raw = Number(hash & 0xffn);
      const idx = raw % validPositions.length;
      const pos = validPositions[idx];
      code[pos] = d;
      assigned[pos] = true;
    }
  }

  // Phase 2: Fill remaining positions with allowed digits
  for (let p = 0; p < CODE_LEN; p++) {
    if (assigned[p]) continue;

    const allowed: number[] = [];
    for (let d = 0; d < NUM_DIGITS; d++) {
      const globallyForbidden = digitGuessed[d] && !everPositive[d];
      if (!globallyForbidden && !forbiddenPair[p][d]) {
        allowed.push(d);
      }
    }

    if (allowed.length > 0) {
      const hash = poseidon2Hash(entropy, BigInt(p + 10));
      const raw = Number(hash & 0xffn);
      const idx = raw % allowed.length;
      code[p] = allowed[idx];
    }
    assigned[p] = true;
  }

  return code;
}

async function main() {
  console.log("Initializing Barretenberg...");
  await BarretenbergSync.initSingleton();

  // Empty constraint state
  const emptyState: ConstraintState = {
    lockedPositions: [false, false, false, false],
    phantomCode: [0, 0, 0, 0],
    confirmedDigits: new Set(),
    confirmedAbsent: new Set(),
    globallyAbsent: new Set(),
  };

  const entropy = 42n;
  const code = deriveCodeFromEntropy(entropy, emptyState);

  console.log("\n=== Codegen Parity Check ===");
  console.log(`Entropy: ${entropy}`);
  console.log(`TS code: [${code.join(", ")}]`);

  // Expected from Noir test (test_codegen_known_value):
  // code = [2, 9, 5, 3]
  const noirExpected = [2, 9, 5, 3];
  console.log(`Noir expected: [${noirExpected.join(", ")}]`);

  const match = code.every((v, i) => v === noirExpected[i]);

  if (match) {
    console.log("\nPARITY CHECK: PASS -- TS and Noir produce identical codes");
  } else {
    console.error("\nPARITY CHECK: FAIL -- code mismatch!");
    console.error(`  TS:   [${code.join(", ")}]`);
    console.error(`  Noir: [${noirExpected.join(", ")}]`);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
