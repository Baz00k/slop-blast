import {
  createRootRoute,
  HeadContent,
  Outlet,
  Scripts,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { startupStyles, startupThemeScript } from "../startup";
import "../styles.css";
import "../skins.css";
import "../extra-skins.css";

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      {
        name: "viewport",
        content:
          "width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content",
      },
      { title: "Slop Blast — Make a little room." },
      {
        name: "description",
        content:
          "A little space to clear your mind. Drag blocks, clear lines, chase your best. Free, fair, offline, and always ad-free.",
      },
      { name: "apple-mobile-web-app-capable", content: "yes" },
      {
        name: "apple-mobile-web-app-status-bar-style",
        content: "black-translucent",
      },
    ],
    links: [
      { rel: "icon", href: "/icon.svg", type: "image/svg+xml" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
      { rel: "manifest", href: "/manifest.webmanifest" },
    ],
  }),
  component: Outlet,
  shellComponent: RootDocument,
});

// Phones lock the document to the viewport so only the game and pages scroll.
const compactFill =
  "compact:h-(--app-height) compact:min-h-0 compact:w-full compact:overflow-hidden compact:overscroll-none";

function RootDocument({ children }: { children: ReactNode }) {
  return (
    // The prepaint script changes only this element's data-theme before hydration.
    // Do not suppress hydration diagnostics for the body or route subtree.
    <html
      lang="en"
      data-theme="classic"
      className={compactFill}
      suppressHydrationWarning
    >
      <head>
        <style dangerouslySetInnerHTML={{ __html: startupStyles }} />
        <HeadContent />
        <script
          id="slop-theme"
          dangerouslySetInnerHTML={{ __html: startupThemeScript }}
        />
      </head>
      <body
        className={`${compactFill} compact:fixed compact:inset-x-0 compact:top-0`}
      >
        <div id="root" className={compactFill}>
          {children}
        </div>
        <Scripts />
      </body>
    </html>
  );
}
