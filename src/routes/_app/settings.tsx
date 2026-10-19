import { createFileRoute } from "@tanstack/react-router";
import { useApp } from "../../app-context";
import Screen from "../../components/Screen";
import SettingsPanel from "../../components/game/SettingsPanel";
import UpdateNotice from "../../components/game/UpdateNotice";

export const Route = createFileRoute("/_app/settings")({
  head: () => ({ meta: [{ title: "Settings · Slop Blast" }] }),
  component: SettingsPage,
});

function SettingsPage() {
  const app = useApp();
  return (
    <Screen label="Settings">
      <h2 className="my-5 text-2xl font-bold">Settings</h2>
      <SettingsPanel
        settings={app.settings}
        onSettingsChange={app.setSettings}
        appearance={app.appearance}
        onAppearanceChange={app.setAppearance}
        rulesVersion={app.rulesVersion}
        onHelp={app.openHelp}
        onInstall={app.install}
      />
      <UpdateNotice {...app.update} />
    </Screen>
  );
}
