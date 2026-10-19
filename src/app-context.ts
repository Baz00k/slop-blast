import { createContext, useContext } from "react";
import type { RulesVersion } from "./game/engine";
import type { Appearance } from "./skins";
import type { Settings, Stats } from "./storage";
import type { AccountController } from "./social/useAccount";
import type { GameSocialController } from "./social/useGameSocial";

/** What the persistent game shell lends the pages rendered in its outlet. */
export type AppContextValue = {
  account: AccountController;
  /** False once the server says it has no accounts. */
  accountsEnabled: boolean;
  social: GameSocialController;
  records: Stats | null;
  recordsUnavailable: "offline" | "sync" | null;
  settings: Settings;
  setSettings: (settings: Settings) => void;
  appearance: Appearance;
  setAppearance: (appearance: Appearance) => void;
  rulesVersion: RulesVersion;
  install?: () => void;
  update: {
    needRefresh: boolean;
    offlineReady: boolean;
    apply: () => void;
    dismiss: () => void;
  };
};

// The game shell provides this around every page.
export const AppContext = createContext<AppContextValue>(null!);

export const useApp = () => useContext(AppContext);
