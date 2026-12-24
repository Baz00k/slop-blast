import type { Page } from "@playwright/test";
import {
  BOARD_SIZE,
  canPlace,
  placePiece,
  type GameState,
} from "../../src/games/blast/engine";
import type { ReplayMove } from "../../src/games/testing/blast";
import { test } from "./test";

export const classicKey = "slop:alpha3:game:classic";

function legalMoves(state: GameState): ReplayMove[] {
  const moves: ReplayMove[] = [];
  state.tray.forEach((piece, index) => {
    if (!piece) return;
    for (let row = 0; row < BOARD_SIZE; row++)
      for (let col = 0; col < BOARD_SIZE; col++)
        if (canPlace(state.board, piece, row, col))
          moves.push({ index, row, col });
  });
  return moves;
}

export function nextMove(state: GameState, avoid?: ReplayMove): ReplayMove {
  const move = legalMoves(state).find(
    ({ index, row, col }) =>
      !(avoid?.index === index && avoid.row === row && avoid.col === col),
  );
  if (!move) throw new Error("A nonterminal game must have a legal move");
  return move;
}

/**
 * Deliberately bad play that reaches game over in about ten moves. Always taking
 * the first legal move needs up to sixty, varying with the seed.
 */
export function quickGame(initial: GameState, minimum = 5): ReplayMove[] {
  let cursor = initial.seed;
  const random = (limit: number) => {
    cursor = (Math.imul(cursor, 1664525) + 1013904223) >>> 0;
    return Math.floor((cursor / 2 ** 32) * limit);
  };
  let best: ReplayMove[] | undefined;
  for (let playout = 0; playout < 16; playout++) {
    let state = initial;
    const moves: ReplayMove[] = [];
    while (!state.over && moves.length < (best?.length ?? 200)) {
      const legal = legalMoves(state);
      let choice: { move: ReplayMove; next: GameState; room: number } | null =
        null;
      for (let sample = 0; sample < 6; sample++) {
        const move = legal[random(legal.length)]!;
        const next = placePiece(state, move.index, move.row, move.col)!.state;
        const room = legalMoves(next).length;
        if (!choice || room < choice.room) choice = { move, next, room };
      }
      moves.push(choice!.move);
      state = choice!.next;
    }
    if (
      state.over &&
      moves.length >= minimum &&
      moves.length < (best?.length ?? Infinity)
    )
      best = moves;
  }
  if (!best) throw new Error("No playout reached game over");
  return best;
}

export function navigation(page: Page) {
  return page.getByRole("navigation", {
    name: test.info().project.name.startsWith("phone")
      ? "Mobile navigation"
      : "Main navigation",
  });
}
