import { resolve } from "node:path";
import { isIP } from "node:net";

export type SocialConfig = {
  origin: string;
  rpID: string;
  dbPath: string;
  secure: boolean;
  cookieName: string;
  preauthCookieName: string;
};

/** Runtime only: importing server code must not create a DB during SSR/build. */
export function readSocialConfig(
  env: NodeJS.ProcessEnv = process.env,
): SocialConfig | null {
  const raw = env.SLOP_PUBLIC_ORIGIN;
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("SLOP_PUBLIC_ORIGIN must be an exact HTTP(S) origin.");
  }
  if (
    raw !== url.origin ||
    url.username ||
    url.password ||
    !["http:", "https:"].includes(url.protocol)
  )
    throw new Error(
      "SLOP_PUBLIC_ORIGIN must be an exact origin without a path.",
    );
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !loopback)
    throw new Error(
      "Social accounts require HTTPS (HTTP loopback is development only).",
    );
  const rpID = env.SLOP_RP_ID || url.hostname;
  // Keep the RP boundary exact, not an arbitrary public suffix/shared parent.
  if (rpID !== url.hostname || rpID.length > 253)
    throw new Error("SLOP_RP_ID must equal the configured origin hostname.");
  if (isIP(rpID.replace(/^\[|\]$/g, "")))
    throw new Error(
      "WebAuthn RP IDs cannot be IP addresses; use localhost for development.",
    );
  if (!rpID || /[\s\/@:#?]/.test(rpID.replace(/^\[::1\]$/, "localhost")))
    throw new Error("Invalid SLOP_RP_ID.");
  if (env.SLOP_DB_PATH === "") throw new Error("SLOP_DB_PATH cannot be empty.");
  const secure = url.protocol === "https:";
  return {
    origin: url.origin,
    rpID,
    dbPath: resolve(env.SLOP_DB_PATH ?? "data/slop.sqlite"),
    secure,
    cookieName: secure ? "__Host-slop-session" : "slop-session-local",
    preauthCookieName: secure ? "__Host-slop-preauth" : "slop-preauth-local",
  };
}
