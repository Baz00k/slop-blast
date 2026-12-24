import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve, type ServerOptions } from "srvx";
import { APP_NAME } from "../app-name";
import { readSocialConfig } from "./config.server";
import {
  atPreviousAddress,
  hasMoved,
  movedManifest,
  previousAddressFile,
  redirectToNewAddress,
  type Addresses,
} from "./move.server";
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
  webp: "image/webp",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  wav: "audio/wav",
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

export function contentSecurityPolicy(
  html = "",
  { meta = false, frames = "", framedBy = "" } = {},
) {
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
    ...(frames ? [`frame-src ${frames}`] : []),
    ...(meta ? [] : [`frame-ancestors ${framedBy || "'none'"}`]),
  ].join("; ");
}

export async function secureResponse(
  response: Response,
  method = "GET",
  cacheControl?: string,
  /** The one address this page may show in a frame, or be shown by. */
  { frames = "", framedBy = "" } = {},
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
  if (!framedBy) headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  headers.set(
    "Content-Security-Policy",
    contentSecurityPolicy(html, { frames, framedBy }),
  );
  if (cacheControl) headers.set("Cache-Control", cacheControl);
  else if (!headers.has("cache-control"))
    headers.set("Cache-Control", "no-store");
  return new Response(method === "HEAD" ? null : body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** Tells the page where to look for saves from before the move. */
async function nameAddress(response: Response, previousOrigin: string) {
  const html = await response.text();
  return new Response(
    html.replace(
      /<head>/i,
      `<head><meta name="slop-moved-from" content="${previousOrigin}">`,
    ),
    response,
  );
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

export async function createAppHandler({
  clientDirectory,
  startHandler,
  addresses,
}: {
  clientDirectory: string;
  startHandler: Handler;
  addresses?: Addresses | null;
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
    const moved = hasMoved(addresses) ? addresses : null;
    const previous = !!moved && atPreviousAddress(request, moved);
    const file = previous && readable && previousAddressFile(path, moved);
    if (file)
      return secureResponse(file, request.method, "no-store", {
        framedBy: moved.origin,
      });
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
      const content = await readFile(files.get(path)!);
      response = readable
        ? new Response(
            moved && path === "/manifest.webmanifest"
              ? movedManifest(content.toString(), previous, moved)
              : content,
            {
              headers: {
                "Content-Type":
                  mimeTypes[path.split(".").pop()!] ??
                  "application/octet-stream",
                "Cache-Control": cacheControl(path),
              },
            },
          )
        : onlyGet();
    } else if (
      !apiPath(path) &&
      (path.startsWith("/assets/") || /\.[a-z0-9]+$/i.test(path))
    ) {
      response = missing();
    } else if (previous && readable && !apiPath(path)) {
      response = redirectToNewAddress(request, moved);
    } else {
      response = await startHandler(request);
      if (
        apiPath(path) &&
        isHtml(response) &&
        (response.status === 404 || response.ok)
      ) {
        await response.body?.cancel();
        response = Response.json({ error: "Not found" }, { status: 404 });
      }
      if (moved && !previous && isHtml(response))
        return secureResponse(
          await nameAddress(response, moved.previousOrigin),
          request.method,
          "no-store",
          { frames: moved.previousOrigin },
        );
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

export async function serveApp(
  start: { fetch: Handler },
  clientDirectory: URL,
) {
  process.umask(0o077);
  initializeSocial();
  const fetch = await createAppHandler({
    clientDirectory: fileURLToPath(clientDirectory),
    startHandler: (request) => start.fetch(request),
    addresses: readSocialConfig(),
  });
  const server = serve(
    serverOptions({
      hostname: process.env.HOST ?? "0.0.0.0",
      port: Number(process.env.PORT ?? 8080),
      fetch,
    }),
  );
  await server.ready();
  console.log(`${APP_NAME} listening at ${server.url}`);
}
