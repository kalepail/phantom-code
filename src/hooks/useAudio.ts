import { useCallback, useRef } from "react";
import { initAudio, playSFX } from "@/lib/audio";

type SFXType = "tap" | "place" | "submit" | "seal" | "win" | "lose" | "delete" | "error";

export function useAudio() {
  const initialized = useRef(false);

  const ensureInit = useCallback(() => {
    if (!initialized.current) {
      initAudio();
      initialized.current = true;
    }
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
