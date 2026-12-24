export const skins = [
  { id: "gem", name: "Gems", caption: "Classic beveled blocks" },
  { id: "jelly", name: "Jellies", caption: "Soft & glossy" },
  { id: "candy", name: "Candy", caption: "A little extra color" },
  { id: "pixel", name: "Pixels", caption: "A tiny arcade" },
  { id: "cheese", name: "Cheese", caption: "Swiss-style holes" },
  { id: "fuzzy", name: "Fuzzy", caption: "Soft little fibers" },
  { id: "glass", name: "Glass", caption: "Translucent facets" },
  { id: "slime", name: "Slime", caption: "Glossy green goo" },
  { id: "single", name: "Single color", caption: "One cool shade" },
  { id: "rainbow", name: "Rainbow", caption: "A spectrum in every square" },
  { id: "leather", name: "Leather", caption: "Stitched and textured" },
] as const;
export type Skin = (typeof skins)[number]["id"];
export type Appearance = { skin: Skin; autoSkins: boolean };
export function validAppearance(value: unknown): value is Appearance {
  return (
    typeof value === "object" &&
    value !== null &&
    "skin" in value &&
    skins.some((skin) => skin.id === value.skin) &&
    "autoSkins" in value &&
    typeof value.autoSkins === "boolean"
  );
}
export function nextSkin(current: Skin): Skin {
  return skins[
    (skins.findIndex((skin) => skin.id === current) + 1) % skins.length
  ].id;
}
