import { APP_NAME } from "../../app-name";
import { createFileRoute } from "@tanstack/react-router";
import { createElement, use } from "react";
import { loadSettings } from "../../games/client";
import { lastGame } from "../../games/last-game";
import { useApp } from "../../shell/app-context";
import Screen from "../../components/Screen";
import SettingsPanel from "../../shell/SettingsPanel";
import UpdateNotice from "../../shell/UpdateNotice";

export const Route = createFileRoute("/_app/settings")({
  head: () => ({ meta: [{ title: `Settings · ${APP_NAME}` }] }),
  // Ready before the page shows, so its sections appear together.
  loader: async () => {
    await loadSettings(lastGame());
  },
  component: SettingsPage,
});

function SettingsPage() {
  const app = useApp();
  const gameSettings = use(loadSettings(app.game.id));
  return (
    <Screen label="Settings">
      <h2 className="my-5 text-2xl font-bold">Settings</h2>
      <SettingsPanel
        settings={app.settings}
        onSettingsChange={app.setSettings}
        rulesVersion={app.run.rulesVersion}
        onInstall={app.install}
      >
        {gameSettings && createElement(gameSettings)}
      </SettingsPanel>
      <UpdateNotice {...app.update} />
    </Screen>
  );
}
