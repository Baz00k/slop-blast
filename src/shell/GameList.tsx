import { Link } from "@tanstack/react-router";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";
import { games } from "../games/registry";

/** Every game, opened where the player left it. */
export default function GameList() {
  return (
    <ul className="grid gap-2">
      {games.map(({ id, title }) => (
        <li key={id}>
          <Link
            to="/play/$game"
            params={{ game: id }}
            className={cn(
              buttonVariants({ variant: "secondary", size: "lg" }),
              "w-full",
            )}
          >
            {title}
          </Link>
        </li>
      ))}
    </ul>
  );
}
