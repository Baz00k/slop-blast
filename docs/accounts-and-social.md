# Accounts and social play

Guest play needs no account, connectivity or score uploads once the game is cached. Local saves, records and skins remain available when the account API is unavailable. Accounts add a public username, passkeys, cross-device continuation, mutual friends and replay-verified rankings. For server setup and data recovery, see [Deployment](deployment.md).

## Passkeys and account recovery

Choose a case-insensitive unique username of 3 to 24 ASCII letters, numbers or underscores. It appears in rankings and friend requests. Names suggesting an official role, including `admin`, `support` and `slopblast`, are reserved. There is no email address, password, public user directory, chat or contact upload. Username changes and account deletion are not self-service; contact the operator about deletion and backup retention.

Sign in with the browser's passkey picker. User verification is required, and the authenticator's private key never reaches the server. Add a second passkey from an independent provider or security key before losing access to the first. Adding or removing a passkey and signing out everywhere prompt for verification when needed, then continue the requested action. You cannot remove the last passkey.

Provider synchronization and cross-device QR sign-in depend on the browser and passkey provider. There is no email reset, recovery code or support bypass. Losing every usable passkey and provider recovery path loses account access. Local game data does not prove account ownership.

## Saves and conflicts

Signing in automatically saves and resumes games across devices. Classic, Daily and Challenges have separate save slots. On a new device, an existing account save resumes automatically and the local guest game is preserved. Choosing today's Daily or opening a different challenge seed takes precedence over an older seed in that mode's slot. If the account has no saved game in that mode, the guest game can move to the account. A game owned by another signed-in player is never reassigned automatically. Signing out returns to guest progress.

Normal play needs no save or resume controls. If two devices change the same game independently, both copies are preserved and the player chooses which to continue. Recovery archives keep the latest five unranked copies. Browser stashes are subject to eviction and are not a durable backup.

Account records come from completed, server-verified games. Guest records stay on that browser. Themes and skin preferences remain device-local. Private saves, passkeys and sessions are not shared with friends.

## Friends and rankings

Friend requests use an exact username and require acceptance. Either player can remove a friendship; pending requests can be declined or canceled. Blocking removes the relationship and prevents new requests until unblocked. Crossed requests do not automatically become friendships.

Friends and Leaderboards are separate screens in the navigation. Classic and Daily have separate global and friend rankings. Friend rankings include you and accepted friends. Public results show usernames and scores. A Daily run belongs to its seed's UTC date, even if it ends after midnight.

Fresh signed-in Classic and Daily games rank automatically when completed. The server verifies batches of placements from its own saved game state and computes the score. Each request is bounded, but there is no total move limit. Offline progress queues on the device and verifies after reconnecting. Old positions without a complete move history and games submitted as Challenge mode remain playable and synced, but unranked. After verification, a score notification links to the leaderboard and shows available top-50 positions, preferring friend competition. A higher previous best is labeled separately; a late Daily result never claims a position on today's board.

Verification checkpoints expire after 90 days without activity. When an account has 100 unfinished checkpoints, starting another game expires the least recently active one rather than blocking play; its ordinary cloud board remains available. The device also bounds its pending verification queue, preserving ordinary recovery copies when older entries must be retired. These retention rules do not limit moves in an active game.

### Ranking trust limits

Verification proves legal placements and server-computed scores, not human play or fair seed selection. Classic currently accepts client-selected seeds: a modified client can practise a favourable seed or relabel a Challenge/Daily seed as Classic. Enforcing seed provenance would require server-issued, single-use Classic starts and a defined offline fallback; it is not enforced today.

Daily seeds are public UTC dates and allow repeated attempts, keeping each player's best result. Bots can use the deterministic dealer's guaranteed-solvable trays to keep scoring indefinitely, then deliberately end the game. There is no bot detection or single-attempt policy. Move counts remain visible beside scores. See [Gameplay](gameplay-fidelity.md) for dealing and scoring, and [Deployment abuse controls](deployment.md#abuse-controls-before-public-registration) for service-level limits.

## Privacy and security

The service stores usernames, credential public keys and metadata, sessions, authentication challenges, private active saves, friend relationships and ranking proofs/results. Passkey private keys remain with authenticators. The anonymous game shell and service worker contain no account data; API responses are network-only and use `Cache-Control: no-store`.

Sessions use opaque server-side tokens and HttpOnly, SameSite cookies with Secure/host-only protections on HTTPS. Unsafe requests require the configured Origin, JSON and a session-bound CSRF token. Preparing sign-in/signup creates a preauth session through a narrow same-origin bootstrap; simply reading account status does not create or replace a session cookie. Account identifiers and secrets do not belong in frontend environment variables, URLs or logs.

[WebAuthn](https://www.w3.org/TR/webauthn-3/) defines credential scope and verification. The server uses [SimpleWebAuthn](https://simplewebauthn.dev/docs/packages/server) for ceremony verification; [provider sync and discoverability](https://simplewebauthn.dev/docs/advanced/passkeys) do not guarantee recovery on every device. The [OWASP session](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) and [CSRF](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html) guides explain the cookie and origin/token defenses.
