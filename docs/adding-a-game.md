# Adding a game

A game is one folder, `src/games/<id>/`. Creating it registers the game: there is no list to edit, and accounts, friends, leaderboards, records, cloud saves, offline play, themes and the page around the board already work. Nothing outside the folder should need to change. If something does, that is a gap in the platform; fix it there for every game.

| File              | Contents                                                           |
| ----------------- | ------------------------------------------------------------------ |
| `meta.ts`         | `meta`: title, modes, rules versions, stats                        |
| `core.ts`         | `core`: the rules, as pure functions over plain JSON               |
| `ui/index.tsx`    | `ui`: the board and the How to play text                           |
| `sample-moves.ts` | `sampleMoves`: legal moves for the shared tests (replay games)     |
| `ui/settings.tsx` | `Settings`: the game's own section of the Settings page (optional) |

The id is a short slug such as `blast`. It ends up in URLs, database rows and players' browsers, so never rename it. [`contract.ts`](../src/games/contract.ts) and [`ui.ts`](../src/games/ui.ts) document every field.

## Example

This is a complete ranked game: guess whether the next card is higher or lower.

`src/games/higher/meta.ts`

```ts
import type { GameMeta } from "../contract";

export const meta: GameMeta = {
  id: "higher",
  title: "Higher",
  rules: { current: 1, supported: [1] },
  modes: { endless: "Endless" },
  rankedModes: ["endless"],
  verification: "replay",
  stats: {},
};
```

`src/games/higher/core.ts`

```ts
import type { GameCore } from "../contract";

export type State = { seed: number; streak: number; over: boolean };
export type Move = "higher" | "lower";

/** Card number `index` of a seed, from 1 to 13. */
export function card(seed: number, index: number): number {
  let hash = Math.imul(seed ^ (index * 0x9e3779b1), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return (((hash ^ (hash >>> 16)) >>> 0) % 13) + 1;
}

export const core: GameCore<State, Move> = {
  newGame: ({ seed }) => ({ seed, streak: 0, over: false }),
  validateState: (value, run): value is State => {
    const state = value as State | null;
    return (
      !!state &&
      typeof state === "object" &&
      Object.keys(state).sort().join() === "over,seed,streak" &&
      state.seed === run.seed &&
      Number.isSafeInteger(state.streak) &&
      state.streak >= 0 &&
      typeof state.over === "boolean"
    );
  },
  isOver: (state) => state.over,
  result: (state) => ({ score: state.streak, stats: {} }),
  replay: {
    validateMove: (value): value is Move =>
      value === "higher" || value === "lower",
    applyMove(state, move) {
      const shown = card(state.seed, state.streak);
      const next = card(state.seed, state.streak + 1);
      const right = move === "higher" ? next >= shown : next <= shown;
      return right
        ? { ...state, streak: state.streak + 1 }
        : { ...state, over: true };
    },
  },
};
```

`src/games/higher/sample-moves.ts`

```ts
import { card, type Move, type State } from "./core";

/** Moves for the contract tests, best first. */
export const sampleMoves = ({ seed, streak }: State): Move[] =>
  card(seed, streak + 1) >= card(seed, streak) ? ["higher"] : ["lower"];
```

`src/games/higher/ui/index.tsx`

```tsx
import { Button } from "@/components/ui/button";
import GameFrame from "../../../shell/GameFrame";
import type { GameProps, GameUi } from "../../ui";
import { card, type Move, type State } from "../core";

function Board({ state, active, dispatch, feedback }: GameProps<State, Move>) {
  function guess(move: Move) {
    const next = dispatch(move);
    if (next) feedback(!next.over, next.streak);
  }
  const shown = card(state.seed, state.streak);
  return (
    <GameFrame
      label="Higher"
      announcement={`The card is ${shown}.`}
      overMessage={`The next card was ${card(state.seed, state.streak + 1)}.`}
      controls={
        <div className="flex justify-center gap-3 py-6">
          <Button size="lg" disabled={!active} onClick={() => guess("higher")}>
            Higher
          </Button>
          <Button size="lg" disabled={!active} onClick={() => guess("lower")}>
            Lower
          </Button>
        </div>
      }
    >
      <div className="grid aspect-square place-items-center rounded-xl bg-cell font-display text-8xl font-bold">
        {shown}
      </div>
    </GameFrame>
  );
}

function Help({ onPlay }: { onPlay: () => void }) {
  return (
    <>
      <p className="mb-6 text-sm/relaxed text-muted-foreground">
        Guess whether the next card is higher or lower. An equal card counts
        either way. One miss ends the run.
      </p>
      <Button size="lg" className="w-full" onClick={onPlay}>
        Play
      </Button>
    </>
  );
}

export const ui: GameUi<State, Move> = { Board, Help };
```

Run `nub run dev` and open `/play/higher`.

## Rules

- `newGame` must deal the same game for the same mode, seed and rules. Derive all randomness from `seed`, never from `Math.random` or the clock.
- `applyMove` returns a new state, or `null` for an illegal move. Never change the state you were given.
- `validateState` checks JSON that may be damaged or forged. Accept exactly the fields you write.
- `core.ts` also runs on the server. It imports nothing outside its folder except the contract. `meta.ts` loads on every visit, so keep it under 1 KB and import at most the game's own `rules.ts`.
- Once a game has shipped, a change to dealing or scoring is a new rules version: raise `rules.current`, keep the old number in `rules.supported`, and branch on `rules`. Lock released versions with golden replays, as [Blast does](../src/games/blast/engine.test.ts).

### Ranked or not

Leaderboards accept only scores the server can work out itself. Choose one:

- `verification: "replay"`: the player's moves are sent and replayed. Provide `core.replay` and call `dispatch(move)`. Modes in `rankedModes` get leaderboards and account records.
- `verification: "none"`: for games that cannot be replayed, such as real-time ones. Omit `replay`, leave `rankedModes` empty and call `update(state)`. Games are still saved and synced, but only this device keeps records.

Higher scores always rank first. For a game where fewer is better, turn the result into points.

A mode in `seededModes` keeps one save per seed and replays that seed on New game. The mode id `daily` belongs to Blast.

## Interface

`Board` receives the current state and reports moves. Wrap it in [`GameFrame`](../src/shell/GameFrame.tsx), which draws the card, score, toolbar and game-over panel and fits phones held either way. Saving, syncing, New game and records are not the board's business.

- Ignore input while `active` is false: a page or dialog covers the board, or the game is over.
- Give the board a keyboard path and labels, and describe each change in `announcement`.
- Use theme colours (`bg-cell`, `text-accent`, …) so all three themes work.
- Each new run mounts a fresh board. Set `persistent: true` to animate from one run to the next, and reset on `epoch` yourself.
- Keep preferences with [`gamePreferences`](../src/shell/preferences.ts). Reach any other browser storage through `gameKey(id, key)` from [`storage.ts`](../src/storage.ts), so games never collide.

## Assets and size

Import assets from the game's folder so the build fingerprints them. Everything is downloaded for offline play when the app installs, including games a player never opens, so keep files small. JSON, SVG, PNG, WebP, WOFF2, MP3, M4A, OGG and WAV are cached; the build fails on another format. The content security policy allows only files from this site: no CDNs, remote fonts or embeds.

The build prints each chunk's size. Blast's code is about 14 KB compressed; stay in that range unless the game needs more. The build also fails if one game's code ends up in another game's download or in the shared shell.

## Tests

`nub run check` runs these for every game folder, with nothing to add:

- the contract suite in [`testing/contract.ts`](../src/games/testing/contract.ts): dealing, state validation, results, replay and the server's time budget;
- the import boundaries in [`boundaries.test.ts`](../src/games/boundaries.test.ts);
- the chunk and offline checks in the build.

Write your own tests for scoring and game over, and golden replays once the game is ranked. A browser test of one full run is worthwhile if the board handles dragging or timing.
