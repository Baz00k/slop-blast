# Account recovery and ranking trust

## Recovery and deletion

For a backup passkey, use an independent provider or security key: two credentials in one provider can share a failure or recovery path. Provider synchronization and cross-device QR sign-in depend on the browser and provider; they do not guarantee recovery everywhere.

There is no support bypass for lost passkeys. Local game data does not prove account ownership. Account deletion requires operator handling, including a policy for retained [database backups](backups.md).

Browser-local progress is subject to storage eviction; installation does not make it a durable backup.

## Ranking trust limits

Verification proves legal placements and server-computed scores, not human play or fair seed selection. Classic accepts client-selected seeds: a modified client can practise a favourable seed or relabel a Challenge/Daily seed as Classic. Enforcing provenance would require server-issued, single-use Classic starts and a defined offline fallback.

Rules 3 and rules 4 runs share leaderboards and records. Rules 4 deals more rewarding trays, so its scores run higher; no score decreases.

Daily seeds are public and attempts are repeatable. Bots can exploit guaranteed-solvable trays to score indefinitely, then deliberately end the game. There is no bot detection or single-attempt policy. [Deployment abuse controls](deployment.md#abuse-controls-before-public-registration) protect service capacity, not competitive fairness.
