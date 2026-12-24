import type { GameMeta } from "../contract";
import { RULES_VERSION, RULES_VERSIONS } from "./rules";

export const meta: GameMeta = {
  id: "blast",
  title: "Slop Blast",
  rules: { current: RULES_VERSION, supported: RULES_VERSIONS },
  modes: { classic: "Classic", daily: "Daily", challenge: "Friend challenge" },
  rankedModes: ["classic", "daily"],
  seededModes: ["daily", "challenge"],
  verification: "replay",
  stats: {
    combo: { label: "Best combo", records: "max", icon: "flame", prefix: "×" },
    lines: {
      label: "Lines cleared",
      records: "sum",
      icon: "grid",
      board: "lines",
    },
  },
  recordsNote: "Device records include Classic, Daily and friend challenges.",
  recordsUpdate: "per-move",
  headlines: [
    "Make a little room.",
    "Find your next move.",
    "One more line?",
    "Let the blocks fall into place.",
    "A fresh grid awaits.",
  ],
};
