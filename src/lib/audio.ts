/**
 * Procedural sound effects using Web Audio API.
 * All sounds are synthesized -- no audio files needed.
 */

type SFXType = "tap" | "place" | "submit" | "seal" | "win" | "lose" | "delete" | "error";

let audioCtx: AudioContext | null = null;
let resumePromise: Promise<void> | null = null;
let contextPrimed = false;

function getAudioContext(): AudioContext | null {
  if (audioCtx) return audioCtx;

  try {
    audioCtx = new (
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    )();
  } catch {
    audioCtx = null;
  }

  return audioCtx;
}

function primeAudioContext(ctx: AudioContext): void {
  if (contextPrimed) return;

  try {
    const buffer = ctx.createBuffer(1, 1, 22050);
    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    source.buffer = buffer;
    gain.gain.value = 0.00001;
    source.connect(gain);
    gain.connect(ctx.destination);
    source.start();
    contextPrimed = true;
  } catch {
    // Priming is best-effort
  }
}

function resumeAudioContext(ctx: AudioContext): Promise<void> {
  if (ctx.state === "running") {
    primeAudioContext(ctx);
    return Promise.resolve();
  }

  if (!resumePromise) {
    resumePromise = ctx
      .resume()
      .catch(() => {
        // Resume is best-effort
      })
      .then(() => {
        if (ctx.state === "running") {
          primeAudioContext(ctx);
        }
      })
      .finally(() => {
        resumePromise = null;
      });
  }

  return resumePromise;
}

function playSynthSFX(ctx: AudioContext, type: SFXType): void {
  const startAt = ctx.currentTime + 0.005;

  // Win uses multiple oscillators — handle separately to avoid orphan nodes
  if (type === "win") {
    const notes = [523, 659, 784, 1047]; // C5, E5, G5, C6
    const offsets = [0, 0.12, 0.24, 0.36];
    for (let i = 0; i < notes.length; i++) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "sine";
      o.frequency.value = notes[i];
      g.gain.setValueAtTime(0.12, startAt + offsets[i]);
      g.gain.exponentialRampToValueAtTime(0.001, startAt + offsets[i] + 0.3);
      o.connect(g);
      g.connect(ctx.destination);
      o.start(startAt + offsets[i]);
      o.stop(startAt + offsets[i] + 0.3);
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
      gain.gain.setValueAtTime(0.08, startAt);
      gain.gain.exponentialRampToValueAtTime(0.001, startAt + 0.06);
      osc.start(startAt);
      osc.stop(startAt + 0.06);
      break;

    case "place":
      osc.type = "triangle";
      osc.frequency.value = 800;
      gain.gain.setValueAtTime(0.1, startAt);
      gain.gain.exponentialRampToValueAtTime(0.001, startAt + 0.1);
      osc.start(startAt);
      osc.stop(startAt + 0.1);
      break;

    case "submit":
      osc.type = "sine";
      osc.frequency.setValueAtTime(500, startAt);
      osc.frequency.linearRampToValueAtTime(900, startAt + 0.15);
      gain.gain.setValueAtTime(0.12, startAt);
      gain.gain.exponentialRampToValueAtTime(0.001, startAt + 0.2);
      osc.start(startAt);
      osc.stop(startAt + 0.2);
      break;

    case "seal":
      osc.type = "sine";
      osc.frequency.setValueAtTime(800, startAt);
      osc.frequency.linearRampToValueAtTime(1200, startAt + 0.15);
      gain.gain.setValueAtTime(0.15, startAt);
      gain.gain.exponentialRampToValueAtTime(0.001, startAt + 0.3);
      osc.start(startAt);
      osc.stop(startAt + 0.3);
      break;

    case "lose":
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(300, startAt);
      osc.frequency.linearRampToValueAtTime(100, startAt + 0.4);
      gain.gain.setValueAtTime(0.08, startAt);
      gain.gain.exponentialRampToValueAtTime(0.001, startAt + 0.5);
      osc.start(startAt);
      osc.stop(startAt + 0.5);
      break;

    case "delete":
      osc.type = "sine";
      osc.frequency.value = 350;
      gain.gain.setValueAtTime(0.06, startAt);
      gain.gain.exponentialRampToValueAtTime(0.001, startAt + 0.05);
      osc.start(startAt);
      osc.stop(startAt + 0.05);
      break;

    case "error":
      osc.type = "square";
      osc.frequency.value = 200;
      gain.gain.setValueAtTime(0.08, startAt);
      gain.gain.exponentialRampToValueAtTime(0.001, startAt + 0.15);
      osc.start(startAt);
      osc.stop(startAt + 0.15);
      break;
  }
}

export function initAudio(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  void resumeAudioContext(ctx);
}

export function playSFX(type: SFXType): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    if (ctx.state === "running") {
      primeAudioContext(ctx);
      playSynthSFX(ctx, type);
      return;
    }

    void resumeAudioContext(ctx).then(() => {
      if (audioCtx === ctx && ctx.state === "running") {
        playSynthSFX(ctx, type);
      }
    });
  } catch {
    // SFX playback is best-effort
  }
}
