import type { GameState, RulesVersion } from "./game/engine";

export type Profile = { id: string; username: string };
export type SocialSession = {
  enabled: boolean;
  csrfToken: string;
  user: Profile | null;
};
export type ReplayMove = { index: number; row: number; col: number };
export type RunProof = { runId: string; moves: ReplayMove[] };
export type SaveSnapshot = {
  version: 1;
  mode: "classic" | "daily" | "challenge";
  game: GameState;
  proof?: RunProof;
  checkpoint?: RunCheckpointRef;
};
export type RunCheckpointRef = {
  runId: string;
  revision: number;
  moves: number;
};
export type PlayCheckpoint = {
  runId: string;
  clientRunId: string;
  mode: "classic" | "daily";
  seed: number;
  revision: number;
  state: GameState;
  completed: boolean;
};
export type AccountRecords = {
  best: number;
  games: number;
  lines: number;
  combo: number;
};
export type CloudSave = {
  revision: number;
  snapshot: SaveSnapshot | null;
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
  lines: number;
  moves: number;
  submittedAt: number;
};
export type RankedRun = {
  id: string;
  seed: number;
  mode: "classic" | "daily";
  rulesVersion: RulesVersion;
  expiresAt: number;
};
export type PasskeyEntry = {
  id: string;
  label: string;
  createdAt: number;
};
