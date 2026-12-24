/** Standalone status describes this window, not whether another installed copy exists. */
export function isStandalone(): boolean {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    window.matchMedia("(display-mode: fullscreen)").matches ||
    window.matchMedia("(display-mode: minimal-ui)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export type InstallPlatform =
  | "ios-safari"
  | "ios-browser"
  | "android"
  | "desktop";

/** Safari gives every installed web app its own storage, so one at the old
 * address can't hand its saves to a page or an app at the new one. */
export function hasOwnStorage(
  userAgent = navigator.userAgent,
  touchPoints = navigator.maxTouchPoints,
): boolean {
  return (
    installPlatform(userAgent, touchPoints).startsWith("ios") ||
    (/Macintosh/.test(userAgent) && !/Chrome|Firefox/.test(userAgent))
  );
}

/** Picks which install steps to show first. Only the instructions depend on
 *  the user agent; install controls follow display mode and browser events. */
export function installPlatform(
  userAgent = navigator.userAgent,
  touchPoints = navigator.maxTouchPoints,
): InstallPlatform {
  // iPadOS requests desktop sites, so it reads as a Mac with a touch screen.
  const ios =
    /iPhone|iPad|iPod/.test(userAgent) ||
    (/Macintosh/.test(userAgent) && touchPoints > 1);
  if (ios)
    // Other iOS browsers add their own token; in-app views drop Version/ or Safari/.
    return /Version\/[\d.]+.*Safari\//.test(userAgent) &&
      !/CriOS|FxiOS|EdgiOS|OPT\/|GSA\//.test(userAgent)
      ? "ios-safari"
      : "ios-browser";
  return /Android/.test(userAgent) ? "android" : "desktop";
}
