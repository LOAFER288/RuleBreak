import { expect, test } from "vitest";
import {
  MELEE_DEFENSE, RESPAWN_TICKS, SPAWN_POINTS, SPAWN_PROTECTION_TICKS, WALLS,
  type MoveInput, type ProjectileState,
} from "@rulebreak/shared";
import { Combat } from "../src/combat";
import { LifeFrame, respawn, type DamageCandidate } from "../src/life";

function player(slot: number, x: number, y = 100, hp = 100) {
  return { slot, x, y, hp, maxHp: 100, alive: true, respawnAtTick: 0, protectionUntilTick: 0,
    kills: 0, deaths: 0, scoreHalf: 0, shootCooldownTicks: 0, meleeCooldownTicks: 0 };
}

function battle(entries: [string, ReturnType<typeof player>][], damageMultiplier = 1, enabled = true) {
  const members = new Map(entries);
  const projectiles = new Map<string, ProjectileState>();
  const combat = new Combat(projectiles, { ...MELEE_DEFENSE, damageMultiplier, enabled });
  function act(id: string, kind: "shoot" | "melee", aimX = 1, aimY = 0, receivedAt = 10) {
    const payload: MoveInput = { matchId: "", seq: 1, moveX: 0, moveY: 0, dash: false, aimX, aimY, [kind]: true };
    combat.receive(id, members.get(id)!, payload, undefined, receivedAt);
  }
  function step(tick = 10) {
    const alive = new Map([...members].filter(([, member]) => member.alive));
    return combat.step(alive, 0, new LifeFrame(members, tick));
  }
  return { members, projectiles, combat, act, step };
}

const candidate: DamageCandidate = {
  targetId: "b", attackerId: "a", source: "shoot", baseDamage: 18, time: 0.25, position: { x: 108, y: 100 },
};

test("LIFE-101 caps actual damage and issues just one death, point and deadline per life", () => {
  const a = player(0, 100), b = player(1, 120, 100, 10);
  const frame = new LifeFrame(new Map([["a", a], ["b", b]]), 300);
  expect(frame.apply(candidate)).toMatchObject({ tick: 300, time: 0.25, baseDamage: 18, actualDamage: 10,
    death: { targetId: "b", killerId: "a", respawnAtTick: 425 } });
  expect(frame.apply(candidate)).toMatchObject({ actualDamage: 0 });
  expect(a).toMatchObject({ kills: 1, scoreHalf: 2 });
  expect(b).toMatchObject({ hp: 0, alive: false, deaths: 1, scoreHalf: 0 });
});

test("LIFE-102 environment and suicide deaths award no points and a victim keeps existing points", () => {
  for (const source of ["shoot", "environment"] as const) {
    const target = { ...player(0, 100, 100, 10), scoreHalf: 3 };
    const frame = new LifeFrame(new Map([["b", target]]), 10);
    expect(frame.apply({ ...candidate, attackerId: "b", source }).death?.killerId).toBeUndefined();
    expect(target).toMatchObject({ deaths: 1, kills: 0, scoreHalf: 3 });
  }
});

test("LIFE-103 remote damage is 18 and a single melee deals 32 to each eligible target", () => {
  const a = player(0, 100), b = player(1, 120), c = player(2, 137, 113);
  const f = battle([["a", a], ["b", b], ["c", c]]);
  f.act("a", "shoot");
  expect(f.step().damage).toMatchObject([{ targetId: "b", actualDamage: 18 }]);
  f.act("a", "melee");
  expect(f.step(11).damage).toMatchObject([{ targetId: "b", actualDamage: 32 }, { targetId: "c", actualDamage: 32 }]);
  expect([b.hp, c.hp, b.x]).toEqual([50, 68, 144]);
});

test("LIFE-104 a protected target is transparent to melee and bullets without taking pushback", () => {
  const a = player(0, 100), b = { ...player(1, 113), protectionUntilTick: 30 }, c = player(2, 120);
  const f = battle([["a", a], ["b", b], ["c", c]]);
  f.act("a", "shoot");
  expect(f.step().damage).toMatchObject([{ targetId: "c", actualDamage: 18 }]);
  f.act("a", "melee");
  expect(f.step(11).damage).toMatchObject([{ targetId: "c", actualDamage: 32 }]);
  expect([b.hp, b.x]).toEqual([100, 113]);
  expect(new LifeFrame(f.members, 29).apply(candidate).actualDamage).toBe(0);
  expect(new LifeFrame(f.members, 30).apply(candidate).actualDamage).toBe(18);
});

test("LIFE-105 an accepted shot or swing drops protection before anyone's contacts, regardless of slot", () => {
  for (const attack of ["shoot", "melee"] as const) {
    const a = player(0, 100), b = { ...player(1, 120), protectionUntilTick: 30 };
    const f = battle([["b", b], ["a", a]]);
    f.act("a", "melee");
    f.act("b", attack, -1);
    expect(f.step().damage).toContainEqual(expect.objectContaining({ targetId: "b", actualDamage: 32 }));
    expect(b.protectionUntilTick).toBe(0);
  }
});

test("LIFE-106 rejected presses and expired edges preserve spawn protection", () => {
  const a = { ...player(0, 100), shootCooldownTicks: 2, protectionUntilTick: 90 };
  const f = battle([["a", a]]);
  f.act("a", "shoot");
  f.act("a", "melee", 1, 0, -1);
  expect(f.step().events).toEqual([]);
  expect(a.protectionUntilTick).toBe(90);
});

test("LIFE-107 simultaneous lethal swings award both kills but skip pushing either body", () => {
  const a = player(0, 100, 100, 25), b = player(1, 140, 100, 25);
  const f = battle([["b", b], ["a", a]]);
  f.act("b", "melee", -1);
  f.act("a", "melee");
  const result = f.step();
  expect(result.events.filter(event => event.type === "death")).toMatchObject([
    { targetId: "b", killerId: "a" }, { targetId: "a", killerId: "b" },
  ]);
  expect([a.x, b.x]).toEqual([100, 140]);
  for (const member of [a, b]) expect(member).toMatchObject({ deaths: 1, kills: 1, scoreHalf: 2, alive: false });
  f.act("a", "shoot");
  expect(f.step(11).events).toEqual([]);
});

test("LIFE-108 identical projectile times use creation IDs set by shooter slots, never arrival order", () => {
  for (const order of [["c", "a"], ["a", "c"]]) {
    const a = player(0, 100), b = player(2, 120, 100, 25), c = player(1, 140);
    const f = battle([["c", c], ["b", b], ["a", a]]);
    for (const id of order) f.act(id, "shoot", id === "a" ? 1 : -1);
    expect(f.step().damage).toMatchObject([
      { attackerId: "a", actualDamage: 18 }, { attackerId: "c", actualDamage: 7 },
    ]);
    expect([a.kills, c.kills, b.deaths]).toEqual([0, 1, 1]);
  }
});

test("LIFE-109 melee wins the zero-time damage tie before projectile and preserves simultaneous emission", () => {
  const a = player(0, 100, 100, 15), b = player(1, 111, 100, 30);
  const f = battle([["b", b], ["a", a]], 1, false);
  f.act("b", "shoot", -1);
  f.act("a", "melee");
  expect(f.step().damage).toMatchObject([
    { source: "melee", targetId: "b", time: 0, actualDamage: 30 },
    { source: "shoot", targetId: "a", time: 0, actualDamage: 15 },
  ]);
  expect([a.kills, b.kills]).toEqual([1, 1]);
});

test("LIFE-110 lethal melee removes an owned projectile before its later contact that step", () => {
  const a = player(0, 100, 100, 15), b = player(1, 120, 100, 30);
  const f = battle([["b", b], ["a", a]], 1, false);
  f.act("b", "shoot", -1);
  f.act("a", "melee");
  const hit = f.step();
  expect(hit.damage).toMatchObject([{ source: "melee", targetId: "b", actualDamage: 30 }]);
  expect(a.hp).toBe(15);
  expect(f.projectiles.size).toBe(0);
});

test("LIFE-111 reflecting while protected cancels protection and the amplified lethal return credits the new owner", () => {
  const a = player(0, 100, 100, 20);
  const b = { ...player(1, 190), protectionUntilTick: 50 };
  const f = battle([["a", a], ["b", b]], 1.5);
  f.act("a", "shoot");
  f.step(10);
  f.act("b", "melee", -1);
  f.step(11);
  expect(b.protectionUntilTick).toBe(0);
  expect(f.step(12).events).toContainEqual(expect.objectContaining({ type: "reflect", defenderId: "b" }));
  const result = [13, 14, 15].flatMap(tick => f.step(tick).damage);
  expect(result).toMatchObject([{ source: "reflected", baseDamage: 27, actualDamage: 20, attackerId: "b", targetId: "a" }]);
  expect(b).toMatchObject({ kills: 1, scoreHalf: 2 });
});

test("LIFE-112 respawn waits exactly 125 ticks and picks a legal spawn farthest from its closest enemy", () => {
  const a = player(0, 160, 160), b = player(1, 800, 160), c = player(2, 160, 480, 12);
  const players = new Map([["a", a], ["b", b], ["c", c]]);
  new LifeFrame(players, 10).apply({ ...candidate, targetId: "c" });
  expect(c.respawnAtTick).toBe(10 + RESPAWN_TICKS);
  expect(respawn(c, players.values(), c.respawnAtTick - 1)).toBe(false);
  expect(respawn(c, players.values(), 135)).toBe(true);
  expect(c).toMatchObject({ ...SPAWN_POINTS[5], hp: 100, deaths: 1, alive: true, protectionUntilTick: 135 + SPAWN_PROTECTION_TICKS });
  expect(WALLS.every(w => c.x < w.x || c.x > w.x + w.width || c.y < w.y || c.y > w.y + w.height)).toBe(true);
  expect(respawn(c, players.values(), 135)).toBe(false);
  expect(new LifeFrame(players, 194).canBeHit("c")).toBe(false);
  expect(new LifeFrame(players, 195).canBeHit("c")).toBe(true);
});

test("LIFE-114 reflected and normal shots at the same time use projectile IDs and cap the second hit", () => {
  const a = player(0, 100), b = player(1, 190), c = player(2, 87), d = player(3, 105, 170, 30);
  const f = battle([["d", d], ["a", a], ["c", c], ["b", b]]);
  f.act("a", "shoot");
  f.step(10);
  f.act("b", "melee", -1);
  f.step(11);
  f.step(12);
  a.y = 170;
  d.y = 100;
  f.act("c", "shoot");
  expect(f.step(13).damage).toMatchObject([
    { source: "reflected", attackerId: "b", targetId: "d", actualDamage: 18 },
    { source: "shoot", attackerId: "c", targetId: "d", actualDamage: 12 },
  ]);
  expect(c.kills).toBe(1);
});

test("LIFE-115 transferred projectiles survive the original shooter's death", () => {
  const a = player(0, 100, 100, 30), b = player(1, 190), c = player(2, 127, 155);
  const f = battle([["a", a], ["b", b], ["c", c]]);
  f.act("a", "shoot");
  f.step(10);
  f.act("b", "melee", -1);
  f.step(11);
  expect(f.step(12).events).toContainEqual(expect.objectContaining({ type: "reflect", defenderId: "b" }));
  a.y = 150;
  f.act("c", "melee", -1);
  expect(f.step(13).events).toContainEqual(expect.objectContaining({ type: "death", targetId: "a" }));
  expect([...f.projectiles.values()]).toMatchObject([{ ownerId: "b", reflections: 1 }]);
});

test("LIFE-116 later projectile contacts sweep past dead targets to the next living player", () => {
  const a = player(0, 85, 146), b = player(1, 125, 100, 30);
  const c = player(2, 100), d = player(3, 150);
  const f = battle([["a", a], ["b", b], ["c", c], ["d", d]], 1, false);
  f.act("a", "melee", 40, -46);
  f.act("c", "shoot");
  const results = [10, 11, 12, 13, 14, 15].flatMap(tick => f.step(tick).damage);
  expect(results.filter(result => result.source === "shoot")).toMatchObject([{ targetId: "d", actualDamage: 18 }]);
  expect(b).toMatchObject({ deaths: 1, hp: 0 });
});
