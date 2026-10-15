let context: AudioContext | undefined;
export function playSound(clear: boolean, combo: number) {
  try {
    context ??= new AudioContext();
    void context.resume();
    const ctx = context;
    const notes = clear ? [523.25, 659.25, 783.99, 1046.5] : [240];
    notes.forEach((hz, i) => {
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      const time = ctx.currentTime + i * 0.055;
      oscillator.type = "sine";
      oscillator.frequency.value =
        hz * (clear ? 1 + Math.min(combo - 1, 8) * 0.025 : 1);
      gain.gain.setValueAtTime(0, time);
      gain.gain.linearRampToValueAtTime(0.065, time + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.001, time + 0.18);
      oscillator.connect(gain);
      gain.connect(ctx.destination);
      oscillator.start(time);
      oscillator.stop(time + 0.2);
    });
  } catch {
    /* Sound is optional on browsers that restrict Web Audio. */
  }
}
