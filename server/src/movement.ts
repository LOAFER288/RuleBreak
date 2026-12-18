import {
  ARENA_HEIGHT, ARENA_WIDTH, DASH_COOLDOWN_TICKS, DASH_SPEED, DASH_TICKS,
  MOVE_SPEED, PLAYER_RADIUS, SIMULATION_HZ, WALLS, unitDirection, type Position,
} from "@rulebreak/shared";

interface Hit {
  time: number;
  nx: number;
  ny: number;
}

// Continuous sweep of a circle against the rectangle's four faces and rounded
// corners (Minkowski sum). Project remaining motion onto the contact tangent.
function firstHit(p: Position, dx: number, dy: number): Hit | undefined {
  let hit: Hit | undefined;
  function consider(time: number, nx: number, ny: number) {
    if (time < -1e-9 || time > 1 || dx * nx + dy * ny >= -1e-9) return;
    const t = Math.max(0, time);
    if (!hit || t < hit.time) hit = { time: t, nx, ny };
  }

  if (dx < 0) consider((PLAYER_RADIUS - p.x) / dx, 1, 0);
  if (dx > 0) consider((ARENA_WIDTH - PLAYER_RADIUS - p.x) / dx, -1, 0);
  if (dy < 0) consider((PLAYER_RADIUS - p.y) / dy, 0, 1);
  if (dy > 0) consider((ARENA_HEIGHT - PLAYER_RADIUS - p.y) / dy, 0, -1);

  const a = dx * dx + dy * dy;
  for (const wall of WALLS) {
    const left = wall.x, right = left + wall.width;
    const top = wall.y, bottom = top + wall.height;
    if (dx !== 0) {
      for (const [x, nx] of [[left - PLAYER_RADIUS, -1], [right + PLAYER_RADIUS, 1]]) {
        const t = (x - p.x) / dx;
        const y = p.y + dy * t;
        if (y >= top && y <= bottom) consider(t, nx, 0);
      }
    }
    if (dy !== 0) {
      for (const [y, ny] of [[top - PLAYER_RADIUS, -1], [bottom + PLAYER_RADIUS, 1]]) {
        const t = (y - p.y) / dy;
        const x = p.x + dx * t;
        if (x >= left && x <= right) consider(t, 0, ny);
      }
    }
    for (const [cx, sx] of [[left, -1], [right, 1]]) {
      for (const [cy, sy] of [[top, -1], [bottom, 1]]) {
        const ox = p.x - cx, oy = p.y - cy;
        const b = ox * dx + oy * dy;
        const c = ox * ox + oy * oy - PLAYER_RADIUS ** 2;
        const discriminant = b * b - a * c;
        if (discriminant < 0) continue;
        const t = (-b - Math.sqrt(discriminant)) / a;
        const nx = (ox + t * dx) / PLAYER_RADIUS;
        const ny = (oy + t * dy) / PLAYER_RADIUS;
        if (nx * sx >= -1e-9 && ny * sy >= -1e-9) consider(t, nx, ny);
      }
    }
  }
  return hit;
}

export function movePlayer(position: Position, moveX: number, moveY: number, seconds: number, speed = MOVE_SPEED) {
  if (moveX === 0 && moveY === 0) return;
  const direction = unitDirection(moveX, moveY);
  const distance = speed * seconds;
  let dx = direction.x * distance, dy = direction.y * distance;
  // If multiple surfaces are reached in one tick, solve each contact in turn.
  // On the iteration cap discard the unresolved displacement, never tunnel.
  for (let i = 0; i < 8 && Math.hypot(dx, dy) > 1e-9; i++) {
    const hit = firstHit(position, dx, dy);
    if (!hit) {
      position.x += dx;
      position.y += dy;
      break;
    }
    position.x += dx * hit.time;
    position.y += dy * hit.time;
    dx *= 1 - hit.time;
    dy *= 1 - hit.time;
    const into = dx * hit.nx + dy * hit.ny;
    dx -= into * hit.nx;
    dy -= into * hit.ny;
  }
  position.x = Math.max(PLAYER_RADIUS, Math.min(ARENA_WIDTH - PLAYER_RADIUS, position.x));
  position.y = Math.max(PLAYER_RADIUS, Math.min(ARENA_HEIGHT - PLAYER_RADIUS, position.y));
}
interface DashPlayer extends Position {
  moveX: number;
  moveY: number;
  aimX: number;
  aimY: number;
  dashTicks: number;
  dashCooldownTicks: number;
}

export function startDash(player: DashPlayer, move: Position, aim: Position): Position | undefined {
  if (player.dashCooldownTicks > 0 || player.dashTicks > 0) return;
  player.dashTicks = DASH_TICKS;
  player.dashCooldownTicks = DASH_COOLDOWN_TICKS;
  const direction = move.x || move.y ? move : aim;
  return unitDirection(direction.x, direction.y);
}

export function stepPlayer(player: DashPlayer, dashDirection?: Position) {
  if (player.dashTicks > 0 && dashDirection) {
    movePlayer(player, dashDirection.x, dashDirection.y, 1 / SIMULATION_HZ, DASH_SPEED);
    player.dashTicks--;
  } else {
    movePlayer(player, player.moveX, player.moveY, 1 / SIMULATION_HZ);
  }
  if (player.dashCooldownTicks > 0) player.dashCooldownTicks--;
}
