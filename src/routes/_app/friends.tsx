import { APP_NAME } from "../../app-name";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useApp } from "../../shell/app-context";
import Screen from "../../components/Screen";
import { FriendsScreen } from "../../social/SocialScreens";

export const Route = createFileRoute("/_app/friends")({
  head: () => ({ meta: [{ title: `Friends · ${APP_NAME}` }] }),
  component: FriendsPage,
});

function FriendsPage() {
  const { account, accountsEnabled } = useApp();
  const navigate = Route.useNavigate();
  if (!accountsEnabled) return <Navigate to="/" replace />;
  return (
    <Screen label="Friends">
      <FriendsScreen
        account={account}
        onAccount={() => void navigate({ to: "/account" })}
      />
    </Screen>
  );
}
