import { SIMULATION_HZ, type Position } from "./arena.js";

export const COMBAT_EVENTS = "combat-events";
export const ATTACK = {
  shoot: { damage: 18, cooldownTicks: SIMULATION_HZ * 0.50, speed: 450, range: 400 },
  melee: { damage: 32, cooldownTicks: SIMULATION_HZ * 0.80, range: 65, halfAngle: 50 * Math.PI / 180, knockback: 24 },
} as const;

export interface MeleeDefenseConfig {
  enabled: boolean;
  radius: number;
  halfAngle: number;
  windowTicks: number;
  maxReflections: number;
  interactionsPerSwing: number;
  blockAtLimit: boolean;
  damageMultiplier: number;
  speedMultiplier: number;
}

export const MELEE_DEFENSE = {
  enabled: true,
  radius: ATTACK.melee.range,
  halfAngle: ATTACK.melee.halfAngle,
  windowTicks: 8,
  maxReflections: 1,
  interactionsPerSwing: 1,
  blockAtLimit: true,
  damageMultiplier: 1,
  speedMultiplier: 1,
} as const satisfies MeleeDefenseConfig;

export type AttackKind = keyof typeof ATTACK;

export interface CombatCooldowns {
  shootCooldownTicks: number;
  meleeCooldownTicks: number;
}

export interface ProjectileState extends Position {
  ownerId: string;
  aimX: number;
  aimY: number;
  reflections: number;
}

export interface MeleeDefenseState {
  defenseAimX: number;
  defenseAimY: number;
  defenseTicks: number;
}

export type CombatEvent =
  | { type: "attack"; kind: AttackKind; attackerId: string; origin: Position; aim: Position }
  | { type: "hit"; kind: AttackKind; attackerId: string; targetId: string;
      position: Position; damage: number; knockback?: { from: Position; to: Position } }
  | { type: "reflect" | "block"; defenderId: string; projectileId: string;
      position: Position; previousOwnerId: string; aim: Position };

export interface CombatEventBatch {
  matchId: string;
  eventId: number;
  timeMs: number;
  events: CombatEvent[];
}
