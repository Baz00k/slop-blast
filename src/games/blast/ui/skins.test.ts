import { describe, expect, it } from "vitest";
import { nextSkin, skins, validAppearance, type Skin } from "./skins";

describe("independent block cosmetics", () => {
  it("cycles every skin without duplicates before returning to gems", () => {
    let skin: Skin = skins[0].id;
    const visited = new Set<string>();
    for (let i = 0; i < skins.length; i++) {
      visited.add(skin);
      skin = nextSkin(skin);
    }
    expect(visited.size).toBe(skins.length);
    expect(skin).toBe("gem");
  });
  it("validates stored appearance preferences", () => {
    expect(validAppearance({ skin: "candy", autoSkins: true })).toBe(true);
    for (const value of [
      null,
      {},
      { skin: "unknown", autoSkins: true },
      { skin: "gem", autoSkins: "yes" },
    ])
      expect(validAppearance(value)).toBe(false);
  });
});
