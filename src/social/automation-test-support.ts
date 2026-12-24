import { applyMoves, blast, validateSnapshot } from "../games/testing/blast";
import {
  RULES_VERSION,
  RULES_VERSIONS,
  newGame,
  placePiece,
  solveTray,
  type GameState,
  type RulesVersion,
} from "../games/blast/engine";
import { validateReplayMoves } from "../games/blast/replay";
import type {
  AccountRecords,
  CloudSave,
  PlayCheckpoint,
  ReplayMove,
  SaveSnapshot,
  SocialSession,
} from "../games/testing/blast";
import type { AutomationTransport } from "./automation";
import { SocialError } from "./client";
import { type JournalMeta } from "./journal";

export type SaveRequest = {
  revision: number;
  mutationId: string;
  snapshot: SaveSnapshot;
};
type StartRequest = Pick<PlayCheckpoint, "clientRunId" | "mode" | "seed"> & {
  rulesVersion: RulesVersion;
};
type ProgressRequest = NonNullable<JournalMeta["pending"]>;
// Discriminate logged mutations by endpoint while allowing cross-tab assertions
// to check an optional runId across all request kinds.
type TestRequest =
  | {
      path:
        | "session"
        | "records"
        | `save?${string}`
        | `play/checkpoint?${string}`;
      method: "GET";
      body: undefined;
    }
  | {
      path: `save?${string}`;
      method: "PUT";
      body: SaveRequest & { runId?: never };
    }
  | {
      path: "play/start";
      method: "POST";
      body: StartRequest & { runId?: never };
    }
  | { path: "play/progress"; method: "POST"; body: ProgressRequest };
type MutationReceipt = { body: string; result: CloudSave | PlayCheckpoint };

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function isRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function isProgressRequest(body: unknown): body is ProgressRequest {
  return (
    isObject(body) &&
    typeof body.runId === "string" &&
    isRevision(body.revision) &&
    typeof body.mutationId === "string" &&
    validateReplayMoves(body.moves)
  );
}
export function progressRequest(body: unknown): ProgressRequest {
  if (!isProgressRequest(body))
    throw new Error("Invalid progress request fixture");
  return body;
}
function isSaveRequest(body: unknown): body is SaveRequest {
  return (
    isObject(body) &&
    isRevision(body.revision) &&
    typeof body.mutationId === "string" &&
    validateSnapshot(body.snapshot)
  );
}
function isStartRequest(body: unknown): body is StartRequest {
  return (
    isObject(body) &&
    typeof body.clientRunId === "string" &&
    typeof body.mode === "string" &&
    blast.isRanked(body.mode) &&
    typeof body.seed === "number" &&
    Number.isSafeInteger(body.seed) &&
    RULES_VERSIONS.includes(body.rulesVersion as RulesVersion)
  );
}
function testRequest(path: string, method: string, body: unknown): TestRequest {
  if (method === "GET" && (path === "session" || path === "records"))
    return { path, method, body: undefined };
  if (path.startsWith("save?")) {
    const savePath = path as `save?${string}`;
    if (method === "GET") return { path: savePath, method, body: undefined };
    if (method === "PUT" && isSaveRequest(body))
      return { path: savePath, method, body };
  }
  if (path === "play/start" && method === "POST" && isStartRequest(body))
    return { path, method, body };
  if (path === "play/progress" && method === "POST")
    return { path, method, body: progressRequest(body) };
  if (path.startsWith("play/checkpoint?") && method === "GET")
    return {
      path: path as `play/checkpoint?${string}`,
      method,
      body: undefined,
    };
  throw new Error(`Unexpected ${method} ${path}`);
}
export class MemoryStorage {
  values = new Map<string, string>();
  get length() {
    return this.values.size;
  }
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
  removeItem(key: string) {
    this.values.delete(key);
  }
  key(index: number) {
    return [...this.values.keys()][index] ?? null;
  }
}
export function witnessed(
  seed: number,
  count: number,
  rulesVersion: RulesVersion = RULES_VERSION,
) {
  let state = newGame(seed, rulesVersion);
  const steps: { before: GameState; after: GameState; move: ReplayMove }[] = [];
  while (steps.length < count) {
    const witness = solveTray(state.board, state.tray);
    if (!witness) throw new Error("Fixture has no complete tray witness");
    for (const move of witness) {
      const after = placePiece(state, move.index, move.row, move.col)!.state;
      steps.push({ before: state, after, move });
      state = after;
      if (steps.length === count) break;
    }
  }
  return steps;
}
export function terminal(seed = 42) {
  let state = newGame(seed);
  const steps: { before: GameState; after: GameState; move: ReplayMove }[] = [];
  while (!state.over) {
    let moved = false;
    for (let index = 0; index < 3 && !moved; index++)
      for (let row = 0; row < 8 && !moved; row++)
        for (let col = 0; col < 8 && !moved; col++) {
          const after = placePiece(state, index, row, col)?.state;
          if (after) {
            steps.push({ before: state, after, move: { index, row, col } });
            state = after;
            moved = true;
          }
        }
    if (!moved || steps.length > 1000)
      throw new Error("Fixture failed to finish");
  }
  return steps;
}
/** Production coordinator with a deterministic transport, not an auth bypass or
 * a special production path. The model checks ownership, exact replay and CAS. */
export class TestServer {
  owner = "a";
  calls: TestRequest[] = [];
  runs = new Map<string, PlayCheckpoint>();
  clouds = new Map<string, CloudSave>();
  receipts = new Map<string, MutationReceipt>();
  records: AccountRecords = { best: 0, games: 0, lines: 0, combo: 0 };
  failAfterProgress = false;
  failAfterSave = false;
  hold: ((path: string) => Promise<void>) | null = null;
  key(mode: string) {
    return `${this.owner}:${mode}`;
  }
  cloud(mode = "classic"): CloudSave {
    return (
      this.clouds.get(this.key(mode)) ?? {
        revision: 0,
        snapshot: null,
        updatedAt: null,
      }
    );
  }
  setCloud(snapshot: SaveSnapshot) {
    const cloud = this.cloud(snapshot.mode);
    this.clouds.set(this.key(snapshot.mode), {
      revision: cloud.revision + 1,
      snapshot,
      updatedAt: 100,
    });
  }
  call: AutomationTransport = async <T>(
    path: string,
    method = "GET",
    body?: unknown,
  ): Promise<T> => {
    const request = testRequest(path, method, body);
    this.calls.push(structuredClone(request));
    if (this.hold) await this.hold(path);
    // The production transport leaves T to its caller. Keep that assertion at
    // the response boundary; requests and stored results have concrete shapes.
    if (path === "session") {
      const session: SocialSession = {
        user: { id: this.owner, username: this.owner },
        enabled: true,
        csrfToken: "test",
      };
      return session as T;
    }
    if (path === "records") return structuredClone(this.records) as T;
    if (path.startsWith("save")) {
      const mode = new URLSearchParams(path.split("?")[1]).get("mode");
      if (!mode) throw new Error("Mode must be explicit in automatic requests");
      const cloud = this.cloud(mode);
      if (method === "GET") return structuredClone(cloud) as T;
      if (request.method !== "PUT") throw new Error("Expected save request");
      const { body } = request;
      const key = `${this.owner}:${body.mutationId}`;
      const receipt = this.receipts.get(key);
      if (receipt) {
        if (receipt.body !== JSON.stringify(body))
          throw new SocialError("UUID reused", 409, "MUTATION_REUSED");
        return structuredClone(receipt.result) as T;
      }
      if (body.revision !== cloud.revision)
        throw new SocialError("Changed", 409, "SAVE_CONFLICT");
      const ref = body.snapshot.checkpoint;
      if (ref) {
        const cp = this.runs.get(`${this.owner}:${ref.runId}`);
        if (
          !cp ||
          cp.revision !== ref.revision ||
          JSON.stringify(cp.state) !== JSON.stringify(body.snapshot.game)
        )
          throw new SocialError("Checkpoint changed", 409, "CHECKPOINT_STALE");
      }
      const result: CloudSave = {
        revision: cloud.revision + 1,
        snapshot: body.snapshot,
        updatedAt: 100,
      };
      this.clouds.set(this.key(mode), structuredClone(result));
      this.receipts.set(key, {
        body: JSON.stringify(body),
        result: structuredClone(result),
      });
      if (this.failAfterSave) {
        this.failAfterSave = false;
        throw new SocialError("Timeout");
      }
      return structuredClone(result) as T;
    }
    if (request.path === "play/start") {
      const { body } = request;
      let checkpoint = this.runs.get(`${this.owner}:${body.clientRunId}`);
      if (!checkpoint) {
        checkpoint = {
          runId: body.clientRunId,
          clientRunId: body.clientRunId,
          mode: body.mode,
          seed: body.seed,
          revision: 0,
          state: newGame(body.seed, body.rulesVersion),
          completed: false,
        };
        this.runs.set(`${this.owner}:${checkpoint.runId}`, checkpoint);
      }
      return structuredClone(checkpoint) as T;
    }
    if (path.startsWith("play/checkpoint?")) {
      const id = new URLSearchParams(path.split("?")[1]).get("runId");
      const checkpoint = this.runs.get(`${this.owner}:${id}`);
      if (!checkpoint) throw new SocialError("Missing", 410, "RUN_EXPIRED");
      return structuredClone(checkpoint) as T;
    }
    if (request.path === "play/progress") {
      const { body } = request;
      const key = `${this.owner}:${body.mutationId}`;
      const receipt = this.receipts.get(key);
      if (receipt) {
        if (receipt.body !== JSON.stringify(body))
          throw new SocialError("UUID reused", 409, "MUTATION_REUSED");
        return structuredClone(receipt.result) as T;
      }
      const checkpoint = this.runs.get(`${this.owner}:${body.runId}`);
      if (!checkpoint) throw new SocialError("Missing", 410, "RUN_EXPIRED");
      if (body.revision !== checkpoint.revision)
        throw new SocialError("Changed", 409, "PLAY_CONFLICT");
      if (body.moves.length > 128) throw new Error("Unbounded batch");
      const state = applyMoves(checkpoint.state, body.moves);
      const result: PlayCheckpoint = {
        ...checkpoint,
        revision: checkpoint.revision + 1,
        state,
        completed: state.over,
      };
      this.runs.set(`${this.owner}:${checkpoint.runId}`, result);
      this.receipts.set(key, {
        body: JSON.stringify(body),
        result: structuredClone(result),
      });
      if (state.over)
        this.records = {
          best: Math.max(this.records.best, state.score),
          games: this.records.games + 1,
          lines: this.records.lines + state.lines,
          combo: Math.max(this.records.combo, state.bestCombo),
        };
      if (this.failAfterProgress) {
        this.failAfterProgress = false;
        throw new SocialError("Timeout");
      }
      return structuredClone(result) as T;
    }
    throw new Error(`Unexpected ${method} ${path}`);
  };
}
