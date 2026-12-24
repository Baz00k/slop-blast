# Contributing

For anything larger than a small fix, open an issue first so we can agree on the approach.

## Set up

[Run the app locally](docs/development.md#run-locally), then read [where code lives](docs/development.md#where-code-lives).

## Before opening a pull request

```sh
nub run check
```

For UI or account changes, also run the browser tests with `nub run test:e2e`.

Use a [Conventional Commits](https://www.conventionalcommits.org) title such as `fix(social): keep the session on focus`.

## Adding a game

Follow [the guide](docs/adding-a-game.md). A game is one folder; the rest of the app picks it up.

## Changing game rules

Scores are verified by replaying games, so dealing and scoring must stay identical for every rules version already released. A change to either ships as a new rules version in [`src/games/blast/engine.ts`](src/games/blast/engine.ts), listed in `rules.ts` beside it.

Golden replays in [`src/games/blast/engine.test.ts`](src/games/blast/engine.test.ts) lock the released versions. If one fails, fix the engine instead of updating the expected result, and add replays for any new version.

## Other changes

- Database: [schema changes](docs/development.md#schema-changes).
- CI: [changing CI](docs/development.md#changing-ci).
- Security problems: [report them privately](SECURITY.md).

Contributions are licensed under the [MIT licence](LICENSE).
