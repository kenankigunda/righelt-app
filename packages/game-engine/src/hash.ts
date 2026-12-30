import { resolveToStability } from "./resolve";
import { serializeState } from "./serialize";
import type { GameState } from "./types";

export function deterministicStateHash(value: GameState): string {
  const serialized = serializeState(value);

  const seeds = [
    0x811c9dc5, 0x9e3779b1, 0x85ebca6b, 0xc2b2ae35, 0x27d4eb2f, 0x165667b1, 0xd3a2646c,
    0xfd7046c5,
  ];

  let hash = "";
  for (const seed of seeds) {
    let h = seed >>> 0;
    for (let i = 0; i < serialized.length; i += 1) {
      h ^= serialized.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    hash += h.toString(16).padStart(8, "0");
  }

  return hash;
}

/** Shared semantic board identity for execution and safe command replay. */
export function equivalentGameStates(left: GameState, right: GameState): boolean {
  return deterministicStateHash(resolveToStability(structuredClone(left), { artifactMode: "full" })) === deterministicStateHash(resolveToStability(structuredClone(right), { artifactMode: "full" }));
}

/** AI prediction identity across minimal/full rendering artifacts. All rule
 * inputs, piece flags, continuation and terminal provenance stay in the hash.
 * Never use this in place of durable command or receipt fingerprints. */
export function physicalStateHash(state: GameState): string {
  const {artifacts: _derived, ...physical} = state;
  return deterministicStateHash(physical);
}
