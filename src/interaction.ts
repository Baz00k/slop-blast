export const DRAG_GAIN = 1.22;
export function dragPosition(start: number, current: number, touch: boolean) {
  return start + (current - start) * (touch ? DRAG_GAIN : 1);
}
const headlines = [
  "Make a little room.",
  "Find your next move.",
  "One more line?",
  "Let the blocks fall into place.",
  "A fresh grid awaits.",
];
export function visitHeadline(): string {
  try {
    const previous = Number(sessionStorage.getItem("slop:headline") ?? -1);
    const next = (previous + 1) % headlines.length;
    sessionStorage.setItem("slop:headline", String(next));
    return headlines[next];
  } catch {
    return headlines[0];
  }
}
