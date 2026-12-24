import type { ComponentType } from "react";
import type { RunInfo } from "./contract";

/** What a game's board receives. Saving, syncing, records, ranking, New game
 * and game over are the platform's job: a board draws `state` and reports
 * moves. GameFrame supplies the card, score, toolbar and game-over panel. */
export type GameProps<State, Move = never> = {
  state: State;
  run: RunInfo;
  /** False while a page or dialog covers the board, and once it is over. */
  active: boolean;
  /** Plays a move of a replay game. Returns the next state at once, or null if
   * the move is illegal and nothing happened. */
  dispatch: (move: Move) => State | null;
  /** Snapshot-only games compute their own next state. */
  update: (state: State) => void;
  /** Plays a sound and vibrates, as far as the player's settings allow.
   * `strong` marks a success; `level` raises its pitch from 1. */
  feedback: (strong: boolean, level?: number) => void;
  /** Shows a short message. */
  toast: (message: string) => void;
  /** Changes whenever another run takes over the board. */
  epoch: number;
};

/** `ui/index.tsx` exports this as `ui`. A game with preferences of its own also
 * exports a `Settings` component from `ui/settings.tsx`. */
export type GameUi<State = unknown, Move = never> = {
  Board: ComponentType<GameProps<State, Move>>;
  /** Contents of the How to play dialog. */
  Help: ComponentType<{ onPlay: () => void }>;
  /** Keeps the board mounted between runs, for boards that animate from one to
   * the next. It must then reset its own state when `epoch` changes. */
  persistent?: boolean;
};
