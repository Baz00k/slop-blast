import { createFileRoute } from "@tanstack/react-router";
import { useApp } from "../../app-context";
import Screen from "../../components/Screen";
import RecordsScreen from "../../components/game/RecordsScreen";

export const Route = createFileRoute("/_app/records")({
  head: () => ({ meta: [{ title: "Records · Slop Blast" }] }),
  component: RecordsPage,
});

function RecordsPage() {
  const { account, records, recordsUnavailable } = useApp();
  return (
    <Screen label="Records">
      <RecordsScreen
        records={records}
        accountRecords={!!account.session?.user}
        unavailableReason={recordsUnavailable}
      />
    </Screen>
  );
}
