# Deploying Slop Blast

Slop Blast is a static React/Vite PWA. The production image contains the compiled site and nginx; Node.js is only used in the build stage. No API, database, accounts, analytics service, or server-side save storage is needed. Browser storage holds saves and preferences. Shared scores are self-reported.

## Build from source

Use a trusted source checkout and Docker with Compose:

```sh
docker compose up --build -d
docker compose ps
curl --fail http://localhost:8080/healthz
```

The service listens on port 8080 inside the container and binds to `127.0.0.1:8080` on the host. It runs as UID/GID 101 with a read-only root filesystem, a temporary `/tmp`, no Linux capabilities, and privilege escalation disabled. It requires no writable data volume. Logs go to stdout/stderr and may include request URLs, including challenge links; configure host log retention to suit your privacy requirements.

## HTTPS and a public origin

Serve from the root of a stable HTTPS origin, such as `https://play.example.com/`. The manifest uses root-relative URLs and scope `/`; subdirectory deployment is not supported by this configuration. Obtain a trusted TLS certificate and redirect HTTP to HTTPS at your reverse proxy.

For example, a host-installed Caddy proxy can use this Caddyfile:

```caddyfile
play.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

Point DNS at the host and allow inbound ports 80/443 for the proxy and certificate validation. Do not expose port 8080 publicly. If the proxy itself runs in Docker, connect both services to a private Docker network and proxy to `slop-blast:8080`; its own `127.0.0.1` is not the application container. Keep HTTPS enabled on the browser-facing connection. Add HSTS at the TLS proxy only after confirming HTTPS works and understanding its persistence.

Service workers and installability require HTTPS, except on localhost. `http://192.168.x.x:8080` on a phone is not equivalent to localhost. First load the app online over HTTPS before expecting offline play. A different hostname, scheme, or port is a different origin and does not inherit existing saves or installed caches.

## CI and private GHCR images

`.github/workflows/ci.yaml` installs with `npm ci`, runs unit tests and the production build, runs Chromium tests when a Playwright configuration exists, then builds and smoke-tests the container. The browser configuration must define a `chromium` project and start its test server. Actions are pinned to full commit SHAs. Update those pins deliberately as upstream versions change.

Publishing runs only for pushes to `main` or `v*` tags in a **private repository**, after checks pass. It uses `GITHUB_TOKEN` with `packages: write`, not a stored long-lived publish credential. Fork PRs receive no publishing step. Branch protection and tag rules should restrict who can publish. The published path is `ghcr.io/<owner>/<repository>` in lowercase, with `main`/`latest` branch tags, version tags, and commit-SHA tags as appropriate. Check the GHCR package's visibility and repository access settings; the workflow does not change an existing package's visibility. Keep it private if the source is private.

To pull a private package on a deployment host, authenticate with a GitHub identity granted access and a token with `read:packages` (authorize organization SSO if required). Use your secret manager or enter the token at the terminal prompt; never put it in Compose, a repository file, a URL, or a chat message:

```sh
docker login ghcr.io --username YOUR_GITHUB_USERNAME
docker pull ghcr.io/owner/slop-blast:main
```

Use a Docker credential helper to avoid plaintext credential storage. For repeatable rollouts, prefer a specific published version or image digest rather than the moving `main`/`latest` tag. To use GHCR with Compose, create a deployment-only override outside the source tree:

```yaml
# compose.production.yaml
services:
  slop-blast:
    image: ghcr.io/owner/slop-blast:v1.0.0
```

```sh
docker compose -f compose.yaml -f compose.production.yaml pull
docker compose -f compose.yaml -f compose.production.yaml up -d --no-build
```

`--no-build` is important because the base Compose file also defines a source build. The same process with an older known-good image rolls back the static site. Rolling back files does not roll back browser saves or an already active service worker.

## Caching, updates, and routing

- HTML, manifests, service-worker scripts, registration scripts, and Workbox runtime scripts receive `Cache-Control: no-store`.
- Vite content-hashed files under `/assets/` receive a one-year immutable cache policy. Unhashed files revalidate.
- Navigation paths fall back to `index.html`; missing static assets return 404 instead of HTML.
- `/healthz` returns `200 ok` without depending on the application or browser storage.
- Responses include a same-origin content security policy, MIME-sniffing protection, framing denial, a referrer policy, and disabled camera/microphone/location permissions. Inline styles remain allowed for React's dynamic presentation. HSTS belongs at the HTTPS proxy.

Do not override these cache rules at a CDN. `no-store` controls HTTP caching, not the service worker's intentional offline cache. The PWA is configured for prompted updates: existing tabs can keep their current worker and cached version until the update is accepted or the browser activates a newer worker. Verify a deployment in a fresh profile as well as an already-installed session. Never tell users to clear site data as a routine update step: that can erase their saves.

## Verification checklist

Run checks against your actual build and deployment; this document does not certify their result.

```sh
npm ci
npm test
npm run build
docker compose config
docker compose up --build -d
curl --fail -i http://localhost:8080/healthz
curl --fail -I http://localhost:8080/index.html
curl --fail -I http://localhost:8080/sw.js
curl --fail -I http://localhost:8080/manifest.webmanifest
curl --fail -I http://localhost:8080/a/challenge/path
```

Check that a real hashed `/assets/…` file has an immutable cache header, a nonexistent `.js` file returns 404, and `/icon-192.png`, `/icon-512.png`, `/icon-maskable.png`, and `/apple-touch-icon.png` return PNGs. In browser developer tools, check the manifest and registered service worker; load once online, then test offline reload, local save restoration, update prompts, and home-screen installation on a real iOS and Android device. Test challenge links on the final HTTPS origin. There is no authoritative server to validate a score or recover a deleted local save.

Base images use maintained major/stable tags, not immutable digest pins. Rebuild with `docker compose build --pull` to incorporate base-image security updates; use reviewed digest pins if your deployment requires bit-for-bit base-image reproducibility. Keep source downloads, package registry access, container registry access, and browser traffic on HTTPS. Protect access to the source repository and private package separately from access to the deployed site: making the image private does not make the public game URL private.
