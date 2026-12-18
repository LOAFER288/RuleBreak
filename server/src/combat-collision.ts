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

function circleTime(from: Position, delta: Position, center: Position, radius: number) {
  const x = from.x - center.x;
  const y = from.y - center.y;
  const c = x * x + y * y - radius ** 2;
  if (c <= 0) return 0;
  const a = delta.x * delta.x + delta.y * delta.y;
  const b = x * delta.x + y * delta.y;
  const discriminant = b * b - a * c;
  if (b >= 0 || discriminant < 0) return Infinity;
  return c / (-b + Math.sqrt(discriminant));
}

function pointAt(from: Position, delta: Position, time: number) {
  return { x: from.x + delta.x * time, y: from.y + delta.y * time };
}

export function inSector(offset: Position, distance: number, aim: Position, radius: number, cosine: number) {
  return distance <= radius + 1e-9 && offset.x * aim.x + offset.y * aim.y >= distance * cosine - 1e-9;
}

export function defenseContact(from: Position, delta: Position, center: Position, aim: Position,
  radius: number, halfAngle: number, latest: number) {
  const enter = circleTime(from, delta, center, radius);
  if (enter > latest) return Infinity;
  const exit = Math.min(latest, 1 - circleTime(pointAt(from, delta, 1),
    { x: -delta.x, y: -delta.y }, center, radius));
  const cosine = Math.cos(halfAngle);
  const sine = Math.sin(halfAngle);
  const offset = { x: from.x - center.x, y: from.y - center.y };
  const checkpoints = [enter, Math.max(enter, exit)];
  function addRayCrossing(x: number, y: number) {
    const denominator = delta.x * y - delta.y * x;
    if (denominator === 0) return;
    const time = (offset.y * x - offset.x * y) / denominator;
    if (time > enter && time < exit) checkpoints.push(time);
  }
  addRayCrossing(aim.x * cosine - aim.y * sine, aim.x * sine + aim.y * cosine);
  addRayCrossing(aim.x * cosine + aim.y * sine, -aim.x * sine + aim.y * cosine);
  // Visibility can change where the path crosses a ray through a wall corner.
  // The physical trace separately caps the segment at its first wall/body hit.
  for (const wall of WALLS) {
    for (const x of [wall.x, wall.x + wall.width]) {
      for (const y of [wall.y, wall.y + wall.height]) {
        addRayCrossing(x - center.x, y - center.y);
      }
    }
  }
  checkpoints.sort((a, b) => a - b);
  function visible(time: number) {
    const p = pointAt(offset, delta, time);
    return inSector(p, Math.hypot(p.x, p.y), aim, radius, cosine) && wallBetween(center, p) > 1;
  }
  for (let i = 0; i < checkpoints.length; i++) {
    const time = checkpoints[i];
    if (visible(time)) return time;
    // A grazing corner may occlude the endpoint while the open interval is clear.
    const next = checkpoints[i + 1];
    if (next > time && visible((time + next) / 2)) return time;
  }
  return Infinity;
}

export function traceProjectile(from: Position, delta: Position, ownerId: string,
  players: ReadonlyMap<string, Position>) {
  let time = Math.min(wallBetween(from, delta), boundaryTime(from, delta));
  let targetId: string | undefined;
  for (const [id, center] of players) {
    if (id === ownerId) continue;
    const contact = circleTime(from, delta, center, PLAYER_RADIUS);
    if (contact < time) {
      time = contact;
      targetId = id;
    }
  }
  if (time > 1) return;
  return { time, targetId, position: pointAt(from, delta, time) };
}
