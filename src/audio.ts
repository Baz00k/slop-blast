let context: AudioContext | undefined;

/** Lazily create one context. Does not change the caller's sound preference. */
export function initAudio(): AudioContext | undefined {
  try {
    if (!context || context.state === "closed") {
      const AudioContextClass =
        globalThis.AudioContext ??
        (
          globalThis as typeof globalThis & {
            webkitAudioContext?: typeof AudioContext;
          }
        ).webkitAudioContext;
      if (!AudioContextClass) return undefined;
      context = new AudioContextClass();
    }
    return context;
  } catch {
    return undefined;
  }
}

/**
 * Call directly from the user's pointer/key/sound-toggle handler, before any
 * await or deferred placement work. Creation and resume happen synchronously;
 * only checking the result waits. Retry on gestures after an iOS interruption.
 */
export async function unlockAudio(): Promise<boolean> {
  try {
    const ctx = initAudio();
    if (!ctx) return false;
    if (ctx.state !== "running") await ctx.resume();
    return ctx.state === "running";
  } catch {
    return false;
  }
}

/** Returns whether notes were scheduled, not whether the device was audible. */
export async function playSound(
  clear: boolean,
  combo: number,
): Promise<boolean> {
  try {
    const ctx = initAudio();
    if (!(await unlockAudio()) || !ctx || ctx !== context) return false;
    // Re-check after the await: backgrounding can interrupt even a running ctx.
    if (ctx.state !== "running") return false;
    const notes = clear ? [523.25, 659.25, 783.99, 1046.5] : [240];
    const start = ctx.currentTime + 0.015;
    const pitch = Number.isFinite(combo)
      ? 1 + Math.max(0, Math.min(combo - 1, 8)) * 0.025
      : 1;
    notes.forEach((hz, i) => {
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      const time = start + i * 0.055;
      oscillator.type = "sine";
      oscillator.frequency.value = hz * (clear ? pitch : 1);
      gain.gain.setValueAtTime(0, time);
      gain.gain.linearRampToValueAtTime(0.12, time + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.001, time + 0.18);
      gain.gain.linearRampToValueAtTime(0, time + 0.2);
      oscillator.connect(gain);
      gain.connect(ctx.destination);
      oscillator.onended = () => {
        try {
          oscillator.disconnect();
          gain.disconnect();
        } catch {
          // Cleanup must not affect gameplay either.
        }
      };
      oscillator.start(time);
      oscillator.stop(time + 0.2);
    });
    return true;
  } catch {
    /* Sound is optional on browsers that restrict Web Audio. */
    return false;
  }
}

/** An audible, short placement-note preview; invoke only when sound is wanted. */
export function testSound(): Promise<boolean> {
  return playSound(false, 1);
}

/** API availability only: hardware and system settings can still block it. */
export function isHapticsSupported(): boolean {
  return (
    typeof navigator !== "undefined" && typeof navigator.vibrate === "function"
  );
}

/** No hidden-checkbox/iOS fallback: return the actual Vibration API result. */
export function vibratePlacement(clear: boolean): boolean {
  try {
    return isHapticsSupported()
      ? navigator.vibrate(clear ? [15, 25, 25] : 8)
      : false;
  } catch {
    return false;
  }
}
