import { SUPPLY_POINTS } from '../../game-engine/src/index';
import { getTurnOwnerSideForState } from '../../shared-types/src/shell-live-turn.js';
import type { Action, GameState } from '../../shared-types/src/engine';
import {DEFENSIVE_RESPONSE_MAX_ACTIONS, DEFENSIVE_SEARCH_SCOPE_VERSION} from '../../shared-types/src/computer-response';
import { proveTactical, TacticalInterrupted, type TacticalBounds } from './tactics';

export const RESPONSE_DEFENSE_POLICY = DEFENSIVE_SEARCH_SCOPE_VERSION;
export const RESPONSE_DEFENSE_MAX_ACTIONS = DEFENSIVE_RESPONSE_MAX_ACTIONS;
export type DefenseScope = { version: typeof RESPONSE_DEFENSE_POLICY; defender: 'P1' | 'P2'; turnBoundary: number };
export type DefenseStatus = 'verified-defense' | 'proved-loss' | 'unknown';

/** A Retreat controller may be answering the other player's already-open turn. */
export function responseDefenseScope(state: GameState): DefenseScope {
  return { version: RESPONSE_DEFENSE_POLICY, defender: state.sideToMove,
    turnBoundary: state.turnIndex + (getTurnOwnerSideForState(state) === state.sideToMove ? 2 : 1) };
}

/** Terminal-only minimax through completed turns, not a fixed number of replies.
 * The actual controller owns every branch, including Retreat and Follow.
 * Reaching the boundary proves survival only for this declared turn scope.
 * Bounds encode scoped survival, not a prediction of eventual victory.
 */
export function proveResponseDefense<Node>(node: Node, scope: DefenseScope, rules: {
  terminal: (node: Node) => number | undefined;
  controller: (node: Node) => 'P1' | 'P2';
  turnIndex: (node: Node) => number;
  endingUnknown: (node: Node) => boolean;
  children: (node: Node) => Iterable<Node>;
  onBounds?: (node: Node, bounds: TacticalBounds) => void;
}): TacticalBounds {
  return proveTactical(node, RESPONSE_DEFENSE_MAX_ACTIONS, {
    terminal: current => {
      if (rules.endingUnknown(current)) return undefined;
      const value = rules.terminal(current);
      const survives = scope.defender === 'P1' ? 1 : -1;
      if (value !== undefined) return value === 0 ? survives : value;
      return rules.turnIndex(current) >= scope.turnBoundary ? survives : undefined;
    },
    controller: rules.controller,
    onBounds: rules.onBounds,
    children: current => {
      if (rules.endingUnknown(current)) throw new TacticalInterrupted();
      return rules.children(current);
    },
  });
}

export function responseDefenseStatus(bounds: TacticalBounds, defender: 'P1' | 'P2'): DefenseStatus {
  const lower = defender === 'P1' ? bounds.lower : -bounds.upper;
  const upper = defender === 'P1' ? bounds.upper : -bounds.lower;
  return lower >= 0 ? 'verified-defense' : upper < 0 ? 'proved-loss' : 'unknown';
}

/** Search ordering only: a close approach is never itself a proof of danger. */
export function responseActionPriority(state: GameState, action: Action, defender: 'P1' | 'P2'): number {
  if (!('to' in action) || !action.to) return -100;
  const target = action.to;
  const supply = SUPPLY_POINTS[defender];
  const commander = state.pieces.find(piece => piece.owner === defender && piece.kind === 'commander');
  const distance = (point: {row: number; col: number}) => Math.abs(target.row - point.row) + Math.abs(target.col - point.col);
  if (state.sideToMove !== defender) {
    return (distance(supply) === 0 ? 1000 : 0) + (action.type === 'project' ? 20 : 0)
      - Math.min(distance(supply), commander ? distance(commander.position) : Infinity);
  }
  return action.type === 'rush' ? 1 : 0;
}
