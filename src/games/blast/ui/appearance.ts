import { gamePreferences } from "../../../shell/preferences";
import { validAppearance, type Appearance } from "./skins";

export const appearance = gamePreferences<Appearance>(
  "blast",
  "appearance",
  { skin: "gem", autoSkins: true },
  validAppearance,
);
