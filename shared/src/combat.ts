import { SIMULATION_HZ, type Position } from "./arena.js";

export const COMBAT_EVENTS = "combat-events";
export const ATTACK = {
  shoot: { damage: 18, cooldownTicks: SIMULATION_HZ * 0.50, speed: 450, range: 400 },
  melee: { damage: 32, cooldownTicks: SIMULATION_HZ * 0.80, range: 65, halfAngle: 50 * Math.PI / 180, knockback: 24 },
} as const;

export type AttackKind = keyof typeof ATTACK;

export interface CombatCooldowns {
  shootCooldownTicks: number;
  meleeCooldownTicks: number;
}

export interface ProjectileState extends Position {
  ownerId: string;
}

export type CombatEvent =
  | { type: "attack"; kind: AttackKind; attackerId: string; origin: Position; aim: Position }
  | { type: "hit"; kind: AttackKind; attackerId: string; targetId: string;
      position: Position; knockback?: { from: Position; to: Position } };

export interface CombatEventBatch {
  matchId: string;
  eventId: number;
  timeMs: number;
  events: CombatEvent[];
}
