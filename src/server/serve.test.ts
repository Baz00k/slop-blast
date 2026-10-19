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

async function fixture(
  handler: (request: Request) => Response = () =>
    new Response("SSR", { headers: { "Content-Type": "text/html" } }),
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
  });
  return (path: string, init?: RequestInit) =>
    fetch(new Request(`http://localhost${path}`, init));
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
  // Browsers ignore (and warn about) frame-ancestors in a <meta> policy.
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

test("API and server function routes are dynamic, no-store and never HTML fallback", async () => {
  const request = await fixture((req) => {
    if (new URL(req.url).pathname === "/api/health")
      return Response.json({ status: "ok" });
    return new Response("<html>not found</html>", {
      status: 404,
      headers: { "content-type": "text/html" },
    });
  });
  expect(await (await request("/api/health")).json()).toEqual({
    status: "ok",
  });
  for (const path of ["/api", "/api/unknown", "/_serverFn/unknown"]) {
    const response = await request(path);
    expect(response.status).toBe(404);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ error: "Not found" });
  }
  expect((await request("/unknown-page")).status).toBe(404);
});

test("an API route without a handler for the method never returns the HTML document", async () => {
  // Start renders the document for a matched route lacking this method's handler.
  const request = await fixture((req) =>
    req.method === "GET"
      ? Response.json({ status: "ok" })
      : new Response("<!doctype html><html>game</html>", {
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
  );
  for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
    for (const path of ["/api/health", "/_serverFn/abc"]) {
      const response = await request(path, { method });
      expect(response.status, `${method} ${path}`).toBe(404);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(await response.json()).toEqual({ error: "Not found" });
    }
  }
  expect((await request("/api/health")).status).toBe(200);
});

test("dynamic responses with immutable headers are secured, not crashed", async () => {
  const request = await fixture((req) =>
    new URL(req.url).pathname === "/api/login"
      ? Response.redirect("http://localhost/?signed-in=1", 302)
      : Response.error(),
  );
  const response = await request("/api/login");
  expect(response.status).toBe(302);
  expect(response.headers.get("Location")).toBe(
    "http://localhost/?signed-in=1",
  );
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(response.headers.get("Content-Security-Policy")).toBeTruthy();
});

test("application JSON errors retain their error codes and cookie changes", async () => {
  const request = await fixture(() =>
    Response.json(
      { error: "Passkey not found", code: "PASSKEY_NOT_FOUND" },
      {
        status: 404,
        headers: {
          "Set-Cookie": "__Host-session=; Path=/; Secure; HttpOnly; Max-Age=0",
        },
      },
    ),
  );
  const response = await request("/api/social/passkeys", { method: "DELETE" });
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({
    error: "Passkey not found",
    code: "PASSKEY_NOT_FOUND",
  });
  expect(response.headers.get("Set-Cookie")).toMatch(/Max-Age=0/);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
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
  expect(options.gracefulShutdown).toEqual({ gracefulTimeout: 5 });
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
