# ADR: optional passkey profiles (phase 2)

Status: design history, superseded by the authorized account implementation and [current account guide](accounts-and-social.md). Research checked 2026-10-16. The user authorized optional login, leaderboard, cross-device saves and friends after the backend migration. Differences from this proposal are documented in the current guide; in particular, initial cloud continuation covers the active game rather than the full portable backup.

## Decision and boundaries

Keep the client-side, offline-first guest game as the default. Later, offer an optional passkey-only profile for opted-in save sync and completed-run scores/friend comparisons. Show profile/save-score invitations after a game finishes, never as a prerequisite or mid-run interruption. No email, passwords, OAuth, chat, feeds, or mandatory accounts. Existing self-reported challenge links remain usable without a profile. Current baseline: [deployment](deployment.md), [engine](../src/game/engine.ts).

### Hosting and durability

- Build account endpoints in the consolidated **TanStack Start Node server**, using same-origin server routes/functions behind the existing Traefik. Keep its port private; do not bundle another proxy. The earlier separate-nginx/API plan is superseded. Account/API unavailability must not prevent cached guest play.
- Start with one API instance and SQLite on a durable named volume, mounting the database directory (including journal/WAL files), never the container writable layer. Store profiles, credentials, sessions, challenges, opt-in saves, and score submissions with foreign keys and unique credential/submission IDs. A volume survives container replacement; it is not a backup. [5]
- Use numbered, transactional schema migrations before serving traffic; fail closed on unsupported schemas. Back up before migrations and document compatible image/schema rollback pairs. Schedule encrypted off-host SQLite-consistent snapshots using the Online Backup API or `VACUUM INTO`, not a blind copy of a live database file. Define retention and acceptable data loss. Rehearse restore into a fresh volume with the matching API/schema, integrity checks, credential login, and score/save checks; invalidate restored sessions/challenges. [6]

### Domain is a blocking input

Obtain the operator's **actual stable HTTPS hostname before configuring passkeys**. No guessed production domain or preview-host enrollment. Set a fixed RP ID to the game hostname (no scheme, port, or path); explicitly allow the exact HTTPS frontend origin (scheme, host, port). Do not derive either from arbitrary request/proxy headers. WebAuthn requires a secure context and binds credentials to an RP ID. [1, 2]

A deployment-origin change breaks the old exact-origin policy and separates browser-local saves; export/import saves before moving. Changing the RP ID makes existing credentials unusable for the new RP, so plan re-enrollment while the old deployment remains accessible. An origin change alone does **not** inherently invalidate a credential if the same RP ID remains valid and the new origin is explicitly authorized; do not confuse origin storage boundaries with credential scope. Keep both stable rather than promise automatic migration. [1, 2; deployment notes above]

### Authentication and sessions

- Use maintained `@simplewebauthn/server` and its browser companion, pinned/reviewed when implementing. Delegate WebAuthn parsing, signatures, RP ID hash, origin, challenge, and user-verification checks to the library; no handwritten authentication cryptography. Require user verification at both option generation and server verification for registration and login. [2]
- Require discoverable credentials for usernameless login: the passkey picker identifies the profile, without an entered email/username. Use an opaque server-generated user handle, resolve credentials to their owning profile, and check returned user-handle consistency. Support synced passkeys, but discoverability does not guarantee synchronization: the authenticator/provider controls backup and sync. Never promise universal cross-device availability. [1, 3]
- Issue random registration/login challenges on the server. Bind each to its pre-auth session, ceremony, and pending profile where relevant; expire after five minutes. Atomically consume on a verification attempt, including failure, to prevent reuse and concurrent replay. Only create the profile/session after successful verification. Persist credential ID, public key, user handle, counter, transports, and backup/device metadata; let the library handle counters, including authenticators returning zero. [2, 3]
- Use opaque server-side sessions with `Secure`, `HttpOnly`, host-only `__Host-` cookies and explicit `SameSite=Lax` (or Strict after navigation testing). Rotate on login; enforce server-side expiry, logout, and revocation. Protect all state-changing routes, including registration/login and passkey management, using maintained CSRF middleware with session-bound tokens and exact Origin checks. SameSite alone is insufficient. Rate-limit ceremonies and submissions; authorize ownership server-side. [4]
- No server secrets in frontend bundles, `VITE_*`, localStorage, URLs, or logs. Passkey private keys stay with authenticators/providers. Keep API credentials/session material out of service-worker caches; API authentication/private responses use `no-store`. [1, 4]

### Multiple passkeys and honest recovery

Allow adding, labeling, listing, and revoking multiple passkeys per profile; require recent passkey verification for credential changes. Encourage a second independent device/provider or security key before revoking the last usable credential. Provider sync/recovery may restore access, but the game cannot guarantee it. If every usable passkey and provider recovery path is lost, the profile is unrecoverable: no email/password fallback, support bypass, or claim that a save export proves ownership. Guest play and save import still work. [1, 3]

### Scores and opt-in sync

- Passkey login proves profile control, not an honest score. For a **replay-verified** score, submit a bounded ordered placement log, server-issued run/challenge ID and seed, and explicit `rulesVersion`; re-simulate the deterministic engine server-side, checking every placement, dealer transition, terminal state, and computed score. Deduplicate submissions and separate legacy/current rules. Existing saves lack a complete move log, so cannot become verified retroactively. Unknown versions, oversized logs, illegal moves, and client-supplied board/score authority are rejected. This is a proposed protocol, not an existing server feature. [Local engine above]
- Replay proves rule consistency, not human play or freedom from bots/search/seed foreknowledge. Keep imported/offline/unverifiable results visibly **self-reported**, outside verified rankings; do not silently upgrade their trust level.
- Profile sync is separately opt-in, not implied by registration. Preserve local saves and export/import when offline, logged out, or the API fails. Queue opted-in updates with idempotency IDs; use server revisions for optimistic concurrency. On divergent runs, preserve both and ask which to resume; never silently overwrite via device-clock last-write-wins. Signing out must not delete guest saves or upload another player's local data.

## Start/ship gates

Confirm domain/RP ID and backup owner first. Before enabling profiles, test expired/reused challenges, wrong origins/RP IDs, missing UV, CSRF, cross-profile access, multiple-passkey loss/revocation, restore/migration rollback, tampered/versioned replays, offline API failure, sync conflicts, and real iOS/Android/browser passkey flows. Public social discovery/rankings require a separate abuse/privacy decision; they are not authorization to expand this phase.

## Primary sources

1. [W3C WebAuthn](https://www.w3.org/TR/webauthn-3/): RP ID, client-side discoverable credentials, registration/authentication verification.
2. [SimpleWebAuthn server](https://simplewebauthn.dev/docs/packages/server): verification and persisted credential data (queried through Context7).
3. [SimpleWebAuthn passkeys](https://simplewebauthn.dev/docs/advanced/passkeys): discoverability, usernameless authentication, remembering/consuming challenges, backup state.
4. OWASP [sessions](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) and [CSRF](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html): cookies, expiry, token/origin defenses.
5. [Docker volumes](https://docs.docker.com/engine/storage/volumes/): persistence lifecycle.
6. [SQLite backup](https://www.sqlite.org/backup.html): consistent live snapshots and alternatives.
