/**
 * Procedural sound effects using Web Audio API.
 * All sounds are synthesized -- no audio files needed.
 */

type SFXType = "tap" | "place" | "submit" | "seal" | "win" | "lose" | "delete" | "error";

let audioCtx: AudioContext | null = null;

export function initAudio(): void {
  if (audioCtx) return;
  try {
    audioCtx = new (
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    )();
  } catch {
    // AudioContext may not be available
  }
}

export function playSFX(type: SFXType): void {
  if (!audioCtx) return;
  try {
    const ctx = audioCtx;

    // Win uses multiple oscillators — handle separately to avoid orphan nodes
    if (type === "win") {
      const notes = [523, 659, 784, 1047]; // C5, E5, G5, C6
      const offsets = [0, 0.12, 0.24, 0.36];
      for (let i = 0; i < notes.length; i++) {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = "sine";
        o.frequency.value = notes[i];
        g.gain.setValueAtTime(0.12, ctx.currentTime + offsets[i]);
        g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + offsets[i] + 0.3);
        o.connect(g);
        g.connect(ctx.destination);
        o.start(ctx.currentTime + offsets[i]);
        o.stop(ctx.currentTime + offsets[i] + 0.3);
      }
      return;
    }

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    switch (type) {
      case "tap":
        osc.type = "sine";
        osc.frequency.value = 600;
        gain.gain.setValueAtTime(0.08, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.06);
        osc.start();
        osc.stop(ctx.currentTime + 0.06);
        break;

      case "place":
        osc.type = "triangle";
        osc.frequency.value = 800;
        gain.gain.setValueAtTime(0.1, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.1);
        osc.start();
        osc.stop(ctx.currentTime + 0.1);
        break;

      case "submit":
        osc.type = "sine";
        osc.frequency.setValueAtTime(500, ctx.currentTime);
        osc.frequency.linearRampToValueAtTime(900, ctx.currentTime + 0.15);
        gain.gain.setValueAtTime(0.12, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.2);
        osc.start();
        osc.stop(ctx.currentTime + 0.2);
        break;

      case "seal":
        osc.type = "sine";
        osc.frequency.setValueAtTime(800, ctx.currentTime);
        osc.frequency.linearRampToValueAtTime(1200, ctx.currentTime + 0.15);
        gain.gain.setValueAtTime(0.15, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.3);
        osc.start();
        osc.stop(ctx.currentTime + 0.3);
        break;

      case "lose":
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(300, ctx.currentTime);
        osc.frequency.linearRampToValueAtTime(100, ctx.currentTime + 0.4);
        gain.gain.setValueAtTime(0.08, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.5);
        osc.start();
        osc.stop(ctx.currentTime + 0.5);
        break;

      case "delete":
        osc.type = "sine";
        osc.frequency.value = 350;
        gain.gain.setValueAtTime(0.06, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.05);
        osc.start();
        osc.stop(ctx.currentTime + 0.05);
        break;

      case "error":
        osc.type = "square";
        osc.frequency.value = 200;
        gain.gain.setValueAtTime(0.08, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.15);
        osc.start();
        osc.stop(ctx.currentTime + 0.15);
        break;
    }
  } catch {
    // SFX playback is best-effort
  }
}
