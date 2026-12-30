import type { RetreatRuleOptions } from '../../shared-types/src/retreat-rules';
import { applyAction, normalizeState, resolveToStability } from "../../game-engine/src/index";
import type { Action, GameState } from "../../shared-types/src/engine";
import { clearTransientTurnFlags } from "../../shared-types/src/shell-live-turn.js";
import { evaluateActionEnding, endingContextForTransition } from '../../game-engine/src/action-ending';

/** The engine owns controller changes, continuation closure and terminal truth. */
export function transition(state: GameState, action: Action, options?: RetreatRuleOptions): GameState {
  const next = resolveToStability(applyAction(normalizeState(state), action, options).state, { artifactMode: "minimal" });
  // Match the shared shell's canonical turn boundary, including explicit false
  // flags. IDs and counters must replay identically to committed server state.
  if (!next.continuation) {
    next.pieces = clearTransientTurnFlags(next.pieces);
    return resolveToStability(next, { artifactMode: "minimal" });
  }
  return next;
}

/** Current native ending semantics, separate from retained search-policy replay.
 * The simulated action establishes turn ownership, never accepted Push history.
 * Unknown ending evidence leaves the position ongoing rather than inventing a win.
 */
export function transitionWithEnding(state: GameState, action: Action, options?: RetreatRuleOptions): GameState {
  return evaluateTransitionWithEnding(state, action, options).state;
}

export function evaluateTransitionWithEnding(state: GameState, action: Action, options?: RetreatRuleOptions) {
  const next = transition(state, action, options);
  return evaluateActionEnding(next, endingContextForTransition(state, next));
}

export function terminalValue(state: GameState): number | undefined {
  switch (state.outcome.status) {
    case "p1_win": return 1;
    case "p2_win": return -1;
    case "draw": return 0;
    case "ongoing": return undefined;
  }
}
