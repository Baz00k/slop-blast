import { createFileRoute } from "@tanstack/react-router";
import { useApp } from "../../app-context";
import Screen from "../../components/Screen";
import { FriendsScreen } from "../../social/SocialScreens";

export const Route = createFileRoute("/_app/friends")({
  head: () => ({ meta: [{ title: "Friends · Slop Blast" }] }),
  component: FriendsPage,
});

function FriendsPage() {
  const { account } = useApp();
  const navigate = Route.useNavigate();
  return (
    <Screen label="Friends">
      <FriendsScreen
        account={account}
        onAccount={() => void navigate({ to: "/account" })}
      />
    </Screen>
  );
}
