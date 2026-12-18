import { expect, test } from "vitest";
import { MELEE_DEFENSE, type MeleeDefenseConfig, type MoveInput, type ProjectileState } from "@rulebreak/shared";
import { Combat } from "../src/combat";
import { defenseContact } from "../src/combat-collision";
import { startDash, stepPlayer } from "../src/movement";

function fight(positions: [string, number, number, number?][], config: Partial<MeleeDefenseConfig> = {}) {
  const players = new Map(positions.map(([id, x, y, slot]) => [id, {
    x, y, slot, shootCooldownTicks: 0, meleeCooldownTicks: 0, dashTicks: 0, dashCooldownTicks: 0,
    moveX: 0, moveY: 0, aimX: 1, aimY: 0,
  }]));
  const projectiles = new Map<string, ProjectileState>();
  const combat = new Combat(projectiles, { ...MELEE_DEFENSE, ...config });
  function act(id: string, kind: "shoot" | "melee", x: number, y = 0) {
    const input: MoveInput = { matchId: "", seq: 1, dash: false, moveX: 0, moveY: 0,
      aimX: x, aimY: y, [kind]: true };
    combat.receive(id, players.get(id)!, input, undefined, 1);
  }
  function step() { return combat.step(players, 0); }
  function steps(count: number) { return Array.from({ length: count }, step); }
  return { combat, players, projectiles, act, step, steps };
}

function reflect(config: Partial<MeleeDefenseConfig> = {}, guardAimY = 0) {
  const f = fight([["a", 100, 100], ["b", 190, 100]], config);
  f.act("a", "shoot", 1);
  f.step();
  const [id] = f.projectiles.keys();
  f.act("b", "melee", -1, guardAimY);
  f.step();
  const result = f.step();
  return { ...f, id, result };
}

test("PARRY-001 reverses a straight shot with off-axis aim, preserves its ID and changes its owner", () => {
  const f = reflect({}, 0.5);
  expect(f.result.hits).toEqual([]);
  expect(f.result.events).toMatchObject([{ type: "reflect", defenderId: "b", previousOwnerId: "a", projectileId: f.id,
    position: { x: 125, y: 100 }, aim: { x: -1, y: 0 } }]);
  expect(f.projectiles.get(f.id)).toMatchObject({ ownerId: "b", aimX: -1, x: 123, reflections: 1 });
  const hits = f.steps(4).flatMap(r => r.hits);
  expect(hits).toMatchObject([{ attackerId: "b", targetId: "a", baseDamage: 18 }]);
  expect(hits).toHaveLength(1);
  expect(f.projectiles.size).toBe(0);
});

test("PARRY-002 blocks a reflected projectile without new projectiles, damage or duplicate events", () => {
  const f = reflect();
  f.act("a", "melee", 1);
  const { hits, events } = f.step();
  expect(hits).toEqual([]);
  expect(events).toMatchObject([{ type: "attack" }, { type: "block", defenderId: "a", previousOwnerId: "b",
    projectileId: f.id }]);
  expect(f.projectiles.size).toBe(0);
  expect(f.step().events).toEqual([]);
});

test("PARRY-003 applies speed and damage multipliers and travels only the remaining time in the reflection step", () => {
  const f = reflect({ speedMultiplier: 2, damageMultiplier: 1.5 });
  expect(f.projectiles.get(f.id)?.x).toBeCloseTo(121);
  const { hits, events } = f.step();
  expect(hits).toMatchObject([{ time: 0.5, attackerId: "b", targetId: "a", baseDamage: 27 }]);
  expect(events).toMatchObject([{ type: "hit", damage: 27 }]);
});

test("PARRY-004 disabled defense leaves normal melee damage and knockback intact", () => {
  const f = fight([["a", 100, 100], ["b", 155, 100]], { enabled: false });
  f.act("a", "shoot", 1);
  f.step();
  f.act("b", "melee", -1);
  const melee = f.step();
  expect(melee.hits).toMatchObject([{ kind: "melee", targetId: "a", baseDamage: 32 }]);
  expect(f.players.get("a")?.x).toBe(76);
  expect(f.combat.activeDefense("b")).toBeUndefined();
  const results = f.steps(8);
  expect(results.flatMap(r => r.hits)).toMatchObject([{ kind: "shoot", targetId: "b" }]);
  expect(results.flatMap(r => r.events).some(e => e.type === "reflect")).toBe(false);
});

test("PARRY-005 already-owned projectiles cannot consume their shooter's defense", () => {
  const f = fight([["a", 100, 100]]);
  f.act("a", "shoot", 1);
  f.step();
  f.act("a", "melee", 1);
  expect(f.step().events).toMatchObject([{ type: "attack" }]);
  expect(f.combat.activeDefense("a")?.interactions).toBe(1);
  expect([...f.projectiles.values()][0]).toMatchObject({ ownerId: "a", reflections: 0 });
});

test("PARRY-006 the eighth step is active and its exact end is outside the window", () => {
  for (const [x, reflected] of [[191.9, true], [192, false], [192.1, false]] as const) {
    const f = fight([["a", 100, 100], ["b", x, 100]]);
    f.act("b", "melee", -1);
    f.steps(5);
    expect(f.combat.activeDefense("b")?.ticks).toBe(3);
    f.act("a", "shoot", 1);
    const last = f.steps(3).flatMap(r => r.events);
    expect(last.some(e => e.type === "reflect")).toBe(reflected);
    expect(f.combat.activeDefense("b")).toBeUndefined();
    expect(f.steps(10).flatMap(r => r.events).some(e => e.type === "reflect")).toBe(false);
  }
});

test("PARRY-007 rejects cooldown presses, keeps the initial direction and follows movement", () => {
  const f = fight([["a", 100, 100], ["b", 210, 100]]);
  f.act("a", "shoot", 1);
  f.act("b", "melee", -1);
  f.step();
  f.act("b", "melee", 1);
  const b = f.players.get("b")!;
  b.aimX = 1;
  b.x = 170;
  const { events } = f.step();
  expect(events).toContainEqual(expect.objectContaining({
    type: "reflect", defenderId: "b", aim: { x: -1, y: 0 }, position: { x: 109, y: 100 },
  }));
  expect(events.filter(e => e.type === "attack")).toHaveLength(0);
  expect(f.combat.activeDefense("b")).toBeUndefined();
  f.act("b", "melee", 1);
  expect(f.step().events.filter(e => e.type === "attack")).toHaveLength(0);
});

test("PARRY-008 sweeps a full high-speed segment and respects inclusive radius and angle", () => {
  const center = { x: 200, y: 100 };
  const aim = { x: -1, y: 0 };
  const { radius, halfAngle } = MELEE_DEFENSE;
  expect(defenseContact({ x: 50, y: 100 }, { x: 300, y: 0 }, center, aim, radius, halfAngle, 1)).toBeCloseTo(85 / 300);
  const edge = { x: center.x - radius * Math.cos(halfAngle), y: center.y + radius * Math.sin(halfAngle) };
  expect(defenseContact(edge, { x: -3, y: 4 }, center, aim, radius, halfAngle, 1)).toBeCloseTo(0);
  expect(defenseContact({ x: edge.x, y: edge.y + 0.01 }, { x: -3, y: 4 },
    center, aim, radius, halfAngle, 1)).toBe(Infinity);
  expect(defenseContact({ x: 175, y: 160 }, { x: 0, y: -60 }, center, aim, radius, halfAngle, 1))
    .toBeCloseTo((60 - 25 * Math.tan(halfAngle)) / 60);
});

test("PARRY-009 first contact with another player prevents later defense and a tied defender beats the body", () => {
  const earlier = fight([["a", 100, 100], ["other", 126, 100], ["b", 190, 100]]);
  earlier.act("a", "shoot", 1);
  earlier.act("b", "melee", -1);
  const result = earlier.steps(5).flatMap(r => r.events);
  expect(result.some(e => e.type === "reflect")).toBe(false);
  expect(result).toContainEqual(expect.objectContaining({ type: "hit", kind: "shoot", targetId: "other" }));
  const tied = fight([["a", 100, 100], ["b", 169, 100]], { radius: 12 });
  tied.act("a", "shoot", 1);
  tied.step();
  tied.act("b", "melee", -1);
  const events = tied.steps(7).flatMap(r => r.events);
  expect(events).toContainEqual(expect.objectContaining({ type: "reflect", position: { x: 157, y: 100 } }));
  expect(events.some(e => e.type === "hit" && e.kind === "shoot")).toBe(false);
});

test("PARRY-010 a wall can be contacted first or occlude the line to a projectile already in range", () => {
  const f = fight([["a", 240, 300], ["b", 365, 300]]);
  f.act("a", "shoot", 1);
  f.act("b", "melee", -1);
  const effects = f.steps(8).flatMap(r => r.events);
  expect(effects.map(e => e.type)).toEqual(["attack", "attack"]);
  expect(f.projectiles.size).toBe(0);
  expect(defenseContact({ x: 248, y: 248 }, { x: 0, y: 8 }, { x: 278, y: 218 },
    { x: -Math.SQRT1_2, y: Math.SQRT1_2 }, 65, MELEE_DEFENSE.halfAngle, 1)).toBe(Infinity);
});

test("PARRY-011 same-time defenders use slot order independently of request and map order", () => {
  for (const order of [["b", "c"], ["c", "b"]]) {
    const f = fight([["b", 200, 80, 1], ["a", 100, 100, 2], ["c", 200, 120, 0]]);
    f.act("a", "shoot", 1);
    for (const id of order) f.act(id, "melee", -1);
    const events = f.steps(8).flatMap(r => r.events);
    expect(events.filter(e => e.type === "reflect")).toMatchObject([{ defenderId: "c" }]);
  }
});

test("PARRY-012 projectiles compete in time order, then by creation ID, for one shared charge", () => {
  for (const [otherX, winner] of [[134, "c"], [130, "a"]] as const) {
    const f = fight([["a", 130, 80, 0], ["b", 200, 100, 1], ["c", otherX, 120, 2]]);
    f.act("c", "shoot", 1);
    f.act("a", "shoot", 1);
    f.act("b", "melee", -1);
    const events = f.steps(3).flatMap(r => r.events);
    const reflections = events.filter(e => e.type === "reflect");
    expect(reflections).toHaveLength(1);
    expect(reflections[0]).toMatchObject({ previousOwnerId: winner });
  }
});

test("PARRY-013 reaching the reflection limit can pass through when blocking is disabled", () => {
  const f = reflect({ blockAtLimit: false });
  f.act("a", "melee", 1);
  expect(f.steps(3).flatMap(r => r.events)).toMatchObject([
    { type: "attack" }, { type: "hit", attackerId: "b", targetId: "a" },
  ]);
});

test("PARRY-014 multiple reflections reverse the current heading and use current damage", () => {
  const f = reflect({ maxReflections: 2, damageMultiplier: 1.5 });
  f.act("a", "melee", 1);
  expect(f.step().events).toContainEqual(expect.objectContaining({ type: "reflect", defenderId: "a" }));
  expect(f.projectiles.get(f.id)).toMatchObject({ ownerId: "a", aimX: 1, reflections: 2, x: 132 });
  expect(f.steps(10).flatMap(r => r.hits)).toMatchObject([{ attackerId: "a", targetId: "b", baseDamage: 40.5 }]);
});

test("PARRY-015 defense works during dash, and departing current owners clear defense and their projectile", () => {
  const f = fight([["a", 100, 100], ["b", 191, 100]]);
  f.act("a", "shoot", 1);
  f.step();
  const b = f.players.get("b")!;
  const direction = startDash(b, { x: -1, y: 0 }, { x: -1, y: 0 });
  stepPlayer(b, direction);
  f.act("b", "melee", -1);
  expect(f.step().events).toContainEqual(expect.objectContaining({ type: "reflect", defenderId: "b" }));
  expect(b.dashTicks).toBe(7);
  f.combat.removePlayer("a");
  expect(f.projectiles.size).toBe(1);
  f.combat.removePlayer("b");
  expect(f.projectiles.size).toBe(0);
  const a = f.players.get("a")!;
  a.y = 45;
  f.act("a", "melee", 1);
  f.step();
  expect(f.combat.activeDefense("a")).toBeDefined();
  f.combat.clear();
  expect(f.combat.activeDefense("a")).toBeUndefined();
});

test("PARRY-016 a block uses the same swing charge as a reflect, including during dash", () => {
  const f = fight([["a", 100, 100], ["b", 190, 100], ["c", 168, 140]]);
  f.act("a", "shoot", 1);
  f.step();
  f.act("b", "melee", -1);
  f.step();
  f.act("c", "shoot", -1);
  expect(f.step().events).toContainEqual(expect.objectContaining({ type: "reflect", defenderId: "b" }));
  const a = f.players.get("a")!;
  const direction = startDash(a, { x: 1, y: 0 }, { x: 1, y: 0 });
  stepPlayer(a, direction);
  f.act("a", "melee", 1);
  const { events } = f.step();
  expect(events.filter(e => e.type === "reflect" || e.type === "block"))
    .toMatchObject([{ type: "block", defenderId: "a", previousOwnerId: "b" }]);
  expect(f.projectiles.get("2")).toMatchObject({ ownerId: "c", reflections: 0 });
  expect(a.dashTicks).toBe(7);
});

test("PARRY-017 a fast ricochet already in the sector is blocked in the same step", () => {
  const f = fight([["a", 100, 100], ["b", 190, 100]], { speedMultiplier: 40 });
  f.act("a", "shoot", 1);
  f.step();
  f.act("b", "melee", -1);
  f.step();
  f.act("a", "melee", 1);
  const { events, hits } = f.step();
  expect(events.map(e => e.type)).toEqual(["attack", "reflect", "block"]);
  expect(hits).toEqual([]);
  expect(f.projectiles.size).toBe(0);
});

test("PARRY-018 wall contact at the exact radius entry wins the tie", () => {
  const f = fight([["a", 260, 160], ["b", 230, 270]], { radius: 50 });
  f.act("a", "shoot", 0, 1);
  f.act("b", "melee", 3, -4);
  const events = f.steps(8).flatMap(r => r.events);
  expect(events.map(e => e.type)).toEqual(["attack", "attack"]);
  expect(f.projectiles.size).toBe(0);
});

test("PARRY-019 a projectile can be intercepted as it emerges from a wall's shadow inside the sector", () => {
  expect(defenseContact({ x: 250, y: 260 }, { x: 0, y: -55 }, { x: 278, y: 218 },
    { x: -Math.SQRT1_2, y: Math.SQRT1_2 }, 65, MELEE_DEFENSE.halfAngle, 1))
    .toBeCloseTo((260 - (218 + 12 * 28 / 18)) / 55);
});

test("PARRY-021 diagonal shots reverse both direction components and do not follow a moving shooter", () => {
  const f = fight([["a", 160, 100], ["b", 240, 160]]);
  f.act("a", "shoot", 4, 3);
  f.steps(3);
  f.act("b", "melee", -1);
  const { events } = f.step();
  const reflection = events.find(e => e.type === "reflect");
  expect(reflection).toMatchObject({ aim: { x: -0.8, y: -0.6 } });
  expect(reflection?.position.x).toBeCloseTo(188);
  expect(reflection?.position.y).toBeCloseTo(121);
  const projectile = [...f.projectiles.values()][0];
  expect(projectile.x).toBeCloseTo(187.2);
  expect(projectile.y).toBeCloseTo(120.4);
  f.players.get("a")!.y = 125;
  expect(f.steps(4).flatMap(r => r.hits)).toEqual([]);
  expect(projectile.x).toBeCloseTo(158.4);
  expect(projectile.y).toBeCloseTo(98.8);
  expect(f.steps(40).flatMap(r => r.hits)).toEqual([]);
  expect(f.projectiles.size).toBe(0);
});

test("PARRY-022 a shot reflected after 255 px can still reach its stationary original shooter", () => {
  const f = fight([["a", 160, 100], ["b", 480, 100]]);
  f.act("a", "shoot", 1);
  f.steps(28);
  f.act("b", "melee", -1, 0.5);
  expect(f.step().events).toContainEqual(expect.objectContaining({
    type: "reflect", position: { x: 415, y: 100 },
  }));
  const hits = f.steps(32).flatMap(r => r.hits);
  expect(hits).toMatchObject([{ attackerId: "b", targetId: "a", position: { x: 172, y: 100 } }]);
  expect(f.projectiles.size).toBe(0);
});

test("PARRY-023 the renewed 400 px budget starts at contact and caps the return segment exactly", () => {
  for (const x of [123, 122.99]) {
    const f = fight([["a", 350, 100], ["b", 600, 100], ["target", x, 100]]);
    f.act("a", "shoot", 1);
    f.steps(20);
    f.act("b", "melee", -1);
    expect(f.step().events).toContainEqual(expect.objectContaining({
      type: "reflect", position: { x: 535, y: 100 },
    }));
    f.players.get("a")!.y = 60;
    expect(f.steps(43).flatMap(r => r.hits)).toEqual([]);
    expect([...f.projectiles.values()][0].x).toBeCloseTo(144);
    const { hits } = f.step();
    if (x === 123) {
      expect(hits).toMatchObject([{ targetId: "target", position: { x: 135, y: 100 } }]);
    } else {
      expect(hits).toEqual([]);
    }
    expect(f.projectiles.size).toBe(0);
  }
});

test("PARRY-024 a wall on the return path absorbs the reflected shot before it reaches a player", () => {
  const f = fight([["a", 390, 300], ["b", 535, 300], ["target", 230, 300]]);
  f.act("a", "shoot", 1);
  f.steps(8);
  f.act("b", "melee", -1);
  expect(f.step().events).toContainEqual(expect.objectContaining({
    type: "reflect", position: { x: 470, y: 300 },
  }));
  f.players.get("a")!.y = 205;
  expect(f.steps(12).flatMap(r => r.hits)).toEqual([]);
  expect([...f.projectiles.values()][0].x).toBeCloseTo(361);
  expect(f.steps(20).flatMap(r => r.hits)).toEqual([]);
  expect(f.projectiles.size).toBe(0);
});
