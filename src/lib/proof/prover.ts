/**
 * Inline proof generation (no web worker).
 *
 * All reference Noir-on-Stellar projects (zk-RPS, escape-temple, noir-playground)
 * generate proofs inline on the main thread. bb.js WASM threading doesn't work
 * reliably inside web workers.
 */

import type { ProofInputs, ProofResult, ProofStage } from "./types";

export interface Prover {
  generateProof(
    inputs: ProofInputs,
    onProgress?: (stage: ProofStage, message: string) => void,
  ): Promise<ProofResult>;
  terminate(): void;
}

/**
 * Build Noir circuit inputs from game state.
 */
function buildCircuitInputs(inputs: ProofInputs): Record<string, unknown> {
  const maxRounds = 10;

  const paddedGuessHashes = Array.from({ length: maxRounds }, (_, i) => {
    if (i < inputs.guessHashes.length) {
      let val = 0n;
      for (let j = 0; j < 32; j++) {
        val = (val << 8n) | BigInt(inputs.guessHashes[i][j]);
      }
      return "0x" + val.toString(16);
    }
    return "0x0";
  });

  const paddedEntropies = Array.from({ length: maxRounds }, (_, i) =>
    i < inputs.roundEntropies.length
      ? "0x" + inputs.roundEntropies[i].toString(16)
      : "0x0",
  );

  const paddedGuesses = Array.from({ length: maxRounds }, (_, i) =>
    i < inputs.guesses.length
      ? inputs.guesses[i].map((d) => d.toString())
      : ["0", "0", "0", "0"],
  );
  const paddedSealFlags = Array.from({ length: maxRounds }, (_, i) =>
    i < inputs.feedbackHistory.length
      ? inputs.feedbackHistory[i].seals
      : [false, false, false, false],
  );
  const paddedEchoFlags = Array.from({ length: maxRounds }, (_, i) =>
    i < inputs.feedbackHistory.length
      ? inputs.feedbackHistory[i].echoes
      : [false, false, false, false],
  );

  return {
    guess_hashes: paddedGuessHashes,
    round_entropies: paddedEntropies,
    num_rounds: inputs.numRounds.toString(),
    won: inputs.won,
    tier_max_guesses: inputs.tierMaxGuesses.toString(),
    guesses: paddedGuesses,
    seal_flags: paddedSealFlags,
    echo_flags: paddedEchoFlags,
  };
}

/**
 * Create a prover that generates proofs inline on the main thread.
 */
export function createProver(): Prover {
  async function generateProof(
    inputs: ProofInputs,
    onProgress?: (stage: ProofStage, message: string) => void,
  ): Promise<ProofResult> {
    onProgress?.("loading", "Loading Noir runtime...");

    // Dynamic imports to avoid bundling WASM in the main chunk
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const noirMod = await import("@noir-lang/noir_js") as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const bbMod = await import("@aztec/bb.js") as any;

    onProgress?.("loading", "Fetching circuit bytecode...");
    const circuitRes = await fetch("/circuits/phantomcode.json");
    if (!circuitRes.ok) {
      throw new Error(`Failed to fetch circuit: ${circuitRes.status}`);
    }
    const circuit = await circuitRes.json();

    onProgress?.("loading", "Initializing proving backend...");

    const Noir = noirMod.Noir ?? noirMod.default?.Noir;
    const UltraHonkBackend = bbMod.UltraHonkBackend ?? bbMod.default?.UltraHonkBackend;

    const noir = new Noir(circuit);
    await noir.init();

    // bb.js 0.87.0: UltraHonkBackend(bytecode, backendOptions?)
    const backend = new UltraHonkBackend(circuit.bytecode);
    await backend.instantiate();

    try {
      onProgress?.("witnessing", "Building witness...");
      const witnessInputs = buildCircuitInputs(inputs);

      onProgress?.("witnessing", "Generating witness...");
      const { witness } = await noir.execute(witnessInputs);

      onProgress?.("proving", "Generating UltraHonk proof...");
      // Use keccak oracle hash for Soroban UltraHonk verifier compatibility
      const proof = await backend.generateProof(witness, { keccak: true });

      onProgress?.("done", "Proof generated successfully");
      return {
        proof: proof.proof,
        publicInputs: proof.publicInputs ?? [],
        verificationKey: new Uint8Array(0),
      };
    } finally {
      if (typeof backend.destroy === "function") await backend.destroy();
    }
  }

  function terminate() {
    // No worker to terminate — inline proving
  }

  return { generateProof, terminate };
}
