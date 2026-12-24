# Gameplay rules

Slop Blast is an independent block puzzle. It is not affiliated with or endorsed by the publisher of any other block puzzle game, and ships no third-party game assets.

The in-app help explains the rules to players. The [engine](../src/games/blast/engine.ts) and [tests](../src/games/blast/engine.test.ts) define the exact arithmetic and dealing behaviour.

## Dealing

Each tray is built piece by piece on the board the previous pieces would leave, so every new tray has a solution. The player's own moves can still block the remaining pieces.

In rules 4, difficulty follows the board:

- Calm boards get hard trays (bulky pieces with few places to go that clear nothing yet) or set-up jackpots.
- Sparse boards often get a tray that can empty them.
- Crowded boards usually, but not always, get relief.

Rules 4 also adds the big corner and two rare diagonals. Generosity eases off until round 200. The dealer reads only the board, RNG and round, never score or combo.

## Rules versions

In seeded bot simulations against rules 3, rules 4 doubled rounds with 3+ cleared lines (13% to 26%), made all clears common (from under 0.1 to about 4 per 100 rounds) and raised median scores 1.5- to 2.5-fold across skill levels.

Rules 3 games keep their dealer and share leaderboards with rules 4; clients that omit a rules version start rules 3 runs. Golden replays in the engine tests lock both dealers, so any dealing change ships as a new rules version.
