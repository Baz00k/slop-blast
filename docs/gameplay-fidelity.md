# Gameplay evidence

Slop Blast takes its Classic high-score loop from Hungry Studio's mobile Block Blast!, with original presentation. Adventure levels, unofficial browser clones and the separate Apple Arcade edition are outside this comparison. The in-app help explains Slop Blast's rules; the [engine](../src/game/engine.ts) and [tests](../src/game/engine.test.ts) define its arithmetic and dealing behaviour.

## Publisher sources

Primary sources reviewed on October 16, 2026 support an 8×8 board, dragging pieces, row/column clears, combos and the Classic high-score loop: [App Store listing](https://apps.apple.com/us/app/block-blast/id1617391485), [Google Play listing](https://play.google.com/store/apps/details?id=com.block.juggle&hl=en) and [official FAQ](https://www.blockblast.com/). The FAQ also confirms offline play and distinguishes game modes.

Hungry Studio's [December 18, 2024 gameplay article](https://www.linkedin.com/pulse/5-tips-improving-player-experience-casual-mobile-game-52lhc/) describes three-piece refills and generation influenced by session duration, recent scores, combos and clears. Jason Wang's [November 25, 2025 executive contribution](https://www.globalgamesforum.com/news-media/how-casual-games-build-global-audiences-the-block-blast-approach) describes board state and recent actions as inputs to generation and difficulty. These are primary product accounts, not a per-build algorithm specification.

The inspected sources do not establish a universal full-tray solvability guarantee, exact piece weights, combo reset threshold or scoring formula. Slop Blast's fairness and arithmetic are its own choices. Adaptive generation does not establish forced losses for advertisements; the publisher's [experimentation and simulation account](https://www.blockblast.com/news/70m-dau-10000-experiments) does not establish that a neural model selects every live tray.

Publisher responses in the [UK App Store reviews](https://apps.apple.com/gb/app/block-blast/id1617391485?platform=ipad&see-all=reviews) acknowledge random appearance changes after a full-board clear. Reports of an "apply default skin" control are user observations, not a versioned publisher specification. An arbitrary skin picker is Slop Blast's choice. Screenshots and videos establish appearance, not a universal generation invariant. No publisher assets are shipped here.

## Dealing

The publisher accounts above describe generation that responds to board state, clears and combos; play reports describe trays that favour large chunks, multi-line clears and long combos. Rules 4 deals that way within Slop Blast's own solvability guarantee. Each tray is built piece by piece on the board the previous pieces would leave, so a solution always exists. Pieces are scored for lines cleared (superlinear, so multi-line clears dominate), all clears, size and fit. A per-tray mood chooses jackpot (a planned set-up then payoff), feed, mixed (one plain draw) or cold (plain catalogue draws). Generosity eases from round 1 to round 240, then holds. The dealer reads only the board, RNG and round, never score or combo.

Seeded bot simulations against rules 3 (weak greedy player / beam-search planner): rounds with 3+ cleared lines rose from 13% to 34% / 14% to 33%, multi-line clears from 11% to 23% / 10% to 22% of clears, points per round from 113 to 382 / 135 to 454, and median game length from 20 to 47 / 57 to 95 rounds. A planner that solves every tray exactly survives indefinitely under either version: guaranteed solvability means runs end through misplacement, not unwinnable trays.

Games started under rules 3 keep its dealer, and both versions rank on the same boards. Clients that omit a rules version start rules 3 runs. Golden replays in the engine tests lock both dealers; any change to dealing ships as a new rules version.
