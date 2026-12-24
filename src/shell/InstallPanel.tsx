import {
  ArrowDownToLine,
  Ellipsis,
  EllipsisVertical,
  Share,
  SquarePlus,
} from "lucide-react";
import type { ReactNode } from "react";
import { APP_NAME } from "../app-name";
import type { InstallPlatform } from "../install";

// Each step names its control, so the glyphs stay decorative (Lucide hides them).
const glyph = "mx-0.5 inline size-4 -translate-y-px text-foreground";

const guides: Record<InstallPlatform, { device: string; steps: ReactNode[] }> =
  {
    "ios-safari": {
      device: "iPhone or iPad",
      steps: [
        <>
          Tap Share <Share className={glyph} /> in Safari's toolbar. On newer
          iOS it sits in the More <Ellipsis className={glyph} /> menu.
        </>,
        <>
          Choose “Add to Home Screen” <SquarePlus className={glyph} />. Scroll
          the list if you don't see it.
        </>,
        <>Leave “Open as Web App” on if shown, then tap Add.</>,
      ],
    },
    "ios-browser": {
      device: "iPhone or iPad",
      steps: [
        <>
          Open your browser's Share menu <Share className={glyph} />.
        </>,
        <>
          Choose “Add to Home Screen” <SquarePlus className={glyph} />.
        </>,
        <>Not there? Open this page in Safari and add it from there.</>,
      ],
    },
    android: {
      device: "Android",
      steps: [
        <>
          Tap the browser menu <EllipsisVertical className={glyph} />.
        </>,
        <>Choose “Install app” or “Add to Home screen”.</>,
      ],
    },
    desktop: {
      device: "Desktop",
      steps: [
        <>
          Click the install icon <ArrowDownToLine className={glyph} /> in the
          address bar, or find “Install” in the browser menu.
        </>,
        <>In Safari on a Mac, choose File › Add to Dock.</>,
      ],
    },
  };

const others: InstallPlatform[] = ["ios-safari", "android", "desktop"];

export default function InstallPanel({
  platform,
}: {
  platform: InstallPlatform;
}) {
  const { device } = guides[platform];
  return (
    <>
      <p className="mb-6 text-sm/relaxed text-muted-foreground">
        Put {APP_NAME} on your home screen. Full-screen play, even without a
        connection after the first load.
      </p>
      <ol className="my-3 list-decimal pl-6 text-sm/relaxed text-muted-foreground *:mb-4 *:pl-1.5">
        {guides[platform].steps.map((step, index) => (
          <li key={index}>{step}</li>
        ))}
      </ol>
      <details className="my-5 rounded-lg border border-border bg-secondary px-4 py-3 text-xs/relaxed text-muted-foreground">
        <summary className="cursor-pointer font-semibold text-foreground">
          Installing somewhere else?
        </summary>
        {others
          .filter((other) => guides[other].device !== device)
          .map((other) => (
            <p key={other} className="mt-3">
              <strong className="block text-foreground">
                {guides[other].device}
              </strong>
              {guides[other].steps.map((step, index) => (
                <span key={index}>{step} </span>
              ))}
            </p>
          ))}
      </details>
      <p className="my-5 text-xs/relaxed text-muted-foreground">
        Installation needs HTTPS (or localhost). Your saved game belongs to this
        browser/device. Opening an installed app in a different browser may use
        a different save.
      </p>
    </>
  );
}
