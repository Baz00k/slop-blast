import { Component, type ReactNode } from "react";
import { APP_NAME } from "./app-name";
import { StartupError } from "./startup-shell";
import { startupStyles } from "./startup";

/** StartClient can reject before a router (and its route boundaries) exists. */
export class StartupBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <html lang="en" data-theme={document.documentElement.dataset.theme}>
        <head>
          <meta charSet="utf-8" />
          <meta
            name="viewport"
            content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content"
          />
          <title>{`${APP_NAME} — Try again`}</title>
          <style dangerouslySetInnerHTML={{ __html: startupStyles }} />
        </head>
        <body>
          <div id="root">
            <StartupError />
          </div>
        </body>
      </html>
    );
  }
}
