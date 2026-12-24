import { APP_NAME } from "./app-name";

/** Dependency-free UI shared by the anonymous shell and route error boundary. */
export function GameShell() {
  return (
    <div data-game-shell="" aria-busy="true">
      <span className="game-shell-mark" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <span className="game-shell-status" role="status">
        Getting your board ready.
      </span>
    </div>
  );
}

export function StartupError() {
  return (
    <main className="startup-message" role="alert">
      <h1>Your board couldn't open.</h1>
      <p>Check your connection, then try again. Your saved games stay here.</p>
      {/* A boundary reset cannot retry a rejected React.lazy/module import.
          Reload also refreshes stale deployment chunks, preserving the URL. */}
      <button type="button" onClick={() => window.location.reload()}>
        Try again
      </button>
    </main>
  );
}

export function PageNotFound() {
  return (
    <main className="startup-message">
      <h1>Page not found</h1>
      <a href="/">Back to {APP_NAME}</a>
    </main>
  );
}
