export const ARENA_WIDTH = 960;
export const ARENA_HEIGHT = 640;
export const PLAYER_RADIUS = 12;
export const MOVE_SPEED = 180;
export const SIMULATION_HZ = 50;
export const STATE_SYNC_HZ = 20;
export const INPUT_HZ = 25;
export const MOVE_INPUT = "input";
export const MOVE_INPUT_ERROR = "input-error";

export const SPAWN_POINTS = [
  { x: 160, y: 160 }, { x: 800, y: 160 },
  { x: 160, y: 480 }, { x: 800, y: 480 },
  { x: 480, y: 120 }, { x: 480, y: 520 },
  { x: 100, y: 320 }, { x: 860, y: 320 },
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
}

function isAxis(value: unknown): value is Axis {
  return value === -1 || value === 0 || value === 1;
}

export function isMoveInput(value: unknown): value is MoveInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const input = value as Partial<MoveInput>;
  return Object.keys(input).length === 4
    && typeof input.matchId === "string"
    && typeof input.seq === "number" && Number.isSafeInteger(input.seq) && input.seq > 0
    && isAxis(input.moveX) && isAxis(input.moveY);
}
