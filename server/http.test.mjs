import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { contentSecurityPolicy, createAppHandler } from "./http.mjs";

async function fixture(
  t,
  handler = () =>
    new Response("SSR", { headers: { "Content-Type": "text/html" } }),
) {
  const directory = await mkdtemp(join(tmpdir(), "slop-http-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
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
  return (path, init) => fetch(new Request(`http://localhost${path}`, init));
}

test("CSP allows exactly the document's bootstrap hashes, never arbitrary inline JS", () => {
  const script = "window.bootstrap = true;";
  const hash = createHash("sha256").update(script).digest("base64");
  const policy = contentSecurityPolicy(
    `<script>${script}</script><script src='/main.js'></script>`,
  );
  assert.ok(policy.includes(`script-src 'self' 'sha256-${hash}'`));
  assert.ok(!policy.includes("script-src 'self' 'unsafe-inline'"));
  assert.ok(policy.includes("frame-ancestors 'none'"));
  // Browsers ignore (and warn about) frame-ancestors in a <meta> policy.
  assert.equal(
    contentSecurityPolicy(`<script>${script}</script>`, { meta: true }),
    policy.replace("; frame-ancestors 'none'", ""),
  );
});

test("documents and health are no-store with security headers; HEAD has no body", async (t) => {
  const request = await fixture(t);
  for (const path of ["/", "/?seed=42", "/healthz"]) {
    const response = await request(path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(response.headers.get("X-Frame-Options"), "DENY");
    assert.ok(response.headers.get("Content-Security-Policy"));
    assert.equal(await (await request(path, { method: "HEAD" })).text(), "");
  }
  assert.equal((await request("/healthz", { method: "POST" })).status, 405);
});

test("only content-hashed assets have immutable caching", async (t) => {
  const request = await fixture(t);
  const script = await request("/assets/game-abcdefgh.js");
  assert.equal(
    script.headers.get("Cache-Control"),
    "public, max-age=31536000, immutable",
  );
  assert.match(script.headers.get("Content-Type"), /javascript/);
  for (const path of ["/sw.js", "/manifest.webmanifest"]) {
    assert.equal(
      (await request(path)).headers.get("Cache-Control"),
      "no-store",
    );
  }
  assert.equal(
    (await request("/icon.svg")).headers.get("Cache-Control"),
    "no-cache",
  );
  assert.equal(
    (await request("/assets/game-abcdefgh.js", { method: "POST" })).status,
    405,
  );
});

test("missing assets, source maps, dotfiles and traversal paths never return SSR", async (t) => {
  const request = await fixture(t);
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
    assert.equal(response.status, 404, path);
    assert.equal(await response.text(), "Not found\n", path);
  }
  assert.equal((await request("/%E0%A4%A")).status, 400);
});

test("API and server function routes are dynamic, no-store and never HTML fallback", async (t) => {
  const request = await fixture(t, (req) => {
    if (new URL(req.url).pathname === "/api/health")
      return Response.json({ status: "ok" });
    return new Response("<html>not found</html>", {
      status: 404,
      headers: { "content-type": "text/html" },
    });
  });
  assert.deepEqual(await (await request("/api/health")).json(), {
    status: "ok",
  });
  for (const path of ["/api", "/api/unknown", "/_serverFn/unknown"]) {
    const response = await request(path);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await response.json(), { error: "Not found" });
  }
  assert.equal((await request("/unknown-page")).status, 404);
});

test("an API route without a handler for the method never returns the HTML document", async (t) => {
  // Start renders the document for a matched route lacking this method's handler.
  const request = await fixture(t, (req) =>
    req.method === "GET"
      ? Response.json({ status: "ok" })
      : new Response("<!doctype html><html>game</html>", {
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
  );
  for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
    for (const path of ["/api/health", "/_serverFn/abc"]) {
      const response = await request(path, { method });
      assert.equal(response.status, 404, `${method} ${path}`);
      assert.equal(response.headers.get("Cache-Control"), "no-store");
      assert.deepEqual(await response.json(), { error: "Not found" });
    }
  }
  assert.equal((await request("/api/health")).status, 200);
});

test("dynamic responses with immutable headers are secured, not crashed", async (t) => {
  const request = await fixture(t, (req) =>
    new URL(req.url).pathname === "/api/login"
      ? Response.redirect("http://localhost/?signed-in=1", 302)
      : Response.error(),
  );
  const response = await request("/api/login");
  assert.equal(response.status, 302);
  assert.equal(
    response.headers.get("Location"),
    "http://localhost/?signed-in=1",
  );
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.ok(response.headers.get("Content-Security-Policy"));
});

test("application JSON errors retain their error codes and cookie changes", async (t) => {
  const request = await fixture(t, () =>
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
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), {
    error: "Passkey not found",
    code: "PASSKEY_NOT_FOUND",
  });
  assert.match(response.headers.get("Set-Cookie"), /Max-Age=0/);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
});
