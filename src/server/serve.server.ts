import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve, type ServerOptions } from "srvx";
import { initializeSocial } from "./social.server";

type Handler = (request: Request) => Response | Promise<Response>;

const mimeTypes: Record<string, string> = {
  css: "text/css; charset=utf-8",
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  webmanifest: "application/manifest+json; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
};

const apiPath = (path: string) => /^\/(?:api|_serverFn)(?:\/|$)/.test(path);
const isHtml = (response: Response) =>
  !!response.headers.get("content-type")?.includes("text/html");
const missing = () => new Response("Not found\n", { status: 404 });
const onlyGet = () =>
  new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });

/** Hash the actual inline bootstrap scripts instead of allowing arbitrary inline JS.
 * HTML is intentionally buffered here. Keep this policy in sync if streaming SSR is
 * introduced later; a per-request nonce is preferable for a streaming document.
 * Browsers ignore frame-ancestors in a <meta> policy, so the offline shell omits it.
 */
export function contentSecurityPolicy(html = "", { meta = false } = {}) {
  const hashes = new Set<string>();
  for (const [, attributes, body] of html.matchAll(
    /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi,
  )) {
    if (/\bsrc\s*=/i.test(attributes) || !body.trim()) continue;
    hashes.add(
      `'sha256-${createHash("sha256").update(body).digest("base64")}'`,
    );
  }
  return [
    "default-src 'self'",
    `script-src 'self' ${[...hashes].join(" ")}`.trim(),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    ...(meta ? [] : ["frame-ancestors 'none'"]),
  ].join("; ");
}

// Always copy headers: Response.redirect() and fetch() responses are immutable.
export async function secureResponse(
  response: Response,
  method = "GET",
  cacheControl?: string,
) {
  const headers = new Headers(response.headers);
  let body: BodyInit | null = response.body;
  let html: string | undefined;
  if (isHtml(response)) {
    html = await response.text();
    body = html;
    headers.delete("content-length");
  }
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  headers.set("Content-Security-Policy", contentSecurityPolicy(html));
  if (cacheControl) headers.set("Cache-Control", cacheControl);
  else if (!headers.has("cache-control"))
    headers.set("Cache-Control", "no-store");
  return new Response(method === "HEAD" ? null : body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function cacheControl(path: string) {
  if (/^\/assets\/.+-[\w-]{8,}\.[a-z0-9]+$/i.test(path))
    return "public, max-age=31536000, immutable";
  if (
    /(?:\.html|\.webmanifest|^\/sw\.js|^\/workbox-[^/]+\.js|^\/registerSW\.js)$/.test(
      path,
    )
  )
    return "no-store";
  return "no-cache";
}

/** Only known build files can be served. Never resolve a URL to a filesystem path.
 * This also prevents source, dotfiles, or traversal paths from escaping the build.
 */
export async function createAppHandler({
  clientDirectory,
  startHandler,
}: {
  clientDirectory: string;
  startHandler: Handler;
}): Promise<Handler> {
  const directory = resolve(clientDirectory);
  const files = new Map<string, string>();
  for (const entry of await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue;
    const absolute = resolve(entry.parentPath, entry.name);
    const relative = absolute.slice(directory.length + 1);
    if (relative.split("/").some((segment) => segment.startsWith(".")))
      continue;
    if (relative.endsWith(".map")) continue;
    files.set(`/${relative}`, absolute);
  }

  return async function fetch(request) {
    let path: string;
    try {
      path = decodeURIComponent(new URL(request.url).pathname);
    } catch {
      return secureResponse(
        new Response("Bad request\n", { status: 400 }),
        request.method,
      );
    }
    const readable = request.method === "GET" || request.method === "HEAD";
    let response: Response;
    if (
      path.split("/").some((segment) => segment.startsWith(".")) ||
      path.includes("\\")
    ) {
      response = missing();
    } else if (path === "/healthz") {
      response = readable
        ? new Response("ok\n", {
            headers: { "content-type": "text/plain; charset=utf-8" },
          })
        : onlyGet();
    } else if (files.has(path) && !apiPath(path)) {
      response = readable
        ? new Response(await readFile(files.get(path)!), {
            headers: {
              "Content-Type":
                mimeTypes[path.split(".").pop()!] ?? "application/octet-stream",
              "Cache-Control": cacheControl(path),
            },
          })
        : onlyGet();
    } else if (
      !apiPath(path) &&
      (path.startsWith("/assets/") || /\.[a-z0-9]+$/i.test(path))
    ) {
      response = missing();
    } else {
      response = await startHandler(request);
      // Unknown API/RPC routes must not masquerade as an HTML game document.
      // Start also renders the document when a server route exists but has no
      // handler for the request method (POST /api/health), so a successful HTML
      // response is never a legitimate API result here.
      if (
        apiPath(path) &&
        isHtml(response) &&
        (response.status === 404 || response.ok)
      ) {
        await response.body?.cancel();
        response = Response.json({ error: "Not found" }, { status: 404 });
      }
      return secureResponse(response, request.method, "no-store");
    }
    return secureResponse(response, request.method);
  };
}

export function serverOptions(
  options: Omit<ServerOptions, "error" | "gracefulShutdown">,
): ServerOptions {
  return {
    ...options,
    // srvx interprets this value in seconds, not milliseconds.
    gracefulShutdown: { gracefulTimeout: 5 },
    error(error) {
      console.error("Request failed", error);
      return secureResponse(
        new Response("Internal server error\n", {
          status: 500,
          headers: {
            "Cache-Control": "no-store",
            "Content-Type": "text/plain; charset=utf-8",
          },
        }),
      );
    },
  };
}

/** The production Node server: built client files plus Start's fetch handler. */
export async function serveApp(
  start: { fetch: Handler },
  clientDirectory: URL,
) {
  // New database/WAL files contain credentials and saves. Restrict their default
  // permissions before the application opens them.
  process.umask(0o077);
  initializeSocial();
  const fetch = await createAppHandler({
    clientDirectory: fileURLToPath(clientDirectory),
    startHandler: (request) => start.fetch(request),
  });
  const server = serve(
    serverOptions({
      hostname: process.env.HOST ?? "0.0.0.0",
      port: Number(process.env.PORT ?? 8080),
      fetch,
    }),
  );
  await server.ready();
  console.log(`Slop Blast listening at ${server.url}`);
}
