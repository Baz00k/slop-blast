import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { startupStyles, startupThemeScript } from "./startup";

function prepaint(raw: string | null, blocked = false, hasMeta = true) {
  const reads: string[] = [];
  const root = { dataset: { theme: "classic" } };
  let color = "#0e1730";
  const meta = {
    setAttribute(name: string, value: string) {
      if (name === "content") color = value;
      else {
        expect(name).toBe("name");
        expect(value).toBe("theme-color");
      }
    },
  };
  runInNewContext(startupThemeScript, {
    localStorage: {
      getItem(key: string) {
        reads.push(key);
        if (blocked) throw new Error("Storage blocked");
        return raw;
      },
    },
    document: {
      documentElement: root,
      querySelector(selector: string) {
        expect(selector).toBe('meta[name="theme-color"]');
        return hasMeta ? meta : null;
      },
      createElement: (tag: string) => {
        expect(tag).toBe("meta");
        return meta;
      },
      head: {
        appendChild: (node: unknown) => {
          expect(node).toBe(meta);
        },
      },
    },
  });
  return { theme: root.dataset.theme, color, reads };
}

describe("anonymous prepaint theme bootstrap", () => {
  it.each([
    ["classic", "#0e1730"],
    ["bloom", "#f6eee7"],
    ["mono", "#0a151e"],
  ])("applies %s before the browser game is imported", (theme, color) => {
    expect(
      prepaint(JSON.stringify({ theme, sound: false, haptics: true })),
    ).toEqual({ theme, color, reads: ["slop:alpha3:settings"] });
  });

  it.each([
    null,
    "{",
    "null",
    "[]",
    '"bloom"',
    "42",
    '{"theme":"bloom"}',
    '{"theme":"bloom","sound":"yes","haptics":true}',
    '{"theme":"mono","sound":true,"haptics":null}',
    '{"theme":"unknown","sound":false,"haptics":true}',
    '{"theme":"__proto__","sound":false,"haptics":true}',
    JSON.stringify({
      theme: '</script><script>alert("not a palette")</script>',
      sound: false,
      haptics: true,
    }),
  ])("uses the settings fallback for malformed preferences: %s", (raw) => {
    expect(prepaint(raw)).toEqual({
      theme: "classic",
      color: "#0e1730",
      reads: ["slop:alpha3:settings"],
    });
  });

  it("handles denied storage without reading account or game data", () => {
    expect(prepaint(null, true)).toEqual({
      theme: "classic",
      color: "#0e1730",
      reads: ["slop:alpha3:settings"],
    });
  });

  it("also tolerates an unavailable localStorage global", () => {
    const root = { dataset: {} };
    expect(() =>
      runInNewContext(startupThemeScript, {
        document: {
          documentElement: root,
          querySelector: () => ({ setAttribute() {} }),
        },
      }),
    ).not.toThrow();
    expect(root.dataset).toEqual({ theme: "classic" });
  });

  it("does not require the meta tag and never serializes stored input", () => {
    expect(() => prepaint(null, false, false)).not.toThrow();
    expect(startupThemeScript).not.toMatch(/<\/script/i);
    expect(startupStyles).toContain("var(--page,var(--startup-page))");
    expect(startupStyles).toContain(".game-shell-status{");
    expect(startupStyles).toContain("clip-path:inset(50%)");
  });
});
