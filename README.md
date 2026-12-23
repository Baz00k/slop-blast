<img src="public/icon.svg" width="88" height="88" alt="Slop Blast mint block S icon">

# Slop Blast

A free block puzzle for your browser and home screen, with offline guest play and optional passkey accounts. No ads, no analytics.

Drag three blocks at a time onto an 8×8 grid. Fill a row or column to clear it, and clear again within three moves to build a combo.

<p align="center">
  <img src="docs/screenshots/mobile.png" height="400" alt="Slop Blast on a phone in the dark theme with Gems blocks: a nearly full row previews its clear">
  <img src="docs/screenshots/desktop.png" height="400" alt="Slop Blast on desktop in the Midnight theme with Jellies blocks, with the daily challenge and how-to-play panel beside the board">
</p>

## Run it yourself

You need Docker with Compose. Pick a version from the [releases](https://github.com/Baz00k/slop-blast/releases) and check out its tag, so the Compose files match the image:

```sh
git clone --branch v3.1.0 https://github.com/Baz00k/slop-blast.git
cd slop-blast
export APP_IMAGE=ghcr.io/baz00k/slop-blast:v3.1.0
export PUBLIC_ORIGIN=http://localhost:8080 RP_ID=localhost
docker compose -f compose.yaml -f compose.local.yaml up -d --no-build
```

Open <http://localhost:8080>. To host it for other people, follow [Deployment](docs/deployment.md); phones need HTTPS for offline play and passkeys.

## Local development

Use the Node version in [`.nvmrc`](.nvmrc) and the [Nub](https://nubjs.com) version pinned by [`package.json`](package.json).

```sh
npm install -g @nubjs/nub@0.9.6
nub ci
PUBLIC_ORIGIN=http://localhost:5173 RP_ID=localhost nub run dev
```

Use `localhost` and match `PUBLIC_ORIGIN` to the port printed by the dev server. Omit the environment variables for guest-only play. The server reads process environment variables; it does not load `.env` automatically.

For a production-server check, build before starting:

```sh
nub run build
PUBLIC_ORIGIN=http://localhost:8080 RP_ID=localhost nub run start
```

## Related guides

- [Development](docs/development.md): server-only configuration and physical-device validation.
- [Deployment](docs/deployment.md): HTTPS routing, persistent storage, backups, updates and public-registration controls.
- [Releases](docs/releases.md): version alignment, publication and channel promotion.
- [Account recovery and ranking trust](docs/accounts-and-social.md): recovery boundaries, what the server stores, deletion and what verified scores prove.
- [Gameplay rules](docs/gameplay.md): how trays are dealt and what a rules version covers.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md), and [SECURITY.md](SECURITY.md) for reporting vulnerabilities. The [release notes](https://github.com/Baz00k/slop-blast/releases) are the changelog.

## Licence

[MIT](LICENSE). The bundled fonts, [DM Sans](public/LICENSE-DM-Sans.txt) and [Manrope](public/LICENSE-Manrope.txt), use the SIL Open Font License 1.1.

Slop Blast is an independent project, not affiliated with any other block puzzle game.

Built in [T3 Code](https://t3.codes).
