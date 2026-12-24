import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { DEFAULT_GAME, type Game } from "../games/game";
import type { ServerGames } from "../games/server";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
    public headers?: Record<string, string>,
  ) {
    super(message);
  }
}
export function fail(status: number, message: string, code?: string): never {
  throw new ApiError(status, message, code);
}
export function json(
  value: unknown,
  status = 200,
  headers?: HeadersInit,
): Response {
  const result = new Headers(headers);
  result.set("Cache-Control", "no-store");
  result.set("Pragma", "no-cache");
  result.set("X-Content-Type-Options", "nosniff");
  result.set("Vary", "Cookie, Origin");
  return Response.json(value, { status, headers: result });
}
export function object(
  value: unknown,
  required: string[] = [],
  optional: string[] = [],
): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail(400, "Invalid JSON object.", "INVALID_BODY");
  const record = value as Record<string, unknown>;
  const allowed = new Set([...required, ...optional]);
  if (
    required.some((key) => !Object.hasOwn(record, key)) ||
    Object.keys(record).some((key) => !allowed.has(key))
  )
    fail(400, "Unexpected or missing fields.", "INVALID_BODY");
}
/** Requests from before other games existed name none and mean Blast. */
export function requestedGame(games: ServerGames, id: unknown): Game {
  const game = games.get((id ?? DEFAULT_GAME) as string);
  return game ?? fail(400, "Unknown game.", "UNKNOWN_GAME");
}
export function uuid(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  )
    return fail(400, "Invalid identifier.", "INVALID_BODY");
  return value.toLowerCase();
}
export function username(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_]{3,24}$/.test(value))
    return fail(
      400,
      "Username must be 3–24 ASCII letters, numbers or underscores.",
      "INVALID_USERNAME",
    );
  if (
    new Set([
      "admin",
      "administrator",
      "root",
      "moderator",
      "support",
      "system",
      "slop_blast",
      "slopblast",
    ]).has(value.toLowerCase())
  )
    return fail(400, "This username is reserved.", "INVALID_USERNAME");
  return value;
}
export function secret(): string {
  return randomBytes(32).toString("base64url");
}
export function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
export function equalSecret(actual: string | null, expected: string): boolean {
  if (!actual || actual.length !== expected.length) return false;
  const left = Buffer.from(actual);
  const right = Buffer.from(expected);
  return left.byteLength === right.byteLength && timingSafeEqual(left, right);
}
/** Stable hashing after schema validation; never recurse into arbitrary JSON. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`,
      )
      .join(",")}}`;
  return JSON.stringify(value);
}

/** Stream cap + deadline: Content-Length alone is not a security boundary. */
export async function readBody(
  request: Request,
  maxBytes: number,
): Promise<unknown> {
  if (
    !/^application\/json\s*(?:;\s*charset\s*=\s*(?:utf-8|"utf-8")\s*)?$/i.test(
      request.headers.get("content-type") ?? "",
    )
  )
    fail(415, "Content-Type must be application/json.", "JSON_REQUIRED");
  const encoding = request.headers.get("content-encoding");
  if (encoding && encoding !== "identity")
    fail(415, "Compressed bodies are not supported.");
  const length = request.headers.get("content-length");
  if (length && (!/^\d+$/.test(length) || Number(length) > maxBytes))
    fail(413, "Request body is too large.", "BODY_TOO_LARGE");
  if (!request.body) fail(400, "JSON body required.", "INVALID_BODY");
  const reader = request.body!.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      void reader.cancel().catch(() => {});
      reject(new ApiError(408, "Request body timed out.", "BODY_TIMEOUT"));
    }, 5_000);
    timer.unref?.();
  });
  try {
    for (;;) {
      const part = await Promise.race([reader.read(), deadline]);
      if (part.done) break;
      size += part.value.byteLength;
      if (size > maxBytes)
        fail(413, "Request body is too large.", "BODY_TOO_LARGE");
      chunks.push(part.value);
    }
    try {
      return JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
      );
    } catch {
      return fail(400, "Invalid JSON body.", "INVALID_BODY");
    }
  } finally {
    clearTimeout(timer);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
