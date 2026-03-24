import { useCallback } from "react";
import { initAudio, playSFX } from "@/lib/audio";

type SFXType = "tap" | "place" | "submit" | "seal" | "win" | "lose" | "delete" | "error";

export function useAudio() {
  const ensureInit = useCallback(() => {
    initAudio();
  }, []);

  const play = useCallback(
    (type: SFXType) => {
      ensureInit();
      playSFX(type);
    },
    [ensureInit],
  );

  return { playSFX: play, initAudio: ensureInit };
}
