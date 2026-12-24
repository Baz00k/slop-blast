import type { GameId } from "./games/contract";
import type { BaseRun } from "./games/game";

export type Profile = { id: string; username: string };
export type SocialSession = {
  enabled: boolean;
  csrfToken: string;
  user: Profile | null;
  /** The app's new address, told only to pages still at the old one. */
  movedTo?: string;
};
export type RunProof = { runId: string; moves: unknown[] };
/** `game` is the run itself. Blast stays on version 1, the only one its older
 * clients read; other games use version 2 and name themselves in `gameId`. */
export type SaveSnapshot<R extends BaseRun = BaseRun> = {
  version: 1 | 2;
  gameId?: GameId;
  mode: string;
  game: R;
  proof?: RunProof;
  checkpoint?: RunCheckpointRef;
};
export type RunCheckpointRef = {
  runId: string;
  revision: number;
  moves: number;
};
/** Blast checkpoints omit `gameId`, as its clients always received them. */
export type PlayCheckpoint<R extends BaseRun = BaseRun> = {
  runId: string;
  clientRunId: string;
  gameId?: GameId;
  mode: string;
  seed: number;
  revision: number;
  state: R;
  completed: boolean;
};
/** `best`, `games` and one total per stat the game records. */
export type AccountRecords = Record<string, number>;
export type CloudSave<R extends BaseRun = BaseRun> = {
  revision: number;
  snapshot: SaveSnapshot<R> | null;
  updatedAt: number | null;
};
export type FriendEntry = {
  id: string;
  user: Profile;
  status: "accepted" | "incoming" | "outgoing" | "blocked";
};
export type LeaderboardEntry = {
  rank: number;
  user: Profile;
  score: number;
  moves: number;
  submittedAt: number;
  /** Stats the game shows on its boards, such as Blast's `lines`. */
  [stat: string]: unknown;
};
export type RankedRun = {
  id: string;
  seed: number;
  mode: string;
  rulesVersion: number;
  expiresAt: number;
};
export type PasskeyEntry = {
  id: string;
  label: string;
  createdAt: number;
};
