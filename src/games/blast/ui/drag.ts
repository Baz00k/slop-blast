export const DRAG_GAIN = 1.25;
const MOUSE_LIFT = 18;
const TOUCH_MIN_LIFT = 82;
const TOUCH_CLEARANCE = 40;
export function dragPosition(start: number, current: number, touch: boolean) {
  return start + (current - start) * (touch ? DRAG_GAIN : 1);
}
// Distance from the pointer up to the dragged piece's center. Touch keeps the
// piece's bottom edge clear of the fingertip however tall the piece is.
export function dragLift(
  touch: boolean,
  rows: number,
  pitch: number,
  gap: number,
) {
  if (!touch) return MOUSE_LIFT;
  const height = rows * pitch - gap;
  return Math.max(TOUCH_MIN_LIFT, height / 2 + TOUCH_CLEARANCE);
}
