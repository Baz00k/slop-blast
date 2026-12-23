# Contributing

For anything larger than a small fix, open an issue first so we can agree on the approach.

## Set up

Follow [Local development](README.md#local-development), then read [where code lives](docs/development.md#where-code-lives).

## Before opening a pull request

```sh
nub run check
```

This runs formatting, linting, unit tests, script tests and the build. For UI or account changes, also run the browser tests:

```sh
nub exec playwright install chromium
nub run test:e2e
```

Use a [Conventional Commits](https://www.conventionalcommits.org) title such as `fix(social): keep the session on focus`.

## Changing game rules

Scores are verified by replaying games, so dealing and scoring must stay identical for every rules version already released. A change to either ships as a new rules version in [`src/game/engine.ts`](src/game/engine.ts).

Golden replays in [`src/game/engine.test.ts`](src/game/engine.test.ts) lock the released versions. If one fails, fix the engine instead of updating the expected result, and add replays for any new version.

## Other changes

- Database: [schema changes](docs/development.md#schema-changes).
- CI: [changing CI](docs/development.md#changing-ci).
- Security problems: [report them privately](SECURITY.md).

Contributions are licensed under the [MIT licence](LICENSE).
