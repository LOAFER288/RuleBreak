import { expect, test } from "vitest";
import { ARENA_HEIGHT, ARENA_WIDTH, MOVE_SPEED, PLAYER_RADIUS, SIMULATION_HZ } from "@rulebreak/shared";
import { movePlayer } from "../src/movement";

test("MOVE-002 cardinal and diagonal inputs cover the same distance in one second", () => {
  const straight = { x: 400, y: 65 };
  const diagonal = { ...straight };

  for (let tick = 0; tick < SIMULATION_HZ; tick++) {
    movePlayer(straight, 1, 0, 1 / SIMULATION_HZ);
    movePlayer(diagonal, 1, 1, 1 / SIMULATION_HZ);
  }

  expect(straight.x - 400).toBeCloseTo(MOVE_SPEED);
  expect(straight.y).toBe(65);
  expect(Math.hypot(diagonal.x - 400, diagonal.y - 65)).toBeCloseTo(MOVE_SPEED);
  expect(diagonal.x - 400).toBeCloseTo(diagonal.y - 65);
});

test("MOVE-004 clamps the entire player circle inside all four boundaries", () => {
  const topLeft = { x: PLAYER_RADIUS + 1, y: PLAYER_RADIUS + 1 };
  const bottomRight = { x: ARENA_WIDTH - PLAYER_RADIUS - 1, y: ARENA_HEIGHT - PLAYER_RADIUS - 1 };

  movePlayer(topLeft, -1, -1, 1 / SIMULATION_HZ);
  movePlayer(bottomRight, 1, 1, 1 / SIMULATION_HZ);

  expect(topLeft).toEqual({ x: PLAYER_RADIUS, y: PLAYER_RADIUS });
  expect(bottomRight).toEqual({ x: ARENA_WIDTH - PLAYER_RADIUS, y: ARENA_HEIGHT - PLAYER_RADIUS });
});

import { DASH_COOLDOWN_TICKS, DASH_SPEED, DASH_TICKS, SPAWN_POINTS, WALLS, type Position } from "@rulebreak/shared";
import { startDash, stepPlayer } from "../src/movement";

function legal(p: Position) {
  return p.x >= PLAYER_RADIUS && p.x <= ARENA_WIDTH - PLAYER_RADIUS
    && p.y >= PLAYER_RADIUS && p.y <= ARENA_HEIGHT - PLAYER_RADIUS
    && WALLS.every(wall => {
      const dx = p.x - Math.max(wall.x, Math.min(p.x, wall.x + wall.width));
      const dy = p.y - Math.max(wall.y, Math.min(p.y, wall.y + wall.height));
      return Math.hypot(dx, dy) >= PLAYER_RADIUS - 1e-7;
    });
}

test("MAP-001 all eight spawns and central/outer regions connect via legal movement", () => {
  expect(SPAWN_POINTS.every(legal)).toBe(true);
  const start = { x: 160, y: 160 };
  const queue: Position[] = [start];
  const visited = new Set(["160,160"]);
  for (let i = 0; i < queue.length; i++) {
    const p = queue[i];
    for (const [dx, dy] of [[16, 0], [-16, 0], [0, 16], [0, -16]]) {
      const next = { x: p.x + dx, y: p.y + dy };
      const key = next.x + "," + next.y;
      if (visited.has(key) || !legal(next)) continue;
      const moved = { ...p };
      movePlayer(moved, dx, dy, 16 / MOVE_SPEED);
      if (Math.hypot(moved.x - next.x, moved.y - next.y) > 1e-6) continue;
      visited.add(key);
      queue.push(next);
    }
  }
  for (const target of [...SPAWN_POINTS, { x: 480, y: 320 }, { x: 32, y: 32 }, { x: 928, y: 608 }]) {
    expect(queue.some(p => Math.hypot(p.x - target.x, p.y - target.y) <= 16)).toBe(true);
  }
});

test("MAP-002 sweeps through neither face nor rim in either direction even at high speed", () => {
  const wall = WALLS[0];
  for (const [start, dx, dy, expected] of [
    [{ x: 208, y: 300 }, 1, 0, { x: wall.x - PLAYER_RADIUS, y: 300 }],
    [{ x: 400, y: 300 }, -1, 0, { x: wall.x + wall.width + PLAYER_RADIUS, y: 300 }],
    [{ x: 300, y: 150 }, 0, 1, { x: 300, y: wall.y - PLAYER_RADIUS }],
    [{ x: 300, y: 480 }, 0, -1, { x: 300, y: wall.y + wall.height + PLAYER_RADIUS }],
  ] as const) {
    const p = { ...start };
    movePlayer(p, dx, dy, 1, 1000);
    expect(p).toEqual(expected);
    expect(legal(p)).toBe(true);
  }
});

test("MAP-003 diagonal corner contact slides and stays legal, then moves away", () => {
  const p = { x: 232, y: 210 };
  for (let i = 0; i < 25; i++) {
    movePlayer(p, 1, 1, 1 / SIMULATION_HZ);
    expect(legal(p)).toBe(true);
  }
  expect(p.y).toBeGreaterThan(240);
  expect(p.x).toBeLessThanOrEqual(WALLS[0].x - PLAYER_RADIUS + 1e-6);
  const x = p.x;
  movePlayer(p, -1, 0, 1 / SIMULATION_HZ);
  expect(p.x).toBeLessThan(x);
});

function player(x = 100, y = 100) {
  return { x, y, moveX: 0, moveY: 0, aimX: 0, aimY: 1, dashTicks: 0, dashCooldownTicks: 0 };
}

test("DASH-001 uses movement before aim, locks direction, lasts 8 ticks and cools down for 150", () => {
  const p = player();
  const direction = startDash(p, { x: 1, y: 1 }, { x: -1, y: 0 });
  expect(direction?.x).toBeCloseTo(Math.SQRT1_2);
  expect(direction?.y).toBeCloseTo(Math.SQRT1_2);
  expect(p.dashTicks).toBe(DASH_TICKS);
  for (let i = 0; i < DASH_TICKS; i++) {
    p.aimX = -1;
    stepPlayer(p, direction);
  }
  expect(Math.hypot(p.x - 100, p.y - 100)).toBeCloseTo(DASH_SPEED * 0.16);
  expect(p.dashTicks).toBe(0);
  for (let i = DASH_TICKS; i < DASH_COOLDOWN_TICKS; i++) {
    expect(startDash(p, { x: 0, y: 0 }, { x: -1, y: 0 })).toBeUndefined();
    stepPlayer(p);
  }
  expect(p.dashCooldownTicks).toBe(0);
  expect(startDash(p, { x: 0, y: 0 }, { x: -1, y: 0 })).toEqual({ x: -1, y: 0 });
});

test("DASH-002 aim-only dash cannot penetrate walls or leave the arena", () => {
  for (const p of [player(230, 300), player(ARENA_WIDTH - 20, 100)]) {
    const direction = startDash(p, { x: 0, y: 0 }, { x: 1, y: 0 });
    for (let i = 0; i < DASH_TICKS; i++) {
      stepPlayer(p, direction);
      expect(legal(p)).toBe(true);
    }
    expect(p.x).toBe(p.y === 300 ? WALLS[0].x - PLAYER_RADIUS : ARENA_WIDTH - PLAYER_RADIUS);
  }
});
