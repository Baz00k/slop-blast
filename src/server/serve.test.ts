import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "srvx";
import { expect, onTestFinished, test } from "vitest";
import {
  contentSecurityPolicy,
  createAppHandler,
  serverOptions,
} from "./serve.server";
import type { Addresses } from "./move.server";

async function fixture(
  handler: (request: Request) => Response = () =>
    new Response("SSR", { headers: { "Content-Type": "text/html" } }),
  addresses?: Addresses,
) {
  const directory = await mkdtemp(join(tmpdir(), "slop-http-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, "assets"));
  await writeFile(
    join(directory, "assets", "game-abcdefgh.js"),
    "export const game = true;",
  );
  await writeFile(
    join(directory, "sw.js"),
    "self.addEventListener('fetch', () => {});",
  );
  await writeFile(join(directory, "manifest.webmanifest"), "{}");
  await writeFile(join(directory, "icon.svg"), "<svg></svg>");
  await writeFile(join(directory, ".env"), "SECRET=private");
  await writeFile(join(directory, "app.js.map"), "{}");
  const fetch = await createAppHandler({
    clientDirectory: directory,
    startHandler: handler,
    addresses,
  });
  return (path: string, init?: RequestInit) =>
    fetch(new Request(new URL(path, "http://localhost"), init));
}

test("CSP allows exactly the document's bootstrap hashes, never arbitrary inline JS", () => {
  const script = "window.bootstrap = true;";
  const hash = createHash("sha256").update(script).digest("base64");
  const policy = contentSecurityPolicy(
    `<script>${script}</script><script src='/main.js'></script>`,
  );
  expect(policy).toContain(`script-src 'self' 'sha256-${hash}'`);
  expect(policy).not.toContain("script-src 'self' 'unsafe-inline'");
  expect(policy).toContain("frame-ancestors 'none'");
  expect(
    contentSecurityPolicy(`<script>${script}</script>`, { meta: true }),
  ).toBe(policy.replace("; frame-ancestors 'none'", ""));
});

test("documents and health are no-store with security headers; HEAD has no body", async () => {
  const request = await fixture();
  for (const path of ["/", "/?seed=42", "/healthz"]) {
    const response = await request(path);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
    expect(response.headers.get("Content-Security-Policy")).toBeTruthy();
    expect(await (await request(path, { method: "HEAD" })).text()).toBe("");
  }
  expect((await request("/healthz", { method: "POST" })).status).toBe(405);
});

test("only content-hashed assets have immutable caching", async () => {
  const request = await fixture();
  const script = await request("/assets/game-abcdefgh.js");
  expect(script.headers.get("Cache-Control")).toBe(
    "public, max-age=31536000, immutable",
  );
  expect(script.headers.get("Content-Type")).toMatch(/javascript/);
  for (const path of ["/sw.js", "/manifest.webmanifest"])
    expect((await request(path)).headers.get("Cache-Control")).toBe("no-store");
  expect((await request("/icon.svg")).headers.get("Cache-Control")).toBe(
    "no-cache",
  );
  expect(
    (await request("/assets/game-abcdefgh.js", { method: "POST" })).status,
  ).toBe(405);
});

test("missing assets, source maps, dotfiles and traversal paths never return SSR", async () => {
  const request = await fixture();
  for (const path of [
    "/assets/missing.js",
    "/missing.png",
    "/.env",
    "/app.js.map",
    "/%2eenv",
    "/a%2f..%2f.env",
    "/a%5cb",
    "/assets/unknown",
  ]) {
    const response = await request(path);
    expect(response.status, path).toBe(404);
    expect(await response.text(), path).toBe("Not found\n");
  }
  expect((await request("/%E0%A4%A")).status).toBe(400);
});

test("API and server function routes are no-store and never fall back to HTML", async () => {
  const request = await fixture((req) => {
    const path = new URL(req.url).pathname;
    if (path === "/api/login")
      return Response.redirect("http://localhost/?signed-in=1", 302);
    if (path === "/api/passkeys")
      return Response.json({ code: "PASSKEY_NOT_FOUND" }, { status: 404 });
    if (path === "/api/health" && req.method === "GET")
      return Response.json({ status: "ok" });
    return new Response("<html>game</html>", {
      status: req.method === "GET" ? 404 : 200,
      headers: { "content-type": "text/html" },
    });
  });
  expect(await (await request("/api/health")).json()).toEqual({
    status: "ok",
  });
  for (const [path, method] of [
    ["/api", "GET"],
    ["/api/unknown", "GET"],
    ["/_serverFn/unknown", "GET"],
    ["/api/health", "POST"],
    ["/_serverFn/abc", "POST"],
  ]) {
    const response = await request(path, { method });
    expect(response.status, `${method} ${path}`).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ error: "Not found" });
  }
  expect(await (await request("/api/passkeys")).json()).toEqual({
    code: "PASSKEY_NOT_FOUND",
  });
  const redirect = await request("/api/login");
  expect(redirect.status).toBe(302);
  expect(redirect.headers.get("Location")).toBe(
    "http://localhost/?signed-in=1",
  );
  expect(redirect.headers.get("Content-Security-Policy")).toBeTruthy();
  expect((await request("/unknown-page")).status).toBe(404);
});

test("srvx invokes the secured production error handler on unhandled errors", async () => {
  const options = serverOptions({
    hostname: "127.0.0.1",
    port: 0,
    silent: true,
    fetch() {
      throw new Error("Internal test detail must not escape");
    },
  });
  const server = serve({ ...options, gracefulShutdown: false });
  onTestFinished(() => server.close(true));
  await server.ready();
  const response = await fetch(server.url!);
  expect(response.status).toBe(500);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(response.headers.get("Content-Security-Policy")).toBeTruthy();
  expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(await response.text()).toBe("Internal server error\n");
});

test("a moved app answers at both addresses without giving saves to anyone else", async () => {
  const origin = "https://new.example";
  const previousOrigin = "https://old.example";
  const request = await fixture(
    () =>
      new Response("<html><head></head></html>", {
        headers: { "Content-Type": "text/html" },
      }),
    { origin, previousOrigin },
  );
  // Behind the proxy both arrive over plain HTTP and differ only in Host.
  const old = (path: string, init?: RequestInit) =>
    request(`http://old.example${path}`, init);
  const next = (path: string) => request(`http://new.example${path}`);

  expect(await (await old("/.well-known/webauthn")).json()).toEqual({
    origins: [origin],
  });
  expect(
    await (await old("/.well-known/web-app-origin-association")).json(),
  ).toEqual({ [`${origin}/`]: { allow_migration: true } });
  const saves = await old("/move.html");
  expect(saves.headers.get("Content-Security-Policy")).toContain(
    `frame-ancestors ${origin}`,
  );
  expect(saves.headers.get("X-Frame-Options")).toBeNull();
  expect(await saves.text()).toContain(`saves }, "${origin}")`);
  for (const path of ["/.well-known/webauthn", "/move.html"])
    expect((await next(path)).status, path).toBe(404);

  const page = await old("/challenge/7?rules=3");
  expect(page.status).toBe(302);
  expect(page.headers.get("Location")).toBe(
    `${origin}/move?to=%2Fchallenge%2F7%3Frules%3D3`,
  );
  // Installed copies keep loading their files and API from the old address.
  for (const path of ["/sw.js", "/icon.svg", "/healthz"])
    expect((await old(path)).status, path).toBe(200);
  expect((await old("/api/unknown")).status).toBe(404);

  const home = await next("/");
  expect(await home.text()).toContain(
    `<meta name="slop-moved-from" content="${previousOrigin}">`,
  );
  expect(home.headers.get("Content-Security-Policy")).toMatch(
    /frame-src https:\/\/old\.example; frame-ancestors 'none'/,
  );
  expect(await (await next("/manifest.webmanifest")).json()).toEqual({
    migrate_from: [
      {
        id: `${previousOrigin}/`,
        install_url: `${previousOrigin}/move.html`,
      },
    ],
  });
  expect(await (await old("/manifest.webmanifest")).json()).toEqual({
    migrate_to: { id: `${origin}/`, install_url: `${origin}/` },
  });
});

test("an app that never moved serves none of it", async () => {
  const request = await fixture();
  for (const path of ["/.well-known/webauthn", "/move.html"])
    expect((await request(path)).status).toBe(404);
  const home = await request("/");
  expect(await home.text()).toBe("SSR");
  expect(home.headers.get("Content-Security-Policy")).not.toContain(
    "frame-src",
  );
  expect(await (await request("/manifest.webmanifest")).text()).toBe("{}");
});
