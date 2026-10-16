<img src="public/icon.svg" width="88" height="88" alt="Slop Blast mint block S icon">

# Slop Blast

A free, ad-free block puzzle for your browser and home screen, with offline guest play and optional passkey accounts. No analytics.

## Local development

Use the Node version in [`.nvmrc`](.nvmrc) and the Nub version pinned by [`package.json`](package.json).

```sh
nub ci
PUBLIC_ORIGIN=http://localhost:5173 RP_ID=localhost nub run dev
```

Use `localhost` and match `PUBLIC_ORIGIN` to the port printed by the dev server. Omit the environment variables for guest-only play. The server reads process environment variables; it does not load `.env` automatically.

For a production-server check, build before starting:

```sh
nub run build
PUBLIC_ORIGIN=http://localhost:8080 RP_ID=localhost nub run start
```

## Focused guidance

- [Development](docs/development.md): browser-only imports and physical-device validation.
- [Deployment](docs/deployment.md): HTTPS routing, persistent storage, updates and public-registration controls.
- [Account recovery and ranking trust](docs/accounts-and-social.md): recovery boundaries, deletion and what verified scores prove.
- [Gameplay evidence](docs/gameplay-fidelity.md): publisher sources and the limits of the Block Blast! comparison.

Built in [T3 Code](https://t3.codes).
