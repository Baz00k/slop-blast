import { resolve } from "node:path";
import { isIP } from "node:net";

export type SocialConfig = {
  origin: string;
  /** The address before a move. Installed copies still use it. */
  previousOrigin: string | null;
  rpID: string;
  dbPath: string;
  secure: boolean;
  cookieName: string;
  preauthCookieName: string;
};

function exactOrigin(name: string, raw: string): URL {
  const url = URL.parse(raw);
  if (!url) throw new Error(`${name} must be an exact HTTP(S) origin.`);
  if (
    raw !== url.origin ||
    url.username ||
    url.password ||
    !["http:", "https:"].includes(url.protocol)
  )
    throw new Error(`${name} must be an exact origin without a path.`);
  const loopback =
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.hostname.endsWith(".localhost");
  if (url.protocol !== "https:" && !loopback)
    throw new Error(
      "Social accounts require HTTPS (HTTP loopback is development only).",
    );
  return url;
}

/** Every address whose pages may use accounts. */
export const allowedOrigins = ({ origin, previousOrigin }: SocialConfig) =>
  previousOrigin ? [origin, previousOrigin] : [origin];

/** Runtime only: importing server code must not create a DB during SSR/build. */
export function readSocialConfig(
  env: NodeJS.ProcessEnv = process.env,
): SocialConfig | null {
  const raw = env.PUBLIC_ORIGIN;
  if (!raw) return null;
  const url = exactOrigin("PUBLIC_ORIGIN", raw);
  const previous = env.PREVIOUS_ORIGIN
    ? exactOrigin("PREVIOUS_ORIGIN", env.PREVIOUS_ORIGIN)
    : null;
  if (
    previous &&
    (previous.origin === url.origin || previous.protocol !== url.protocol)
  )
    throw new Error(
      "PREVIOUS_ORIGIN must differ from PUBLIC_ORIGIN and use the same scheme.",
    );
  // Passkeys only work with the hostname they were created for, so a moved app
  // keeps the old one unless told otherwise.
  const rpID = env.RP_ID || (previous ?? url).hostname;
  // Keep the RP boundary exact, not an arbitrary public suffix/shared parent.
  if (![url.hostname, previous?.hostname].includes(rpID) || rpID.length > 253)
    throw new Error("RP_ID must equal the hostname of a configured origin.");
  if (isIP(rpID.replace(/^\[|\]$/g, "")))
    throw new Error(
      "WebAuthn RP IDs cannot be IP addresses; use localhost for development.",
    );
  if (!rpID || /[\s/@:#?]/.test(rpID.replace(/^\[::1\]$/, "localhost")))
    throw new Error("Invalid RP_ID.");
  if (env.DB_PATH === "") throw new Error("DB_PATH cannot be empty.");
  const secure = url.protocol === "https:";
  return {
    origin: url.origin,
    previousOrigin: previous?.origin ?? null,
    rpID,
    dbPath: resolve(env.DB_PATH ?? "data/slop.sqlite"),
    secure,
    cookieName: secure ? "__Host-slop-session" : "slop-session-local",
    preauthCookieName: secure ? "__Host-slop-preauth" : "slop-preauth-local",
  };
}
