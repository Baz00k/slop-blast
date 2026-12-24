/** Each piece color picks its theme token; skins.css reads --block-color too. */
export const blockColor = [
  "",
  "[--block-color:var(--color1)]",
  "[--block-color:var(--color2)]",
  "[--block-color:var(--color3)]",
  "[--block-color:var(--color4)]",
  "[--block-color:var(--color5)]",
  "[--block-color:var(--color6)]",
  "[--block-color:var(--color7)]",
];

/** The default material. `block` is also the class skins.css restyles inside
 * .game-card, .floating-piece and .skin-picker, so use flex or grid instead of
 * the `block` utility on anything else there. */
export const blockMaterial =
  "block relative bg-(--block-color) shadow-[inset_0_2px_0_#fff3,inset_0_-3px_0_#0001,0_2px_3px_#0002] after:absolute after:inset-x-1 after:top-1 after:h-px after:rounded-xs after:bg-white/10";
