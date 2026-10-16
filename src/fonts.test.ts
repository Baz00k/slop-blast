import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("shares font startup across concurrent calls and remounts", async () => {
  const load = vi.fn(async function (this: FontFace) {
    return this;
  });
  const add = vi.fn();
  class TestFontFace {
    load = load;
  }
  vi.stubGlobal("FontFace", TestFontFace);
  vi.stubGlobal("document", { fonts: { add } });
  const { recoverFonts } = await import("./fonts");
  await Promise.all([recoverFonts(), recoverFonts()]);
  await recoverFonts();
  expect(load).toHaveBeenCalledTimes(4);
  expect(add).toHaveBeenCalledTimes(4);
});

it("bounds failed font loads and never adds failed faces", async () => {
  const load = vi.fn().mockRejectedValue(new Error("Offline"));
  const add = vi.fn();
  class TestFontFace {
    load = load;
  }
  vi.stubGlobal("FontFace", TestFontFace);
  vi.stubGlobal("document", { fonts: { add } });
  const { recoverFonts } = await import("./fonts");
  await Promise.all([recoverFonts(), recoverFonts()]);
  await recoverFonts();
  expect(load).toHaveBeenCalledTimes(8);
  expect(add).not.toHaveBeenCalled();
});

it("keeps optional font API failures out of the unhandled rejection path", async () => {
  vi.stubGlobal("FontFace", class {});
  vi.stubGlobal("document", {
    get fonts() {
      throw new Error("Font API unavailable");
    },
  });
  const { recoverFonts } = await import("./fonts");
  await expect(recoverFonts()).resolves.toBeUndefined();
});
