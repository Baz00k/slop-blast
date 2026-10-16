# Optional accounts and social play

Source implementation for the next release; the published 1.3.0 image does not contain these features. Do not deploy the old image expecting an account API. No external identity provider, email service, Redis or separate database server is required.

## Player model

Guest play is still the default. It does not require connectivity, authentication or score uploads. Local games, records, themes, skins and export/import remain available. Accounts add a chosen public username, passkey sign-in, opt-in cloud continuation, mutual friends and replay-verified rankings.

Usernames are case-insensitive unique names, 3–24 ASCII letters, numbers or underscores. Choose one knowing that it is visible in rankings and friend requests. There is no public user directory, email address, password, chat, presence feed or automatic contact upload. This first version does not support self-service username changes.

Names implying an official role, such as `admin`, `support` and `slopblast`, are reserved. There is no self-service account deletion in this initial version; operators must handle deletion requests against the database and retained backups under their privacy policy.

### Passkeys and recovery

Register a discoverable passkey using the browser's authenticator interface. Sign-in uses the passkey picker rather than a username/password form. User verification is required. The server uses SimpleWebAuthn for challenge, signature, RP ID and origin verification; it never receives an authenticator's private key.

Add a second passkey from a separate provider or security key while you still have access. Existing passkeys can be listed and removed, but the last passkey cannot be removed. Credential changes require recent verification. Browser/provider passkey synchronization and cross-device QR sign-in may help, but are controlled by that provider, not Slop Blast.

**There is no email reset, support bypass or recovery code in this version. Losing every usable passkey and every provider recovery path loses access to the account.** A local save export is game data, not proof of account ownership. Guest play and importing an export remain available even if the account is lost.

### Cloud continuation

Cloud saving is a separate opt-in action, not an effect of registration or login. This version syncs the **active game**, its mode and any ranked move proof. It does not merge historical local records, all old Daily/challenge slots, preferences or skins. Use the existing portable backup for those.

On a new device, explicitly choose whether to resume the cloud game, upload this device's game, or keep playing separately. Local play must continue when the API is unavailable. Account switching must never upload the previous player's progress implicitly.

The server assigns monotonically increasing revisions. Writes include a base revision and an idempotency ID; divergent writes return a conflict instead of selecting a winner by device time. Pause automatic synchronization on conflict, preserve both copies and let the player choose. Before replacing the local game, retain its snapshot locally. Local stashes are subject to browser eviction; export important progress separately.

Recovery archives retain the latest five unranked game copies, without duplicating ranked move logs. Download any important copy before creating more. Ranked proof storage is bounded separately and no longer-needed proofs are pruned; browser storage is still not a durable backup.

Ranked proofs travel with the cloud snapshot so a run can continue on another device. Portable legacy-format backups remain game data; a resumed or imported game without a valid server-issued proof is unranked.

### Friends

Send a request using an exact username. The recipient must accept it. Either person can remove a friendship; pending requests can be declined or canceled. Blocking removes the relationship and prevents new requests until unblocked. There is no automatic acceptance of crossed requests and no arbitrary user search endpoint.

Friend rankings include the signed-in player and accepted friends. Global rankings contain public usernames and scores. Friendships do not grant access to private saves, passkeys or sessions.

### Rankings

Classic and UTC Daily have separate global and friend rankings, with one best completed result per player. Only a signed-in, server-issued run can qualify. Ordinary guest games, chosen-seed challenges, old records and imported positions cannot be promoted by submitting a claimed score.

A submission contains a run ID and an ordered placement log. The server reconstructs Rules 3 play from the issued seed, checks each move and requires an actual terminal game. Scores come from the reconstructed state, never a client-supplied total. Identical retries are idempotent; a different proof cannot replace an already submitted run.

The initial replay protocol accepts up to 2,000 placements. This is a submission-resource limit, **not a gameplay limit**: longer games remain playable and saveable but cannot enter this version's rankings. A future verified checkpoint protocol can lift the limit without trusting client checkpoints.

Issued runs expire after seven days. Expiry removes ranked eligibility, not the ordinary cloud game. The initial limits allow ten run starts and ten score-verification attempts per account per hour, with at most twenty unfinished runs. Save retries retain the latest twenty acknowledged mutation IDs per account for up to thirty days. These limits bound a small single-server deployment; monitor load and add trusted-proxy abuse controls before opening registration widely.

Replay verification proves legal deterministic play, **not human play or freedom from bots, solvers or seed foreknowledge**. Daily seeds remain the public YYYYMMDD UTC values for compatibility with offline play. A run is associated with the day it was issued, even if completed after midnight.

## Operator setup

Use Node 24 and one app process with its own SQLite directory. The existing Docker image runs as UID/GID 1000 with a read-only root filesystem. Compose mounts the `slop-data` named volume at `/data`; the database, WAL and shared-memory files stay together. Fresh volumes inherit `/data`'s non-root ownership. For an existing bind mount, provision the directory for UID/GID 1000 before starting; do not run the app as root to hide permission errors.

Set the exact stable browser-facing origin:

```sh
export SLOP_PUBLIC_ORIGIN=https://slop-blast.buzuk.dev
export SLOP_RP_ID=slop-blast.buzuk.dev
```

The sample uses the game's existing hostname, not a new domain. Confirm it is the hostname you intend to retain before enrolling real users. RP ID defaults to the configured origin's hostname. It must not contain a scheme, path or port. Production requires HTTPS; HTTP is only allowed on loopback for local development. No origin or RP ID is derived from untrusted request or forwarded headers. Traefik terminates TLS as before; do not expose the container port publicly.

An empty `SLOP_PUBLIC_ORIGIN` deliberately disables account features while preserving guest play. Invalid nonempty configuration must fail closed. Configuration is server-only; no secrets or account identifiers belong in `VITE_*`, the anonymous SSR shell or the service-worker cache.

For local development:

```sh
SLOP_PUBLIC_ORIGIN=http://localhost:5173 SLOP_RP_ID=localhost npm run dev
```

Use the actual Vite port and keep the browser hostname identical. Use `localhost`, not `127.0.0.1`: Chromium rejects IP-address RP IDs even when the IP origin is a secure-context exception. HTTP LAN addresses are not a WebAuthn secure context; use trusted HTTPS for physical-device testing.

The service worker caches the anonymous game only. API routes are network-only and return `Cache-Control: no-store`. Sessions use opaque server-side tokens with HttpOnly, SameSite cookies and Secure/host-only protections in HTTPS production. Every unsafe request requires the exact configured Origin, JSON content type and a session-bound CSRF token. Session and challenge state lives in SQLite, not a frontend token store. The initial service uses persisted global, ceremony and account quotas rather than trusting client-supplied IP headers. Per-actor limits are checked before shared quotas. Anonymous leaderboard traffic and authenticated requests have separate capacity buckets; anonymous streamed bodies are capped at sixteen globally and one per preauth session.

Reading account status does not create or replace a session cookie. Preparing an explicit sign-in/signup initializes a preauth session with a same-origin JSON request; only that narrow bootstrap can run without an existing CSRF token. It requires the exact configured Origin and cannot perform private account actions. This keeps a stale status read from overwriting the authenticated cookie issued by a concurrent successful ceremony.

**This is not DDoS or Sybil protection.** Open registration makes fake accounts cheap: roughly ten accounts could exhaust the shared authenticated request budget, and several could occupy concurrent upload slots. New visitors also share preauth capacity. Before public registration, configure trusted-proxy per-IP limits at Traefik for registration, session creation and signed-in requests, plus appropriate connection/body timeouts. Do not change the app's origin/RP-ID policy or trust arbitrary forwarded IP headers as a shortcut.

## Backups and restore

A Docker volume is persistence, **not a backup**. Decide who owns backups, their retention and acceptable data loss before enabling public registrations. The application cannot copy snapshots to an off-host service without operator configuration.

Create a SQLite-consistent backup while the app runs:

```sh
docker compose exec slop-blast node server/backup.mjs /data/backups/pre-update.sqlite
docker compose cp slop-blast:/data/backups/pre-update.sqlite ./pre-update.sqlite
```

Use a unique destination each time. The command refuses to overwrite an existing snapshot and checks integrity. It uses SQLite's online backup API so committed WAL changes are included, then finalizes a self-contained rollback-journal snapshot suitable for a read-only restore mount. Do not copy only the live `.sqlite` file. Snapshots contain credential public keys, public usernames and private saves/session material: encrypt off-host copies, restrict access, and do not commit them to git or serve them through the app.

Before a schema-changing update, make and verify a snapshot, record the old image digest and schema version, and retain the compatible pair. Migrations are transactional and refuse a database newer than the code understands. A failed migration must prevent the production listener from becoming ready. Rolling back code alone is not a database downgrade.

The account implementation currently uses **schema 2**. Opening a schema-1 account database performs a transactional 1→2 migration before listening: it builds a best-per-player ranking table from submitted runs and compacts retained save-retry metadata. Fresh databases migrate through the same numbered versions. Back up before this upgrade, allow startup time for the ranking backfill and retain the schema-1 snapshot with its matching old image. A schema-1-only image refuses a schema-2 database; rollback requires restoring the pre-upgrade snapshot into a new volume, not pointing old code at the upgraded volume. The restore tool accepts snapshots from schemas 1 and 2; an older snapshot is migrated by the current app on startup.

Restore into a **new volume**, not over a live database. Stop the app first, restore the snapshot with UID/GID 1000 ownership and restrictive permissions, run integrity checks, and invalidate all restored sessions and pending authentication challenges before serving traffic. Start the matching image/schema, test sign-in using a real passkey and verify a known save, friendship and score. Only then attach the original stable HTTPS origin. Restoring an old snapshot necessarily loses changes since that snapshot; communicate the loss window.

`node server/restore.mjs SNAPSHOT.sqlite NEW.sqlite` makes a separate consistent copy, checks schema/integrity and removes restored sessions/challenges. It refuses an existing destination and leaves the original snapshot unchanged. Run it as UID/GID 1000 using the matching source-built image, with the snapshot directory mounted read-only and the new volume mounted at `/data`; then set `SLOP_DB_PATH` to the restored file. The command is not a live-database replacement mechanism. Keep the original volume untouched until the restore rehearsal succeeds.

Keep at least one rehearsed off-host restore. Browser exports protect unsynced local progress separately; neither a database backup nor a container volume includes a guest browser's storage.

## Verification boundaries

Automated tests use Chromium's virtual WebAuthn authenticator for real cryptographic registration and sign-in, plus request-level authorization, conflict and replay rejection tests. These do not prove real biometric prompts, provider synchronization, cross-platform QR pairing, Safari/iOS behavior or disaster recovery on the deployment host. Exercise those paths on physical devices before public enrollment.

The completed source verification includes 276 unit tests, 16 Node HTTP/backup/restore tests and 120 passing desktop/phone Chromium cases (six intentional platform-specific skips). Browser coverage includes signed passkey ceremonies and failure cases, cross-device continuation and conflicts, account-switch isolation, end-to-end ranked play with reload, same-account re-verification during an ambiguously committed save, cross-tab CSRF rotation and late session/bootstrap responses. Guest mounting and local saves are also tested without the secure-context-only `crypto.randomUUID` API; an actual insecure HTTP origin was checked separately. The hardened container passes restart/replacement persistence, online backup/restore and invalid-origin startup checks. Build, type checking, formatting, dependency audit and Compose validation also pass. These are local results, not claims about a deployed instance.

No image publication, release tag or deployment is implied by implementing this source branch. Publishing remains an explicit reviewed action.
