// This module must remain dependency-free: the server renders this anonymous
// shell without evaluating App, browser storage helpers, audio, or game state.
// Keep validation aligned with loadSettings, including its classic fallback.
// Only fixed palette values reach the DOM; stored strings are never interpolated
// into HTML, CSS, selectors, or executable code.
export const startupThemeScript = `(()=>{let t="classic";try{const s=JSON.parse(localStorage.getItem("slop:alpha3:settings")||"null");if(s&&["classic","bloom","mono"].includes(s.theme)&&typeof s.sound==="boolean"&&typeof s.haptics==="boolean")t=s.theme}catch{}document.documentElement.dataset.theme=t;let m=document.querySelector('meta[name="theme-color"]');if(!m){m=document.createElement("meta");m.setAttribute("name","theme-color");document.head.appendChild(m)}m.setAttribute("content",{classic:"#0e1730",bloom:"#f6eee7",mono:"#0a151e"}[t])})();`;

// Inline critical CSS also covers the time before the external stylesheet loads.
// Use live --page/--text tokens when available, not inline background styles that
// would pin the initial palette after the player changes themes in Settings.
export const startupStyles = `
html{--startup-page:#0e1730;--startup-text:#edf2ff;background:var(--page,var(--startup-page));color:var(--text,var(--startup-text));color-scheme:dark}
html[data-theme="bloom"]{--startup-page:#f6eee7;--startup-text:#493c3b;color-scheme:light}
html[data-theme="mono"]{--startup-page:#0a151e;--startup-text:#e9f3f5}
body{margin:0;background:inherit}
[data-game-shell]{display:flex;justify-content:center;padding:clamp(36px,12vh,120px) 24px 24px}
.game-shell-mark{display:grid;grid-template-columns:repeat(2,12px);gap:4px;opacity:.35}
.game-shell-mark i{width:12px;height:12px;border-radius:3px;background:currentColor}
.game-shell-mark i:first-child{grid-column:2}
.game-shell-status{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0}
.startup-message{box-sizing:border-box;max-width:32rem;margin:0 auto;padding:clamp(36px,12vh,120px) 24px 24px;font-family:system-ui,sans-serif;line-height:1.5}
.startup-message h1{font-size:1.5rem;line-height:1.25}
.startup-message a{color:inherit}
.startup-message button{font:inherit;color:inherit;background:transparent;border:1px solid currentColor;border-radius:8px;padding:10px 18px;cursor:pointer}
.startup-message button:focus-visible,.startup-message a:focus-visible{outline:2px solid currentColor;outline-offset:4px}
`;
