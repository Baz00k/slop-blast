import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useRouter } from "@tanstack/react-router";
import { useRegisterSW } from "virtual:pwa-register/react";
import { unlockAudio } from "../audio";
import { lastGame } from "../games/last-game";
import { games } from "../games/registry";
import { isStandalone } from "../install";
import { forgetWelcome, moveAddress, readWelcome } from "../moved";
import { gameTarget } from "../navigation";
import { useAccount } from "../social/useAccount";
import { loadSettings, save } from "../storage";
import type { PlatformContextValue } from "./app-context";
import GameHost, { type Panel } from "./GameHost";
import { useInstall } from "./useInstall";

/** Everything that outlives a game. GameHost draws the page around it. */
export default function App() {
  const router = useRouter();
  const [active, setActive] = useState(
    () => gameTarget(router.state.matches)?.game ?? lastGame(),
  );
  const [settings, setSettings] = useState(loadSettings);
  const [panel, setPanel] = useState<Panel>(null);
  const settingsRef = useRef(settings);
  useLayoutEffect(() => {
    settingsRef.current = settings;
  }, [settings]);
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    offlineReady: [offlineReady, setOfflineReady],
    updateServiceWorker,
  } = useRegisterSW();
  const account = useAccount();
  // Switching games must not strand unsent scores or saves. Signing out, going
  // offline or opening that game here stops its background work at once.
  const { call, ready, online } = account;
  const owner = account.session?.user?.id;
  useEffect(() => {
    if (games.length < 2 || !owner || !ready || !online) return;
    const controller = new AbortController();
    import("../social/background")
      .then(({ syncOthers }) =>
        syncOthers(active, owner, call, controller.signal),
      )
      .catch(() => {});
    return () => controller.abort();
  }, [active, owner, ready, online, call]);
  // The new address reads the saves here itself, so a tab just goes there. An
  // installed app would lose its window, so there the player decides when.
  const movedTo = account.session?.movedTo;
  const [movedSeen, setMovedSeen] = useState(false);
  const [welcome] = useState(readWelcome);
  const showMoved =
    !movedSeen && !panel && (movedTo ? isStandalone() : !!welcome);
  const choosePanel = useCallback(
    (next: Panel) => {
      if (showMoved) {
        setMovedSeen(true);
        if (welcome) forgetWelcome();
      }
      setPanel(next);
    },
    [showMoved, welcome],
  );
  useEffect(() => {
    if (movedTo && !isStandalone()) location.replace(moveAddress(movedTo));
  }, [movedTo]);
  const { installed, install } = useInstall(
    useCallback(() => setPanel("install"), []),
  );
  // onLoad runs inside the transition that commits the new route, so the page
  // keeps the previous game until the next one has downloaded.
  useEffect(
    () =>
      router.subscribe("onLoad", () => {
        const target = gameTarget(router.state.matches);
        if (target) setActive(target.game);
      }),
    [router],
  );

  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute(
        "content",
        settings.theme === "bloom"
          ? "#f6eee7"
          : settings.theme === "mono"
            ? "#0a151e"
            : "#0e1730",
      );
    save("settings", settings);
  }, [settings]);
  useEffect(() => {
    const unlock = () => {
      if (settingsRef.current.sound) void unlockAudio();
    };
    window.addEventListener("pointerdown", unlock, { passive: true });
    window.addEventListener("touchend", unlock, { passive: true });
    window.addEventListener("click", unlock, { passive: true });
    window.addEventListener("keydown", unlock);
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("touchend", unlock);
      window.removeEventListener("click", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);

  const platform: PlatformContextValue = {
    account,
    // Leaderboards, Friends and Account need accounts on the server.
    accountsEnabled: account.session?.enabled !== false,
    settings,
    setSettings,
    install: installed ? undefined : () => void install(),
    update: {
      needRefresh,
      offlineReady,
      apply: () => void updateServiceWorker(true),
      dismiss: () => {
        setNeedRefresh(false);
        setOfflineReady(false);
      },
    },
  };
  return (
    <GameHost
      key={active}
      id={active}
      platform={platform}
      welcome={welcome}
      panel={showMoved ? "moved" : panel}
      setPanel={choosePanel}
    />
  );
}
