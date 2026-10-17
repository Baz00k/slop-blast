# Gameplay evidence

Slop Blast takes its Classic high-score loop from Hungry Studio's mobile Block Blast!, with original presentation. Adventure levels, unofficial browser clones and the separate Apple Arcade edition are outside this comparison. The in-app help explains Slop Blast's rules; the [engine](../src/game/engine.ts) and [tests](../src/game/engine.test.ts) define its arithmetic and dealing behaviour.

## Publisher sources

Primary sources reviewed on October 16, 2026 support an 8×8 board, dragging pieces, row/column clears, combos and the Classic high-score loop: [App Store listing](https://apps.apple.com/us/app/block-blast/id1617391485), [Google Play listing](https://play.google.com/store/apps/details?id=com.block.juggle&hl=en) and [official FAQ](https://www.blockblast.com/). The FAQ also confirms offline play and distinguishes game modes.

Hungry Studio's [December 18, 2024 gameplay article](https://www.linkedin.com/pulse/5-tips-improving-player-experience-casual-mobile-game-52lhc/) describes three-piece refills and generation influenced by session duration, recent scores, combos and clears. Jason Wang's [November 25, 2025 executive contribution](https://www.globalgamesforum.com/news-media/how-casual-games-build-global-audiences-the-block-blast-approach) describes board state and recent actions as inputs to generation and difficulty. These are primary product accounts, not a per-build algorithm specification.

The inspected sources do not establish a universal full-tray solvability guarantee, exact piece weights, combo reset threshold or scoring formula. Slop Blast's fairness and arithmetic are its own choices. Adaptive generation does not establish forced losses for advertisements; the publisher's [experimentation and simulation account](https://www.blockblast.com/news/70m-dau-10000-experiments) does not establish that a neural model selects every live tray.

Publisher responses in the [UK App Store reviews](https://apps.apple.com/gb/app/block-blast/id1617391485?platform=ipad&see-all=reviews) acknowledge random appearance changes after a full-board clear. Reports of an "apply default skin" control are user observations, not a versioned publisher specification. An arbitrary skin picker is Slop Blast's choice. Screenshots and videos establish appearance, not a universal generation invariant. No publisher assets are shipped here.

## Dealing

Play reports describe Block Blast trays that favour large chunks, multi-line clears and long combos, with stretches that make you think. Rules 4 deals that way within Slop Blast's own guarantee: each tray is built piece by piece on the board the previous pieces would leave, so a solution always exists. Difficulty follows the board. Calm boards get hard trays (bulky pieces with few places to go that clear nothing yet) or set-up jackpots, sparse boards often get a tray that can empty them, and crowded boards usually, but not always, get relief. Rules 4 also adds the big corner and the two diagonals, which are rare as in the original. Generosity eases off until round 200. The dealer reads only the board, RNG and round, never score or combo.

In seeded bot simulations against rules 3, rules 4 doubled rounds with 3+ cleared lines (13% to 26%), made all clears common (from under 0.1 to about 4 per 100 rounds) and raised median scores 1.5- to 2.5-fold across skill levels. Rules 3 games keep their dealer and share leaderboards with rules 4; clients that omit a rules version start rules 3 runs. Golden replays in the engine tests lock both dealers, so any dealing change ships as a new rules version.
