export const ARENA_WIDTH = 960;
export const ARENA_HEIGHT = 640;
export const PLAYER_RADIUS = 12;
export const MOVE_SPEED = 180;
export const SIMULATION_HZ = 50;
export const STATE_SYNC_HZ = 20;
export const INPUT_HZ = 25;
export const DASH_SPEED = MOVE_SPEED * 2.5;
export const DASH_TICKS = 8;
export const DASH_COOLDOWN_TICKS = 150;
export const MOVE_INPUT = "input";
export const MOVE_INPUT_ERROR = "input-error";

export const SPAWN_POINTS = [
  { x: 160, y: 160 }, { x: 800, y: 160 },
  { x: 160, y: 480 }, { x: 800, y: 480 },
  { x: 480, y: 120 }, { x: 480, y: 520 },
  { x: 100, y: 320 }, { x: 860, y: 320 },
] as const;

// Logical rectangles are the single source for collision and rendering.
export const WALLS = [
  { x: 260, y: 230, width: 92, height: 160 },
  { x: 608, y: 250, width: 92, height: 160 },
  { x: 422, y: 224, width: 116, height: 48 },
  { x: 422, y: 404, width: 116, height: 48 },
] as const;

export interface Position {
  x: number;
  y: number;
}

type Axis = -1 | 0 | 1;

export interface MoveInput {
  matchId: string;
  seq: number;
  moveX: Axis;
  moveY: Axis;
  aimX: number;
  aimY: number;
  dash: boolean;
  shoot?: boolean;
  melee?: boolean;
}

function isAxis(value: unknown): value is Axis {
  return value === -1 || value === 0 || value === 1;
}

export function unitDirection(x: number, y: number): Position {
  // Scale first to avoid overflow for very large finite inputs.
  const scale = Math.max(Math.abs(x), Math.abs(y));
  if (!scale) return { x: 0, y: 0 };
  const length = Math.hypot(x / scale, y / scale);
  return { x: x / scale / length, y: y / scale / length };
}

export function isMoveInput(value: unknown): value is MoveInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const input = value as Partial<MoveInput>;
  const keys = Object.keys(input).length;
  const attacksValid = keys === 7
    ? !Object.hasOwn(input, "shoot") && !Object.hasOwn(input, "melee")
    : keys === 9 && typeof input.shoot === "boolean" && typeof input.melee === "boolean";
  return attacksValid
    && typeof input.matchId === "string"
    && typeof input.seq === "number" && Number.isSafeInteger(input.seq) && input.seq > 0
    && isAxis(input.moveX) && isAxis(input.moveY)
    && typeof input.aimX === "number" && Number.isFinite(input.aimX)
    && typeof input.aimY === "number" && Number.isFinite(input.aimY)
    && (input.aimX !== 0 || input.aimY !== 0)
    && typeof input.dash === "boolean";
}
