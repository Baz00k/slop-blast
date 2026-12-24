/** Brings this browser's saves from the address the app had before. Loaded only
 * when there is one. */
import {
  MARKER,
  parse,
  previousAddress,
  readMarker,
  writeMarker,
  type Welcome,
} from "./moved";

const PREFIX = "slop:";
/** Every game's boards and device records. */
const PROGRESS = /^slop:alpha3:(?:[a-z0-9-]+:)?(?:game:.+|stats)$/;

/** Left behind by an account that has played on this device. */
const ACCOUNT = /^slop:social:v1:(?:[a-z0-9-]+:)?automation:binding:/;

type Saves = Record<string, string>;
export type Choice = {
  /** Best scores, for telling the two sets apart. */
  best: { old: number; here: number };
  takeOld: () => Promise<void>;
  keepHere: () => Promise<void>;
};

function storedSaves(): Saves {
  const saves: Saves = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)!;
    if (key.startsWith(PREFIX) && key !== MARKER)
      saves[key] = localStorage.getItem(key)!;
  }
  return saves;
}
/** Boards with a move on them and records above zero. Opening the app deals a
 * board, which alone is nothing to keep. */
const played = (saves: Saves) =>
  Object.keys(saves)
    .filter((key) => {
      if (!PROGRESS.test(key)) return false;
      const value = parse(saves[key]);
      return key.endsWith("stats")
        ? Object.values(value).some((total) => Number(total) > 0)
        : Number(value.moves) > 0;
    })
    .sort();
async function fingerprint(saves: Saves): Promise<string> {
  const text = JSON.stringify(played(saves).map((key) => [key, saves[key]]));
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
const best = (saves: Saves) =>
  Number(parse(saves["slop:alpha3:stats"]).best) || 0;

/** Asks a page at the old address, which reads its own storage. Null if it
 * doesn't answer in time. */
function requestSaves(address: string, timeout: number): Promise<Saves | null> {
  return new Promise((resolve) => {
    const frame = document.createElement("iframe");
    frame.hidden = true;
    frame.src = `${address}/move.html`;
    const finish = (saves: Saves | null) => {
      clearTimeout(timer);
      window.removeEventListener("message", receive);
      frame.remove();
      resolve(saves);
    };
    const receive = (event: MessageEvent) => {
      if (event.origin !== address || event.source !== frame.contentWindow)
        return;
      const data = event.data as { type?: unknown; saves?: Saves } | null;
      if (data?.type !== "slop-saves" || !data.saves) return;
      finish(
        Object.fromEntries(
          Object.entries(data.saves).filter(
            ([key, value]) =>
              key.startsWith(PREFIX) &&
              key !== MARKER &&
              typeof value === "string",
          ),
        ),
      );
    };
    const timer = setTimeout(() => finish(null), timeout);
    window.addEventListener("message", receive);
    document.body.append(frame);
  });
}

/** Everything moves together, including unsent scores and the links between a
 * board and its history. The result is this device, signed out. */
function replaceSaves(next: Saves) {
  const previous = storedSaves();
  const write = (saves: Saves) => {
    for (const key of Object.keys(storedSaves())) localStorage.removeItem(key);
    for (const [key, value] of Object.entries(saves))
      localStorage.setItem(key, value);
  };
  try {
    write(next);
  } catch (error) {
    write(previous);
    throw error;
  }
}

/** Copies the old saves unless this device has newer ones of its own, which
 * only the player can choose between. */
export async function moveSaves(
  address: string,
  timeout = 10_000,
): Promise<"done" | "unreachable" | Choice> {
  const old = await requestSaves(address, timeout);
  if (!old) return "unreachable";
  const from = await fingerprint(old);
  const marker = readMarker();
  const mark = (to: string, welcome?: Welcome) =>
    writeMarker({ from, to, ...(welcome && { welcome }) });
  const takeOld = async () => {
    replaceSaves(old);
    // Sessions don't move, so an account has to sign in once more.
    mark(
      from,
      marker.from || !played(old).length
        ? undefined
        : Object.keys(old).some((key) => ACCOUNT.test(key))
          ? "account"
          : "guest",
    );
  };
  const here = storedSaves();
  if (!Object.keys(here).length) {
    await takeOld();
    return "done";
  }
  if (!played(old).length || marker.from === from) return "done";
  const to = await fingerprint(here);
  if (!played(here).length || marker.to === to) {
    await takeOld();
    return "done";
  }
  return {
    best: { old: best(old), here: best(here) },
    takeOld,
    // From now on the two sets differ, so later play there asks again instead
    // of replacing what was kept.
    keepHere: async () => mark(""),
  };
}

/** On a device that has never opened this address, the saves arrive before the
 * app starts. Anything else waits for a visit to the old address. */
export async function moveToNewDevice(): Promise<void> {
  try {
    const address = previousAddress();
    if (address && !Object.keys(storedSaves()).length)
      await moveSaves(address, 4000);
  } catch {
    // Without storage there is nothing to move.
  }
}
