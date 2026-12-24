/** What every visit needs to know about a move. It is part of the first file a
 * page loads, so the transfer itself stays out: see move.ts. */
export const MARKER = "slop:moved";

/** Progress on each side after the last move, to notice later play. */
type Marker = { from: string; to: string; welcome?: Welcome };
/** What to tell someone whose games just arrived for the first time. */
export type Welcome = "guest" | "account";

/** Named by the server in its pages, but only at the new address. */
export const previousAddress = () =>
  document.querySelector<HTMLMetaElement>('meta[name="slop-moved-from"]')
    ?.content || null;

/** Where the old address sends this page: the same one, after the transfer. */
export const moveAddress = (origin: string) =>
  `${origin}/move?to=${encodeURIComponent(location.pathname + location.search)}`;

export function parse(value: string | undefined): Record<string, unknown> {
  try {
    return (JSON.parse(value ?? "null") as Record<string, unknown>) ?? {};
  } catch {
    return {};
  }
}
export const readMarker = () =>
  parse(localStorage.getItem(MARKER) ?? undefined) as Partial<Marker>;
export const writeMarker = (marker: Partial<Marker>) =>
  localStorage.setItem(MARKER, JSON.stringify(marker));

export function readWelcome(): Welcome | null {
  try {
    return readMarker().welcome ?? null;
  } catch {
    return null;
  }
}
export function forgetWelcome() {
  const { welcome: _, ...marker } = readMarker();
  writeMarker(marker);
}
