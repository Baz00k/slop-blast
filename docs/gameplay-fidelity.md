# Block Blast gameplay fidelity: evidence and implementation contract

Research checked **2026-10-16**. Target: the familiar Classic/high-score experience of Hungry Studio’s original mobile **Block Blast!**, not similarly named browser games, Adventure levels, or the separate Apple Arcade edition. This document supplements `docs/research.md`; it does not implement changes. Only this file is part of this research deliverable.

## Conclusions for implementation

1. **Replace board-independent uniform dealing with a board-aware, fully solvable three-piece deal.** This is the requested fairness contract for this project, not a proven reconstruction of Hungry Studio’s generator. A newly dealt tray must have at least one legal sequence placing **all three pieces**, in some order, with row/column clears resolved between placements. A piece need not fit before another piece clears space.
2. **The original’s universal “every tray is solvable” claim remains unverified.** No inspected publisher source supplies that guarantee or its algorithm. However, stronger primary evidence than the earlier notes explicitly describes board-aware and performance-aware block generation. Uniform independent draws are not a well-supported fidelity default.
3. **Do not rescue a run after a player blocks the remaining pieces.** Freeze the tray when dealt; do not replace pieces, erase cells, offer an ad revive, or silently soften it mid-tray. Guarantee a solution at deal time, not safety after every legal move. Remove “bad luck” as the explanation for losing a freshly dealt tray.
4. **Support changing block appearance during a run without altering the run.** Publisher support acknowledges random skin swaps after a board clear; user observations describe an “apply default skin” setting in some builds. An arbitrary, persistent active-game skin picker is our usability choice, not a verified universal original feature.
5. **Exact combo thresholds and scoring remain unresolved from inspected publisher sources.** Keep any chosen rule explicit and testable; do not label the current formula the original formula.

## Evidence standard and source register

“High” means the cited material directly supports the stated, bounded claim. It does not mean the publisher disclosed source code or that every release behaves identically. “Medium” marks limited/version-unspecified support. “Unestablished” means this research did not verify the claim, not that the claim is false.

| ID | Primary source and date | What it can establish |
| --- | --- | --- |
| P1 | Hungry Studio, [5 Tips for Improving Player Experience in a Casual Mobile Game](https://www.linkedin.com/pulse/5-tips-improving-player-experience-casual-mobile-game-52lhc/), **2024-12-18**, publisher-authored LinkedIn article, full text inspected | Three-piece refill timing; generation inputs; adaptive difficulty; Classic loop; clear effects. |
| P2 | Jason Wang, [How Casual Games Build Global Audiences: The Block Blast! Approach](https://www.globalgamesforum.com/news-media/how-casual-games-build-global-audiences-the-block-blast-approach), **2025-11-25**, signed executive contribution hosted by Gamesforum, full text inspected | Explicit board-state/recent-action inputs to block generation and difficulty. This is a first-person primary account, although the hosting site is not publisher-owned. |
| P3 | [Gamesforum interview with Jason Wang, Hungry Studio VP of Brand Marketing](https://www.globalgamesforum.com/news-media/how-block-blast-shattered-records-with-ai-a-b-testing-and-a-bold-bet-on-long-term-players), **2025-04-09**, answers inspected | Executive describes nested block rules, personalized adjustments, and simulation used for testing. Interview answers are primary testimony, not an executable specification. |
| P4 | [Official Block Blast site and FAQ](https://www.blockblast.com/), inspected 2026-10-16 | Publisher identity, official download/social links, offline play and multiple modes. FAQ does not specify generation, combo arithmetic, or skin controls. |
| P5 | [Publisher’s Google Play listing](https://play.google.com/store/apps/details?id=com.block.juggle&hl=en), listing updated **2026-10-14**, inspected | Publisher gameplay description and release notes. Review text is user evidence; a separately attributed HungryStudio response is publisher evidence. |
| P6 | [Publisher’s App Store listing, Greece](https://apps.apple.com/gr/app/block-blast/id1617391485), **7.5.2** displayed, inspected | 8×8 board, rows/columns, generic update notes; no exact scoring/guarantee. |
| P7 | [UK App Store reviews and developer responses](https://apps.apple.com/gb/app/block-blast/id1617391485?platform=ipad&see-all=reviews), inspected | Publisher acknowledgment of random skin swaps; user reports of default-skin controls. Review dates display day/month without year; do not infer a build or year from them. |
| P8 | [Official announcement: 70M DAU and 10,000 experiments](https://www.blockblast.com/news/70m-dau-10000-experiments), **2026-01-08**, inspected; page labels its body cached | Publisher reports gameplay/progression/UX A/B testing and pre-release simulation. Not a statement of a specific live generator invariant. |

Sources are linked rather than copied assets. No extracted app code, APK mirror, unofficial solver, or clone implementation is used as evidence of the original’s rules.

## What is actually known about generation

### Stronger evidence than “the algorithm is unknown”

P1, under “Basic Operations,” says:

> “Once all blocks are placed on the board, three new blocks are generated based on algorithms that consider session duration, recent scores, combos, and eliminations.”

P1 also explicitly describes:

> “Dynamic Difficulty Adjustment: Algorithms analyze metrics like scores, combos, and clears to tailor difficulty levels based on player performance in single sessions or over the last several games.”

P2, under “Algorithms,” is even more specific:

> “These algorithms govern block generation, pacing, and difficulty balance based on recent player actions and board state”

**Confidence: high** that Hungry Studio publicly describes contextual/adaptive generation, and high for the stated three-at-a-time refill loop. **Unestablished:** exact weights, predicates, difficulty phases, whether the same rules run in all versions, and whether any tray-solvability invariant is enforced. These are dated product accounts, not a current per-build specification.

P1 and P3 describe nearly 100 nested block rules. P1 mentions an “all-clear” algorithm improving retention and play duration. Neither statement gives its implementation or implies a guaranteed clear. P8’s Block AI is explicitly a testing platform used before versions go live; it is not evidence that a neural model selects every live tray.

This materially extends the earlier `docs/research.md` evidence: primary statements **do** support board-aware generation and performance-based difficulty at a product-description level. They do **not** justify saying the app deliberately punishes good players or forces losses for advertisements. Avoid both unsupported extremes: “pure independent randomness” and “proven rigged losses.”

### The alleged three-piece guarantee

**Status: unestablished from the primary sources reviewed.** P1–P8 do not explicitly promise “every newly dealt set has a full solution.” They also do not establish the opposite. Contradictory player reports are not enough to settle it: a stuck position after one placement is not necessarily evidence that the original full tray was impossible.

Keep these distinct:

- **One legal move:** at least one current piece fits somewhere. Too weak for the requested fairness.
- **Each piece fits independently on the starting board:** still too weak; their only placements may overlap. Also unnecessarily restrictive: a later piece may become placeable only after a clear.
- **Whole-tray solution:** there exists an order and legal placement for every piece, applying normal clears after each move. This is the recommended contract.
- **Every choice is safe / every order works:** a much stronger rule, not requested and not evidenced. It removes meaningful planning.
- **Infinite play / a future high-score guarantee:** not a consequence of a solution for the tray the player currently sees along the moves they actually choose.

Do not import exact algorithms from `blockblast.co`, `blockblastplay.com`, other similarly named sites, Reddit, or search snippets. They are not Hungry Studio. Some explicitly distinguish their own browser generators and scoring from the original. A mirrored-app analysis is also outside this primary-publication research pass.

## Recommended fair generator: exact, feasible guarantee

The following is **our proposed engineering contract**, with high confidence in the reasoning, not a finding about proprietary code.

Let `clear(B + p@x)` place a fixed-orientation shape legally and then remove the union of all completed rows and columns, without gravity. Define:

```text
solvable(board, remaining):
  if remaining is empty: return true
  for each distinct shape in remaining:
    for each in-bounds non-overlapping placement of that shape:
      nextBoard = place and resolve simultaneous row/column clears
      if solvable(nextBoard, remaining minus that piece): return true
  return false
```

This explores piece order as well as coordinates; checking only left-to-right order is incorrect. Preserve duplicate pieces as separate consumable slots, but deduplicate equivalent search branches. Memoize by occupancy and the multiset of remaining shapes; colors do not affect legality. Use the same pure transition logic for search and gameplay so intersection clears cannot diverge.

**Deal-time invariant:** for every visible fresh tray `T` on the actual post-clear board `B`, `solvable(B, T) === true`. Ideally retain a witness sequence for tests/debugging; do not expose it automatically as a hint. Randomize displayed slot order if desired—the existential-order guarantee survives shuffling.

### How to generate without weakening the promise

1. Sample varied candidate triples from the supported shape catalog and accept only a triple with a verified witness. Candidate proposals may be random; the accepted distribution is necessarily conditioned on the board.
2. Bound fast random retries for responsiveness, **not correctness**. If retries fail, construct a witnessed three-placement sequence by searching legal shape/placement choices from the current board, simulating clears, and backtracking when a partial sequence dead-ends. Deal its three shapes; the witness proves them playable.
3. A solver timeout is **unknown**, never “unsolvable” and never permission to deal an unchecked tray. Resume search off the main UI path, use a separately proven constructive fallback, or report an internal failure before exposing a tray. No fallback to “one piece fits” or raw random shapes.
4. Keep randomness reproducible; save generator policy/version and PRNG state. Separate cosmetic randomness from piece generation so changing a skin cannot alter future pieces or consume gameplay RNG.

**A simple provable fallback exists for the current catalog:** `SHAPES` includes a 1×1 piece and allows repeated shapes. After normal clears, no row is completely filled, so a stable 8×8 board has at least eight empty cells. Three 1×1 pieces can therefore always be legally placed; clears can only add space. Thus a triple of singletons has a witness on every normalized reachable deal board. Use this only as a documented pre-deal fallback if richer constructive search fails, not as a mid-tray rescue or an invented feature of the original. Instrument fallback frequency; frequent tiny trays would meet fairness but feel unlike a challenging puzzle. If singles or repeats are later forbidden, this existence proof no longer applies.

**Important design consequence:** with this catalog and this invariant, a successful tray completion cannot immediately lose to a newly dealt impossible tray. Perfect choices can keep finding a continuation indefinitely; careless placements within a tray can still lose. This is the intended tradeoff when losses should come from decisions rather than unlucky deals. If future requirements demand finite unavoidable endings, they conflict with this strict contract and need an explicit product decision, not a secret exception.

### No rescue, and correct game-over timing

- Freeze all three shapes at deal time. Do not regenerate after a poor move, force an all-clear, or change occupancy after a theme switch.
- Continue while **any remaining piece** has a legal placement. A currently unplaceable large piece may become usable after a smaller piece clears a line.
- End when **none** of the remaining pieces can legally be placed. Do not end merely because the remainder has lost its complete solution while a move is still legal; the normal no-move condition is clearer and closer to the known loop.
- Explain fairly: “Every new set can be placed in some order. Clears may make room. Your placements can block the remaining pieces.” Do not say “every move is safe,” “every piece fits immediately,” or “bad luck ended this run.”

### Specific current-engine mismatch

Inspected `src/game/engine.ts`: `deal(rng, round)` does not receive a board and indexes `SHAPES` from an independent uniform shape draw per slot. `newGame` and the post-tray branch of `placePiece` call it without board context. `hasMoves` checks only whether any piece currently fits; it is appropriate for no-move detection, **not** proof that the full tray has a solution. Replace the deal contract and share clear logic with a solver in a subsequent implementation task; this research does not edit the engine.

Required tests: a tray solvable only in a non-display order; a piece unlocked by an earlier row clear; one unlocked by an intersecting row/column clear; independently placeable pieces with overlapping-only placements and no whole-tray solution; one-move-only but unsolvable triples; repeated shapes; forced fallback; timeout handling; deterministic replay; no mutation by search; no shape changes mid-tray; and many seeded reachable boards checked against an independent exhaustive oracle. Include a loss caused by choosing a legal move outside every witness, proving the guarantee does not turn into rescue.

## Block skins during play

P7’s **publisher response** to Froggyiscuteasheck (displayed 17 May) says:

> “I totally get how finishing the whole grid just for a random swap can feel like a grind.”

**Confidence: medium-high** for automatic random appearance changes associated with clearing the whole board in the relevant experience. This is a support acknowledgment, not a versioned UI specification.

Separately, P7’s **user** Suliman GHAFARI (30 Aug) reports an **“apply default skin”** button in settings that must be reapplied after each whole-board clear. P5’s **user** Agent Ohio (2026-06-08, including edited text) likewise reports default/non-default selection and automatic changes on all-clear. **Confidence: medium** as reports that a restore-default option exists in some builds; **unestablished** as a universal current control or arbitrary skin selection. Their presence on an official store does not make the users’ text publisher-authored.

P5’s publisher response to Patryk Hatlas, dated 2026-10-10, says it shared “the idea of a classic block style option with the team.” This does not decisively contradict a temporary default restoration button: the requested persistent setting may differ. P7 also acknowledges a photo feature, but neither that reply nor the reviewed instructions proves its active-Classic skin-switch workflow.

**Recommendation:** provide an accessible in-game appearance control, including persistent default and a few original block styles. Apply it immediately to occupied cells and tray renderings without restarting. Preserve board occupancy, shape IDs/orientations, score, combo, move count, generator state, and saved run. Save appearance separately; retain readable contrast. Distinguish actual block skins from the existing overall app themes. Make automatic all-clear skin cycling optional and subordinate to an explicit preference; this improves usability without claiming exact duplication of every original release.

## Combos, thresholds, and scoring

P5’s publisher description says “Clear blocks to score points and trigger exciting combos” and “Combine moves to trigger powerful combos.” P1 confirms row/column clears award points and separately mentions multi-line clears and combos. **Confidence: high** for line-clearing points and a combo-related reward; **unestablished** for precise arithmetic, whether UI combo counts equal multipliers, activation thresholds, grace window, simultaneous-line weighting, caps, or all-clear bonus amount.

Neither the visible P4 FAQ nor the inspected P5/P6 release notes answers those numeric questions. P5’s notes say “Bug fixes and performance improvements”; P6’s notes are generic improvement/contact instructions. The broad A/B-testing statements make variation plausible, but do not prove that any particular rule is an experiment.

Current project behavior, verified by reading `src/game/engine.ts` (not evidence about Block Blast):

- First clearing placement starts combo 1; each later clearing placement increments it if fewer than three consecutive non-clearing placements preceded it.
- Two consecutive non-clearing placements preserve the chain; the third resets it. Count **pieces placed**, not trays, seconds, or failed drops. Multi-line clearing advances the combo once.
- Placement score is `occupied cells + 10 × clearedLines² × combo + (allClear ? 100 : 0)`, using the resulting combo.

**Recommendation:** retain this only as an explicitly documented provisional scoring profile until version-specific observation is available. “Three non-clears resets” is not verified here as the original’s rule, and a displayed `×combo` is not evidence of the original scoring multiplier. Do not substitute exact numbers from unofficial guides or the Apple Arcade edition. For friends’ familiarity, prioritize the three-piece planning/clearing loop and fair dealing ahead of unsupported numerical precision.

To resolve the gap, record consenting friends’ original-app Classic sessions with platform, app version, date, mode, and visible configuration. Measure: placements without clears; single clears; simultaneous two-/three-line clears; consecutive clears; clears separated by one, two, and three non-clearing placements; first and later all-clears; displayed combo labels and exact score deltas. Repeat across the same build and compare platforms before generalizing. Keep raw observations distinct from inferred formulas. A handful of matching scores cannot prove the generator’s universal guarantee.

## Official-media coverage and remaining limits

P4 links the official [YouTube Shorts channel](https://www.youtube.com/@BlockBlastOfficial/shorts) and [TikTok account](https://www.tiktok.com/@blockblastofficial), establishing provenance. Searches of these official identities did not yield an inspectable video/transcript proving exact scoring thresholds, a full active-game skin-picker workflow, or a universal generation guarantee. No unviewed video is cited as observed evidence. Store screenshots can show tray appearance but cannot prove generation invariants. This was a public-source research pass, not an installed-device test or exhaustive audit of historical app help.

The official support contact in P4 is `block-blast-support@hungrystudio.com`. Useful unresolved questions: “Does the current Classic generator guarantee a full solution for all three blocks at deal time, allowing any order and intermediate clears?”; “Which placements reset combo in this version, and how are points calculated?”; “Can a player change and persist block skins during an active Classic run?” No support request was sent in this task.

Passkeys/account research was not pursued: it does not resolve the requested gameplay fidelity.
