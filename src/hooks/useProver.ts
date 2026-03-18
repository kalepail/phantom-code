import { useState, useCallback, useRef, useEffect } from "react";
import { createProver } from "@/lib/proof";
import type { Prover, ProofInputs, ProofResult, ProofStage } from "@/lib/proof";

interface ProverState {
  proving: boolean;
  proofResult: ProofResult | null;
  error: string | null;
  stage: ProofStage | null;
  stageMessage: string | null;
}

/**
 * React hook for browser-side ZK proof generation (inline, no worker).
 */
export function useProver() {
  const proverRef = useRef<Prover | null>(null);

  const [state, setState] = useState<ProverState>({
    proving: false,
    proofResult: null,
    error: null,
    stage: null,
    stageMessage: null,
  });

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      proverRef.current?.terminate();
      proverRef.current = null;
    };
  }, []);

  const generateProof = useCallback(
    async (inputs: ProofInputs): Promise<ProofResult> => {
      // Lazily create prover
      if (!proverRef.current) {
        proverRef.current = createProver();
      }

      setState({
        proving: true,
        proofResult: null,
        error: null,
        stage: "loading",
        stageMessage: "Initializing...",
      });

      try {
        const result = await proverRef.current.generateProof(
          inputs,
          (stage, message) => {
            setState((prev) => ({
              ...prev,
              stage,
              stageMessage: message,
            }));
          },
        );

        setState({
          proving: false,
          proofResult: result,
          error: null,
          stage: "done",
          stageMessage: "Proof generated",
        });

        return result;
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "Proof generation failed";
        setState({
          proving: false,
          proofResult: null,
          error: message,
          stage: null,
          stageMessage: null,
        });
        throw err;
      }
    },
    [],
  );

  const clearProof = useCallback(() => {
    setState({
      proving: false,
      proofResult: null,
      error: null,
      stage: null,
      stageMessage: null,
    });
  }, []);

  return {
    ...state,
    generateProof,
    clearProof,
  };
}
