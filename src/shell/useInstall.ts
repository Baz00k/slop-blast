import { useEffect, useState } from "react";
import { isStandalone } from "../install";

type InstallEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: string }>;
};

/** The browser's install prompt, or instructions where there is none. */
export function useInstall(showInstructions: () => void) {
  const [installEvent, setInstallEvent] = useState<InstallEvent | null>(null);
  const [installed, setInstalled] = useState(isStandalone);
  useEffect(() => {
    const handler = (e: Event) => {
      e.preventDefault();
      setInstallEvent(e as InstallEvent);
    };
    window.addEventListener("beforeinstallprompt", handler);
    const queries = ["standalone", "fullscreen", "minimal-ui"].map((mode) =>
      matchMedia(`(display-mode: ${mode})`),
    );
    const update = () => setInstalled(isStandalone());
    const onInstalled = () => {
      setInstalled(true);
      setInstallEvent(null);
    };
    queries.forEach((query) => query.addEventListener("change", update));
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", handler);
      window.removeEventListener("appinstalled", onInstalled);
      queries.forEach((query) => query.removeEventListener("change", update));
    };
  }, []);
  async function install() {
    if (installed) return;
    if (!installEvent) {
      showInstructions();
      return;
    }
    try {
      await installEvent.prompt();
      await installEvent.userChoice;
    } catch {
      showInstructions();
    }
    // Browser install prompts are single-use, even if they fail to open.
    setInstallEvent(null);
  }
  return { installed, install };
}
