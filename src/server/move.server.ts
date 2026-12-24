import type { SocialConfig } from "./config.server";

/** The app's address, and the one it had before if it ever moved. */
export type Addresses = Pick<SocialConfig, "origin" | "previousOrigin">;
type Moved = { origin: string; previousOrigin: string };

export const hasMoved = (addresses?: Addresses | null): addresses is Moved =>
  !!addresses?.previousOrigin;

/** Whether a request came to the old address. Browsers set Host themselves, so
 * the proxy must pass it on unchanged. */
export const atPreviousAddress = (request: Request, addresses: Addresses) =>
  hasMoved(addresses) &&
  new URL(request.url).host === new URL(addresses.previousOrigin).host;

/** Hands this browser's saves to the new address, and to no other page. */
const savesPage = (
  origin: string,
) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Moving your games</title><link rel="manifest" href="/manifest.webmanifest"></head><body><script>
const saves = {};
for (let i = 0; i < localStorage.length; i++) {
  const key = localStorage.key(i);
  if (key.startsWith("slop:")) saves[key] = localStorage.getItem(key);
}
if (parent !== window) parent.postMessage({ type: "slop-saves", saves }, ${JSON.stringify(origin)});
</script></body></html>`;

/** What only the old address answers. Installed copies still load their own
 * files and API from it, so everything else keeps working there. */
export function previousAddressFile(
  path: string,
  { origin }: Moved,
): Response | undefined {
  switch (path) {
    // Passkeys belong to the old hostname; this lets the new one use them.
    case "/.well-known/webauthn":
      return Response.json({ origins: [origin] });
    // Lets browsers that support it move the installed app itself.
    case "/.well-known/web-app-origin-association":
      return Response.json({ [`${origin}/`]: { allow_migration: true } });
    case "/move.html":
      return new Response(savesPage(origin), {
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
  }
}

/** Sends a page opened at the old address on, by way of the saves transfer. */
export function redirectToNewAddress(request: Request, { origin }: Moved) {
  const { pathname, search } = new URL(request.url);
  const location = new URL("/move", origin);
  location.searchParams.set("to", pathname + search);
  // Temporary: a remembered redirect could not be taken back.
  return new Response(null, {
    status: 302,
    headers: { Location: location.href },
  });
}

/** Tells browsers that the two installed apps are the same one. */
export function movedManifest(
  manifest: string,
  previous: boolean,
  { origin, previousOrigin }: Moved,
): string {
  return JSON.stringify({
    ...(JSON.parse(manifest) as object),
    ...(previous
      ? { migrate_to: { id: `${origin}/`, install_url: `${origin}/` } }
      : {
          migrate_from: [
            {
              id: `${previousOrigin}/`,
              // The other pages there redirect, and this must not.
              install_url: `${previousOrigin}/move.html`,
            },
          ],
        }),
  });
}
