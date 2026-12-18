import { ARENA_HEIGHT, ARENA_WIDTH, PLAYER_RADIUS, WALLS, type Position } from "@rulebreak/shared";

// Slab intersection in segment time. The endpoints count as contact.
function wallTime(from: Position, delta: Position, wall: typeof WALLS[number]) {
  let enter = 0;
  let exit = 1;
  for (const [p, d, low, high] of [
    [from.x, delta.x, wall.x, wall.x + wall.width],
    [from.y, delta.y, wall.y, wall.y + wall.height],
  ]) {
    if (d === 0) {
      if (p < low || p > high) return Infinity;
      continue;
    }
    const a = (low - p) / d;
    const b = (high - p) / d;
    enter = Math.max(enter, Math.min(a, b));
    exit = Math.min(exit, Math.max(a, b));
    if (enter > exit) return Infinity;
  }
  return enter;
}

export function wallBetween(from: Position, delta: Position) {
  return Math.min(...WALLS.map(wall => wallTime(from, delta, wall)));
}

function boundaryTime(from: Position, delta: Position) {
  const x = delta.x > 0 ? (ARENA_WIDTH - from.x) / delta.x
    : delta.x < 0 ? -from.x / delta.x : Infinity;
  const y = delta.y > 0 ? (ARENA_HEIGHT - from.y) / delta.y
    : delta.y < 0 ? -from.y / delta.y : Infinity;
  return Math.min(x, y);
}

function playerTime(from: Position, delta: Position, center: Position) {
  const x = from.x - center.x;
  const y = from.y - center.y;
  const c = x * x + y * y - PLAYER_RADIUS ** 2;
  if (c <= 0) return 0;
  const a = delta.x * delta.x + delta.y * delta.y;
  const b = x * delta.x + y * delta.y;
  const discriminant = b * b - a * c;
  if (b >= 0 || discriminant < 0) return Infinity;
  return c / (-b + Math.sqrt(discriminant));
}

export function traceProjectile(from: Position, delta: Position, ownerId: string,
  players: ReadonlyMap<string, Position>) {
  let time = Math.min(wallBetween(from, delta), boundaryTime(from, delta));
  let targetId: string | undefined;
  for (const [id, center] of players) {
    if (id === ownerId) continue;
    const contact = playerTime(from, delta, center);
    if (contact < time) {
      time = contact;
      targetId = id;
    }
  }
  if (time > 1) return;
  return { time, targetId, position: { x: from.x + delta.x * time, y: from.y + delta.y * time } };
}
