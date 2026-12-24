import { createContext, useContext } from "react";
import type { GameMeta } from "../games/contract";
import type { BaseRun } from "../games/game";
import type { Records } from "../games/records";
import type { Settings } from "../storage";
import type { AccountController } from "../social/useAccount";
import type { GameSocialController } from "../social/useGameSocial";

/** What outlives any one game: the account, preferences and installation. */
export type PlatformContextValue = {
  account: AccountController;
  /** False once the server says it has no accounts. */
  accountsEnabled: boolean;
  settings: Settings;
  setSettings: (settings: Settings) => void;
  install?: () => void;
  update: {
    needRefresh: boolean;
    offlineReady: boolean;
    apply: () => void;
    dismiss: () => void;
  };
};
/** The game behind the current page, lent to its board frame and to pages. */
export type AppContextValue = PlatformContextValue & {
  game: GameMeta;
  social: GameSocialController;
  records: Records | null;
  recordsUnavailable: "offline" | "sync" | null;
  mode: string;
  run: BaseRun;
  /** The best before this run ended, or null when there is none to compare. */
  previousBest: number | null;
  /** Whether the board, rather than a page or a dialog, is in front. */
  boardInFront: boolean;
  restart: () => void;
  askRestart: () => void;
};

// The shell provides this around every board and page.
export const AppContext = createContext<AppContextValue>(null!);

export const useApp = () => useContext(AppContext);
