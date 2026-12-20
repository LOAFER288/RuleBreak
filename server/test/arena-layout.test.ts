import { expect, test } from "vitest";
import {
  ARENA_HEIGHT, ARENA_WIDTH, CONTEST_SITES, MELEE_DEFENSE, MOVE_SPEED, PLAYER_RADIUS,
  SPAWN_POINTS, WALLS, unitDirection, type Position,
} from "@rulebreak/shared";
import { defenseContact, traceProjectile, wallBetween } from "../src/combat-collision";
import { movePlayer } from "../src/movement";

const dangerEdge = 56;
const contestRadius = 80;
const spacing = 8;
const cardinal = [{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }, { x: 0, y: -1 }];

function wallClearance(p: Position) {
  return Math.min(...WALLS.map(wall => Math.hypot(
    p.x - Math.max(wall.x, Math.min(wall.x + wall.width, p.x)),
    p.y - Math.max(wall.y, Math.min(wall.y + wall.height, p.y)),
  )));
}

function edgeClearance(p: Position) {
  return Math.min(p.x, p.y, ARENA_WIDTH - p.x, ARENA_HEIGHT - p.y);
}

function canTravel(from: Position, to: Position) {
  const p = { ...from };
  const dx = to.x - p.x, dy = to.y - p.y;
  movePlayer(p, dx, dy, Math.hypot(dx, dy) / MOVE_SPEED);
  return Math.hypot(p.x - to.x, p.y - to.y) < 1e-6;
}

function gridComponents(edge: number) {
  const key = ({ x, y }: Position) => y * ARENA_WIDTH + x;
  const free = new Map<number, Position>();
  for (let y = spacing; y < ARENA_HEIGHT; y += spacing) {
    for (let x = spacing; x < ARENA_WIDTH; x += spacing) {
      const point = { x, y };
      if (edgeClearance(point) >= edge + PLAYER_RADIUS && wallClearance(point) >= PLAYER_RADIUS) {
        free.set(key(point), point);
      }
    }
  }
  const first = free.get(key(SPAWN_POINTS[0]))!;
  const queue = [first];
  free.delete(key(first));
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i];
    for (const offset of cardinal) {
      const next = free.get(key({ x: current.x + offset.x * spacing, y: current.y + offset.y * spacing }));
      if (!next || !canTravel(current, next)) continue;
      free.delete(key(next));
      queue.push(next);
    }
  }
  return { reachable: queue, unreachable: [...free.values()] };
}

test("ARENA-001 all sampled walkable space is connected, including with the future edge inset", () => {
  for (const inset of [0, dangerEdge]) {
    const { reachable, unreachable } = gridComponents(inset);
    expect(unreachable).toEqual([]);
    for (const point of [...SPAWN_POINTS, ...CONTEST_SITES]) {
      expect(reachable.some(sample => Math.hypot(sample.x - point.x, sample.y - point.y) <= spacing
        && canTravel(sample, point))).toBe(true);
    }
  }
});

test("ARENA-002 eight legal spawns avoid immediate sightlines to their closest neighbours", () => {
  expect(new Set(SPAWN_POINTS.map(point => `${point.x},${point.y}`)).size).toBe(8);
  let closePairs = 0;
  for (const [index, spawn] of SPAWN_POINTS.entries()) {
    expect(wallClearance(spawn)).toBeGreaterThanOrEqual(PLAYER_RADIUS);
    expect(edgeClearance(spawn)).toBeGreaterThanOrEqual(dangerEdge + PLAYER_RADIUS);
    for (const other of SPAWN_POINTS.slice(index + 1)) {
      const delta = { x: other.x - spawn.x, y: other.y - spawn.y };
      const separation = Math.hypot(delta.x, delta.y);
      expect(separation).toBeGreaterThanOrEqual(160);
      if (separation > 200) continue;
      closePairs++;
      expect(wallBetween(spawn, delta)).toBeLessThan(1);
    }
  }
  expect(closePairs).toBe(4);
});

test("ARENA-003 four separate through-routes join both open lanes with the future inset", () => {
  for (const x of [216, 386, 574, 744]) {
    const north = { x, y: 160 }, south = { x, y: 524 };
    expect(canTravel(north, south)).toBe(true);
    expect(canTravel(south, north)).toBe(true);
  }
  for (const y of [160, 524]) {
    const west = { x: 160, y }, east = { x: 800, y };
    expect(canTravel(west, east)).toBe(true);
    expect(wallBetween(west, { x: 640, y: 0 })).toBe(Infinity);
  }
});

test("ARENA-004 the full 80 px contest circles have room for player bodies outside the future hazard", () => {
  for (const point of CONTEST_SITES) {
    expect(edgeClearance(point)).toBeGreaterThanOrEqual(dangerEdge + contestRadius + PLAYER_RADIUS);
    expect(wallClearance(point)).toBeGreaterThanOrEqual(contestRadius + PLAYER_RADIUS);
    expect(SPAWN_POINTS.every(spawn => Math.hypot(spawn.x - point.x, spawn.y - point.y) > contestRadius)).toBe(true);
  }
});

test("ARENA-005 every cover stops both fast movement and projectile sweeps before the player behind it", () => {
  for (const wall of WALLS) {
    const from = { x: wall.x - 24, y: wall.y + wall.height / 2 };
    const target = { x: wall.x + wall.width + 16, y: from.y };
    expect(wallClearance(from)).toBeGreaterThanOrEqual(PLAYER_RADIUS);
    expect(traceProjectile(from, { x: target.x - from.x, y: 0 }, "shooter", new Map([["target", target]])))
      .toMatchObject({ targetId: undefined, position: { x: wall.x, y: from.y } });
    const mover = { ...from };
    movePlayer(mover, 1, 0, 1, 1000);
    expect(mover).toEqual({ x: wall.x - PLAYER_RADIUS, y: from.y });
    expect(canTravel(mover, from)).toBe(true);
  }
});

test("ARENA-006 flank cover blocks a short melee line and screens a projectile from a facing guard", () => {
  const shooter = { x: 104, y: 262 }, guard = { x: 134, y: 232 };
  const delta = { x: shooter.x - guard.x, y: shooter.y - guard.y };
  expect(Math.hypot(delta.x, delta.y)).toBeLessThan(MELEE_DEFENSE.radius);
  expect(wallBetween(guard, delta)).toBeLessThan(1);
  expect(defenseContact(shooter, { x: 0, y: 8 }, guard, unitDirection(delta.x, delta.y),
    MELEE_DEFENSE.radius, MELEE_DEFENSE.halfAngle, 1)).toBe(Infinity);
});
