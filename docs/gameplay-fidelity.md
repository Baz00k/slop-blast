# Gameplay rules and evidence

Slop Blast follows the familiar Classic high-score loop of Hungry Studio's mobile Block Blast!, with original presentation and explicit Rules 3 scoring. Adventure levels, unofficial browser clones and the separate Apple Arcade edition are outside this comparison.

## Rules 3

- Play on an 8×8 occupancy grid with three fixed-orientation pieces. Place them in any order; refill after all three are used. Drops must be in bounds without overlap. Invalid drops consume nothing.
- After placement, identify all completed rows and columns, then clear their union simultaneously. An intersecting row and column count as two lines; their shared cell is removed once. There is no gravity or color matching.
- Continue while any remaining piece fits. A large piece may need space opened by another. End only when none of the remaining pieces has a legal placement.
- Score each placement as `occupied cells + 10 × clearedLines² × combo + (allClear ? 100 : 0)`. The first clear starts combo 1. Further clears increase it once per placement; two non-clearing placements preserve the chain, and the third resets it. For example, a four-cell piece clearing two lines at combo 1 earns 44 points before any all-clear bonus.
- Daily uses the public UTC `YYYYMMDD` seed for endless Classic. Identical board states and moves produce identical future trays. Sharing a seed does not transfer a save. Ranked results also require a server-issued run and replay verification.

## Fair dealing

Every fresh tray must have a witnessed sequence placing all three pieces on the actual board, in some order, with ordinary clears between placements. Checking whether each piece fits independently is insufficient: placements can overlap, and a clear can unlock a later piece. Search must consider piece order and simulate the same transitions as gameplay.

The dealer proposes varied, size-weighted triples, verifies a witness and uses bounded constructive fallback work when proposals fail. A search timeout is unknown, not permission to deal an unchecked tray. The catalog includes repeatable single cells: after normal clears, every row has space, so the constructive fallback can always extend its witness with a legal placement. If the catalog changes, that proof must be revisited.

Freeze the pieces after dealing. No mid-tray rescue, cell deletion, score-based difficulty adjustment or ad revive changes the run. A legal placement can destroy the remaining solution; play still continues until no piece fits. Completing a tray cannot lose immediately to an impossible new deal. This contract does not promise that every placement is safe.

Persist the rules version, seed and PRNG cursor for replay. Cosmetic randomness must not consume gameplay RNG. Skins change occupied cells and tray appearance without changing shapes, board occupancy, score, combo or future pieces. Slop Blast's optional automatic skin cycle follows an all-clear; a chosen fixed skin can override it.

## What the original's publishers establish

Primary sources reviewed on October 16, 2026 support an 8×8 board, dragging pieces, row/column clears, combos and the Classic high-score loop: [App Store listing](https://apps.apple.com/us/app/block-blast/id1617391485), [Google Play listing](https://play.google.com/store/apps/details?id=com.block.juggle&hl=en) and [official FAQ](https://www.blockblast.com/). The FAQ also confirms offline play and distinguishes game modes.

Hungry Studio's [December 18, 2024 gameplay article](https://www.linkedin.com/pulse/5-tips-improving-player-experience-casual-mobile-game-52lhc/) describes three-piece refills and generation influenced by session duration, recent scores, combos and clears. Jason Wang's [November 25, 2025 executive contribution](https://www.globalgamesforum.com/news-media/how-casual-games-build-global-audiences-the-block-blast-approach) explicitly describes board state and recent actions as inputs to generation and difficulty. These are primary product accounts, not a per-build algorithm specification.

The inspected sources do not establish a universal full-tray solvability guarantee, exact piece weights, combo reset threshold or scoring formula. Slop Blast's fairness and arithmetic are its own contract. Publisher descriptions of adaptive generation do not prove forced losses for advertisements; the publisher's [experimentation and simulation account](https://www.blockblast.com/news/70m-dau-10000-experiments) does not prove a neural model selects every live tray.

Publisher responses in the [UK App Store reviews](https://apps.apple.com/gb/app/block-blast/id1617391485?platform=ipad&see-all=reviews) acknowledge random appearance changes after a full-board clear. Reports of an "apply default skin" control are user observations, not a versioned publisher specification. A persistent arbitrary skin picker is Slop Blast's choice. Official screenshots and videos can show appearance, but cannot prove a universal generation invariant. No publisher assets are shipped here.

## Offline, installation and storage

Installation and offline readiness are separate. A service worker must [cache the gameplay assets explicitly](https://web.dev/learn/pwa/service-workers); a first-ever offline visit cannot download them. Slop Blast caches the anonymous root game, local fonts and assets. API/server-function routes and private data remain network-only, and unknown routes never receive the offline game shell.

[Chrome's install promotion](https://web.dev/articles/install-criteria) and [`beforeinstallprompt`](https://web.dev/learn/pwa/installation-prompt) are browser-specific. The event is not guaranteed and its prompt is single-use; keep manual installation and normal browser play available. [WebKit's Home Screen guidance](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/) covers iPhone/iPad behavior; Add to Home Screen is not universally restricted to Safari on newer systems.

Browser storage remains subject to [WebKit's quota and eviction policy](https://webkit.org/blog/14403/updates-to-storage-policy/). Installation or a persistence request does not guarantee permanent saves. Handle corrupt or missing storage and prompt for service-worker updates without forcing a mid-run reload. Preserve site data during update troubleshooting; recovery and sync behavior are covered in [Accounts and social play](accounts-and-social.md#saves-and-conflicts).
