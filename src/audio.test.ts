import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function mockAudio(state = "suspended") {
  const oscillators: ReturnType<typeof makeOscillator>[] = [];
  const gains: ReturnType<typeof makeGain>[] = [];
  function makeOscillator() {
    return {
      type: "",
      frequency: { value: 0 },
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
      onended: undefined as (() => void) | undefined,
    };
  }
  function makeGain() {
    return {
      gain: {
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
  }
  const ctx = {
    state,
    currentTime: 2,
    destination: {},
    resume: vi.fn(async () => {
      ctx.state = "running";
    }),
    createOscillator: vi.fn(() => {
      const oscillator = makeOscillator();
      oscillators.push(oscillator);
      return oscillator;
    }),
    createGain: vi.fn(() => {
      const gain = makeGain();
      gains.push(gain);
      return gain;
    }),
  };
  const constructor = vi.fn(function () {
    return ctx;
  });
  vi.stubGlobal("AudioContext", constructor);
  return { ctx, constructor, oscillators, gains };
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("AudioContext", undefined);
  vi.stubGlobal("webkitAudioContext", undefined);
  vi.stubGlobal("navigator", undefined);
});

afterEach(() => vi.unstubAllGlobals());

describe("audio", () => {
  it("does not initialize audio at import time and reuses one context", async () => {
    const { constructor } = mockAudio();
    const { initAudio, unlockAudio } = await import("./audio");
    expect(constructor).not.toHaveBeenCalled();
    expect(initAudio()).toBe(initAudio());
    await unlockAudio();
    await unlockAudio();
    expect(constructor).toHaveBeenCalledTimes(1);
  });

  it("creates and calls resume synchronously inside unlockAudio", async () => {
    const { ctx, constructor } = mockAudio();
    const { unlockAudio } = await import("./audio");
    const result = unlockAudio();
    expect(constructor).toHaveBeenCalledTimes(1);
    expect(ctx.resume).toHaveBeenCalledTimes(1);
    expect(await result).toBe(true);
    expect(ctx.createOscillator).not.toHaveBeenCalled();
  });

  it("waits for resume before creating notes and uses the resumed clock", async () => {
    const { ctx, oscillators } = mockAudio();
    let resolveResume!: () => void;
    ctx.resume.mockImplementation(
      () => new Promise<void>((resolve) => (resolveResume = resolve)),
    );
    const { playSound } = await import("./audio");
    const result = playSound(false, 1);
    expect(ctx.resume).toHaveBeenCalledTimes(1);
    expect(ctx.createOscillator).not.toHaveBeenCalled();
    ctx.currentTime = 7;
    ctx.state = "running";
    resolveResume();
    expect(await result).toBe(true);
    expect(oscillators).toHaveLength(1);
    expect(oscillators[0].start).toHaveBeenCalledWith(7.015);
    expect(oscillators[0].frequency.value).toBe(240);
  });

  it("plays clear notes with bounded pitch and a gentle nonzero envelope", async () => {
    const { ctx, oscillators, gains } = mockAudio("running");
    const { playSound } = await import("./audio");
    expect(await playSound(true, 100)).toBe(true);
    expect(ctx.resume).not.toHaveBeenCalled();
    expect(oscillators).toHaveLength(4);
    oscillators.forEach((oscillator, i) => {
      const time = 2.015 + i * 0.055;
      expect(oscillator.start).toHaveBeenCalledWith(time);
      expect(oscillator.stop).toHaveBeenCalledWith(time + 0.2);
      expect(gains[i].gain.linearRampToValueAtTime).toHaveBeenCalledWith(
        0.12,
        time + 0.008,
      );
      expect(gains[i].connect).toHaveBeenCalledWith(ctx.destination);
      oscillator.onended?.();
      expect(oscillator.disconnect).toHaveBeenCalled();
      expect(gains[i].disconnect).toHaveBeenCalled();
    });
    expect(oscillators[0].frequency.value).toBe(523.25 * 1.2);
  });

  it.each([NaN, Infinity, -10])(
    "keeps combo %s frequencies valid",
    async (combo) => {
      const { oscillators } = mockAudio("running");
      const { playSound } = await import("./audio");
      expect(await playSound(true, combo)).toBe(true);
      expect(oscillators[0].frequency.value).toBe(523.25);
    },
  );

  it("resumes again after an iOS interrupted state", async () => {
    const { ctx, constructor } = mockAudio("running");
    const { unlockAudio, playSound } = await import("./audio");
    expect(await unlockAudio()).toBe(true);
    ctx.state = "interrupted";
    expect(await playSound(false, 1)).toBe(true);
    expect(ctx.resume).toHaveBeenCalledTimes(1);
    expect(constructor).toHaveBeenCalledTimes(1);
  });

  it("does not schedule if resume resolves without a running context", async () => {
    const { ctx } = mockAudio("interrupted");
    ctx.resume.mockImplementation(async () => {});
    const { playSound } = await import("./audio");
    expect(await playSound(false, 1)).toBe(false);
    expect(ctx.createOscillator).not.toHaveBeenCalled();
  });

  it("handles rejected resume without scheduling and permits a later retry", async () => {
    const { ctx } = mockAudio();
    ctx.resume.mockRejectedValueOnce(new Error("NotAllowedError"));
    const { playSound } = await import("./audio");
    expect(await playSound(false, 1)).toBe(false);
    expect(ctx.createOscillator).not.toHaveBeenCalled();
    expect(await playSound(false, 1)).toBe(true);
  });

  it("handles synchronous resume and scheduling exceptions", async () => {
    const { ctx } = mockAudio();
    const { unlockAudio, playSound } = await import("./audio");
    ctx.resume.mockImplementationOnce(() => {
      throw new Error("resume failed");
    });
    expect(await unlockAudio()).toBe(false);
    ctx.createOscillator.mockImplementationOnce(() => {
      throw new Error("audio unavailable");
    });
    expect(await playSound(false, 1)).toBe(false);
  });

  it("replaces a closed context", async () => {
    const { ctx, constructor } = mockAudio();
    const { initAudio } = await import("./audio");
    initAudio();
    ctx.state = "closed";
    initAudio();
    expect(constructor).toHaveBeenCalledTimes(2);
  });

  it("supports the legacy WebKit constructor", async () => {
    const { constructor } = mockAudio();
    vi.stubGlobal("AudioContext", undefined);
    vi.stubGlobal("webkitAudioContext", constructor);
    const { unlockAudio } = await import("./audio");
    expect(await unlockAudio()).toBe(true);
  });

  it("handles missing Web Audio or a throwing constructor", async () => {
    const { initAudio, unlockAudio, playSound, testSound } =
      await import("./audio");
    expect(initAudio()).toBeUndefined();
    expect(await unlockAudio()).toBe(false);
    expect(await playSound(false, 1)).toBe(false);
    expect(await testSound()).toBe(false);
    vi.stubGlobal(
      "AudioContext",
      vi.fn(function () {
        throw new Error("not available");
      }),
    );
    expect(await unlockAudio()).toBe(false);
  });

  it("provides an actual audible-note preview", async () => {
    const { oscillators, gains } = mockAudio();
    const { testSound } = await import("./audio");
    expect(await testSound()).toBe(true);
    expect(oscillators).toHaveLength(1);
    expect(oscillators[0].start).toHaveBeenCalled();
    expect(gains[0].gain.linearRampToValueAtTime).toHaveBeenCalledWith(
      0.12,
      2.023,
    );
  });
});

describe("haptics", () => {
  it("reports unsupported without navigator or vibrate, without DOM workarounds", async () => {
    const { isHapticsSupported, vibratePlacement } = await import("./audio");
    expect(isHapticsSupported()).toBe(false);
    expect(vibratePlacement(false)).toBe(false);
    vi.stubGlobal("navigator", {});
    expect(isHapticsSupported()).toBe(false);
    expect(vibratePlacement(true)).toBe(false);
  });

  it("uses actual capability, preserves the receiver and returns the API result", async () => {
    const navigatorMock = {
      userAgent: "iPhone",
      vibrate: vi.fn(function (this: unknown) {
        expect(this).toBe(navigatorMock);
        return true;
      }),
    };
    vi.stubGlobal("navigator", navigatorMock);
    const { isHapticsSupported, vibratePlacement } = await import("./audio");
    expect(isHapticsSupported()).toBe(true);
    expect(vibratePlacement(false)).toBe(true);
    expect(navigatorMock.vibrate).toHaveBeenCalledWith(8);
    expect(vibratePlacement(true)).toBe(true);
    expect(navigatorMock.vibrate).toHaveBeenCalledWith([15, 25, 25]);
    navigatorMock.vibrate.mockReturnValue(false);
    expect(vibratePlacement(false)).toBe(false);
    navigatorMock.vibrate.mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(vibratePlacement(true)).toBe(false);
  });
});
