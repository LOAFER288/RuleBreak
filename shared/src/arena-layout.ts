export const ARENA_WIDTH = 960;
export const ARENA_HEIGHT = 640;

export const SPAWN_POINTS = [
  { x: 160, y: 160 }, { x: 800, y: 160 },
  { x: 160, y: 480 }, { x: 800, y: 480 },
  { x: 480, y: 120 }, { x: 480, y: 552 },
  { x: 84, y: 320 }, { x: 876, y: 320 },
] as const;

// Geometry reservations for a later phase. Both are in the same central court.
export const CONTEST_SITES = [{ x: 448, y: 368 }, { x: 512, y: 368 }] as const;

// One set of rectangles serves collision, visibility, and rendering.
export const WALLS = [
  { x: 260, y: 230, width: 92, height: 160 },
  { x: 608, y: 250, width: 92, height: 160 },
  { x: 422, y: 224, width: 116, height: 48 },
  { x: 422, y: 464, width: 116, height: 40 },
  { x: 116, y: 244, width: 56, height: 152 },
  { x: 788, y: 244, width: 56, height: 152 },
  { x: 208, y: 64, width: 80, height: 28 },
  { x: 672, y: 64, width: 80, height: 28 },
  { x: 208, y: 548, width: 80, height: 28 },
  { x: 672, y: 548, width: 80, height: 28 },
] as const;
