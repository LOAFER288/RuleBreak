import { expect, test } from "vitest";
import { ARENA_WIDTH, ATTACK, PLAYER_RADIUS, type MoveInput, type ProjectileState } from "@rulebreak/shared";
import { Combat } from "../src/combat";
import { traceProjectile } from "../src/combat-collision";
import { startDash, stepPlayer } from "../src/movement";

const player = (x: number, y: number) => ({
  x, y, shootCooldownTicks: 0, meleeCooldownTicks: 0, dashTicks: 0, dashCooldownTicks: 0,
  moveX: 0, moveY: 0, aimX: 1, aimY: 0,
});
const input: MoveInput = { matchId: "", seq: 1, moveX: 0, moveY: 0, aimX: 1, aimY: 0, dash: false };

function scenario(positions: [string, number, number][]) {
  const players = new Map(positions.map(([id, x, y]) => [id, player(x, y)]));
  const projectiles = new Map<string, ProjectileState>();
  const combat = new Combat(projectiles);
  return {
    players, projectiles, combat,
    press(id: string, changes: Partial<MoveInput>, previous?: MoveInput, at = 500) {
      combat.receive(id, players.get(id)!, { ...input, ...changes }, previous, at);
    },
    step: (expiresAt = 250) => combat.step(players, expiresAt),
  };
}

test("FIGHT-001 normalizes first accepted aim, travels at 450 px/s and expires at 400 px", () => {
  const origin = { x: 380, y: 230 };
  const s = scenario([["a", origin.x, origin.y]]);
  s.press("a", { shoot: true, aimX: 3, aimY: 4 });
  s.press("a", { shoot: true, aimX: -1 });
  expect(s.step().events).toMatchObject([{ kind: "shoot", aim: { x: 0.6, y: 0.8 } }]);
  const shot = [...s.projectiles.values()][0];
  expect(shot.x).toBeCloseTo(origin.x + 5.4);
  expect(shot.y).toBeCloseTo(origin.y + 7.2);
  for (let i = 1; i < 44; i++) expect(s.step().hits).toHaveLength(0);
  expect(Math.hypot(shot.x - origin.x, shot.y - origin.y)).toBeCloseTo(396);
  expect(s.step().hits).toHaveLength(0);
  expect(s.projectiles.size).toBe(0);
});

test("FIGHT-002 hits the nearest player once, ignores the owner and removes the projectile", () => {
  const s = scenario([["a", 100, 100], ["far", 130, 100], ["near", 120, 100]]);
  s.press("a", { shoot: true });
  expect(s.step().hits).toMatchObject([{ kind: "shoot", targetId: "near", baseDamage: 18, position: { x: 108, y: 100 } }]);
  expect(s.projectiles.size).toBe(0);
  expect(s.step().events).toEqual([]);
});

test("FIGHT-003 continuous segment chooses first player, wall or boundary at high speed", () => {
  const from = { x: 208, y: 300 }, delta = { x: 1000, y: 0 };
  const players = new Map([["behind", { x: 380, y: 300 }], ["before", { x: 240, y: 300 }]]);
  expect(traceProjectile(from, delta, "a", players)).toMatchObject({ targetId: "before", position: { x: 228, y: 300 } });
  players.delete("before");
  expect(traceProjectile(from, delta, "a", players)).toMatchObject({ targetId: undefined, position: { x: 260, y: 300 } });
  expect(traceProjectile({ x: 900, y: 100 }, delta, "a", players)).toMatchObject({ position: { x: 960, y: 100 } });
  // Tangency counts and a wall at the same contact wins the tie.
  players.set("tie", { x: 260, y: 312 });
  expect(traceProjectile(from, delta, "a", players)?.targetId).toBeUndefined();
  expect(traceProjectile(from, delta, "a", new Map([["rim", { x: 240, y: 312 }]]))?.targetId).toBe("rim");
});

test("FIGHT-004 live projectiles are removed by walls, bounds and the final partial range step", () => {
  for (const [x, y, target] of [[248, 300, 380], [948, 100, 100], [100, 100, 513]]) {
    const s = scenario([["a", x, y], ["b", target, y]]);
    s.press("a", { shoot: true });
    s.step();
    expect(s.projectiles.size).toBe(1);
    for (let i = 0; i < 45; i++) expect(s.step().hits).toHaveLength(0);
    expect(s.projectiles.size).toBe(0);
  }
});

test("FIGHT-005 melee uses inclusive center distance and angle, and hits each eligible player once", () => {
  const angle = ATTACK.melee.halfAngle;
  const s = scenario([
    ["a", 100, 100], ["range", 165, 100], ["beyond", 165.01, 100], ["behind", 80, 100],
    ["edge", 100 + 50 * Math.cos(angle), 100 + 50 * Math.sin(angle)],
    ["outside", 100 + 50 * Math.cos(angle + 0.01), 100 + 50 * Math.sin(angle + 0.01)],
  ]);
  s.press("a", { melee: true });
  expect(s.step().hits.map(hit => [hit.targetId, hit.baseDamage])).toEqual([["range", 32], ["edge", 32]]);
  expect(s.players.get("range")?.x).toBe(189);
  expect(s.step().hits).toHaveLength(0);
});

test("FIGHT-006 a wall corner blocks otherwise eligible melee", () => {
  const s = scenario([["a", 248, 248], ["b", 278, 218]]);
  s.press("a", { melee: true, aimX: 1, aimY: -1 });
  expect(s.step().events).toMatchObject([{ type: "attack", kind: "melee" }]);
  expect(s.players.get("b")).toMatchObject({ x: 278, y: 218 });
});

test("FIGHT-007 melee wins same-tick edges, cooldowns are independent and rejected presses never queue", () => {
  const s = scenario([["a", 100, 100]]);
  s.press("a", { shoot: true });
  s.press("a", { melee: true }, { ...input, shoot: true });
  expect(s.step().events).toMatchObject([{ kind: "melee" }]);
  s.press("a", { shoot: true, melee: true });
  expect(s.step().events).toMatchObject([{ kind: "shoot" }]);
  const p = s.players.get("a")!;
  expect(p).toMatchObject({ shootCooldownTicks: 24, meleeCooldownTicks: 38 });
  for (let i = 0; i < 24; i++) {
    s.press("a", { shoot: true, melee: true });
    expect(s.step().events).toHaveLength(0);
  }
  expect(s.step().events).toHaveLength(0);
  s.press("a", { shoot: true }, { ...input, shoot: true });
  expect(s.step().events).toHaveLength(0);
  s.press("a", { shoot: true });
  expect(s.step().events).toMatchObject([{ kind: "shoot" }]);
});

test("FIGHT-008 expired edges are discarded individually and never restart", () => {
  const s = scenario([["a", 100, 100]]);
  s.press("a", { melee: true }, undefined, 250);
  s.press("a", { shoot: true }, undefined, 251);
  expect(s.step().events).toMatchObject([{ kind: "shoot" }]);
  expect(s.players.get("a")?.meleeCooldownTicks).toBe(0);
  expect(s.step().events).toHaveLength(0);
});

test("FIGHT-009 both dashing players can attack and be hit using the same positions", () => {
  const s = scenario([["a", 100, 100], ["b", 155, 100]]);
  for (const [id, p] of s.players) {
    const x = id === "a" ? 1 : -1;
    const direction = startDash(p, { x, y: 0 }, { x, y: 0 });
    stepPlayer(p, direction);
    s.press(id, { melee: true, aimX: x });
  }
  const { hits } = s.step();
  expect(hits.map(hit => [hit.attackerId, hit.targetId])).toEqual([["a", "b"], ["b", "a"]]);
  expect(s.players.get("a")).toMatchObject({ x: 85, dashTicks: 7 });
  expect(s.players.get("b")).toMatchObject({ x: 170, dashTicks: 7 });
});

test("FIGHT-010 knockback sweeps the player circle against wall and arena boundary", () => {
  for (const [start, x, y, limit] of [[180, 240, 300, 248], [884, 944, 100, ARENA_WIDTH - PLAYER_RADIUS]]) {
    const s = scenario([["a", start, y], ["b", x, y]]);
    s.press("a", { melee: true });
    expect(s.step().events[1]).toMatchObject({ knockback: { from: { x, y }, to: { x: limit, y } } });
    expect(s.players.get("b")?.x).toBe(limit);
  }
});

test("FIGHT-011 leaving and disposing remove pending attacks and owned projectiles only", () => {
  const s = scenario([["a", 100, 100], ["b", 200, 140]]);
  s.press("a", { shoot: true });
  s.press("b", { shoot: true });
  s.step();
  s.press("a", { melee: true });
  s.combat.removePlayer("a");
  expect([...s.projectiles.values()].map(p => p.ownerId)).toEqual(["b"]);
  expect(s.step().events).toHaveLength(0);
  s.combat.clear();
  expect(s.projectiles.size).toBe(0);
});
