/** Rotates through a game's headings, one step per visit. */
export function visitHeadline(headlines: readonly string[]): string {
  try {
    const previous = Number(sessionStorage.getItem("slop:headline") ?? -1);
    const next = (previous + 1) % headlines.length;
    sessionStorage.setItem("slop:headline", String(next));
    return headlines[next]!;
  } catch {
    return headlines[0]!;
  }
}
