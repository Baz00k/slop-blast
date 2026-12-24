import { APP_NAME } from "../../app-name";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useApp } from "../../shell/app-context";
import Screen from "../../components/Screen";
import SocialPanel from "../../social/SocialPanel";

export const Route = createFileRoute("/_app/account")({
  head: () => ({ meta: [{ title: `Account · ${APP_NAME}` }] }),
  component: AccountPage,
});

function AccountPage() {
  const { account, social, accountsEnabled } = useApp();
  if (!accountsEnabled) return <Navigate to="/" replace />;
  return (
    <Screen label="Account">
      <h2 className="my-5 text-2xl font-bold">Account</h2>
      <SocialPanel
        key={account.session?.user?.id ?? "guest"}
        account={account}
        social={social}
      />
    </Screen>
  );
}
