import { Client, type Room, type SeatReservation } from "@colyseus/sdk";
import { setTimeout as delay } from "node:timers/promises";
import { matchMaker } from "@colyseus/core";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import {
  COMBAT_EVENTS, INPUT_HZ, LOBBY_JOIN_PATH, LOBBY_ROOM, MAX_PLAYERS, MOVE_INPUT, MOVE_INPUT_ERROR,
  SPAWN_POINTS, RoomError, normalizeRoomCode, type CombatEventBatch, type LobbyState, type MoveInput,
} from "@rulebreak/shared";
import { createGameServer } from "../../server/src/game-server";
import { LobbyRoom } from "../../server/src/lobby-room";

type Lobby = Room<unknown, LobbyState>;
// Legacy combat/movement regression fixture, never registered in the real entrypoint.
class CombatTestRoom extends LobbyRoom {
  protected override readonly testCombatInLobby = true;
}
const { server, transport } = createGameServer(false, CombatTestRoom);
const connections = new Set<Lobby>();
let endpoint: string;

beforeAll(async () => {
  await server.listen(0, "127.0.0.1");
  const address = transport.server?.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP port");
  endpoint = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  const open = [...connections];
  connections.clear();
  await Promise.all(open.map((room) => room.leave()));
});
afterAll(() => server.gracefullyShutdown(false));

function track(room: Lobby) {
  connections.add(room);
  room.reconnection.enabled = false;
  room.onLeave(() => connections.delete(room));
  return room;
}

async function create(nickname = "Host") {
  return track(await new Client(endpoint).create<LobbyState>(LOBBY_ROOM, { nickname }));
}

async function reserve(client: Client, roomCode: unknown, nickname: unknown) {
  const result = await client.http.post(LOBBY_JOIN_PATH, { body: { roomCode, nickname } });
  return result.data as SeatReservation;
}

async function join(roomCode: unknown, nickname: unknown = "Guest") {
  const client = new Client(endpoint);
  return track(await client.consumeSeatReservation<LobbyState>(await reserve(client, roomCode, nickname)));
}

function roster(room: Lobby) {
  return Array.from(room.state?.members ?? [], ([id, member]) => [id, member.nickname]);
}

test("ARENA-007 both connected clients see the new flank absorb a shot and constrain knockback", async () => {
  const a = await create();
  const b = await join(a.roomId);
  const room = matchMaker.getLocalRoomById(a.roomId) as LobbyRoom;
  const shooter = room.state.members.get(a.sessionId)!;
  const target = room.state.members.get(b.sessionId)!;
  Object.assign(shooter, { x: 220, y: 320 });
  Object.assign(target, { x: 84, y: 320 });
  const batches = [a, b].map(connection => {
    const events: CombatEventBatch[] = [];
    connection.onMessage<CombatEventBatch>(COMBAT_EVENTS, batch => events.push(batch));
    return events;
  });
  await expect.poll(() => b.state?.members.get(b.sessionId)?.protectionUntilTick, { timeout: 2200 }).toBe(0);
  const input = { matchId: "", seq: 1, moveX: 0, moveY: 0, aimX: -1, aimY: 0,
    dash: false, shoot: true, melee: false };
  a.send(MOVE_INPUT, input);
  await expect.poll(() => b.state.projectiles.size, { interval: 10 }).toBe(1);
  await expect.poll(() => b.state.projectiles.size).toBe(0);
  expect(b.state.members.get(b.sessionId)?.hp).toBe(100);
  expect(batches.flatMap(seen => seen.flatMap(batch => batch.events)).some(event => event.type === "hit")).toBe(false);
  target.x = 194;
  a.send(MOVE_INPUT, { ...input, seq: 2, shoot: false, melee: true });
  for (const connection of [a, b]) {
    await expect.poll(() => connection.state.members.get(b.sessionId)?.hp).toBe(68);
    expect(connection.state.members.get(b.sessionId)?.x).toBe(184);
  }
  expect(batches[0]).toEqual(batches[1]);
});

test("LIFE-113 live room rejects forged state, stops dead input, revives on deadline and isolates scores", async () => {
  const a = await create();
  const b = await join(a.roomId);
  const other = await create("Other room");
  const room = matchMaker.getLocalRoomById(a.roomId) as LobbyRoom;
  const victim = room.state.members.get(b.sessionId)!;
  // Keep both players on a clear lane for real input and damage packets.
  victim.x = 200;
  const batches: CombatEventBatch[] = [];
  for (const connection of [a, b, other]) {
    connection.onMessage<CombatEventBatch>(COMBAT_EVENTS, batch => {
      if (connection === a) batches.push(batch);
    });
  }
  let seq = 0;
  const send = (room: Lobby, fields: Record<string, unknown>) => room.send(MOVE_INPUT, {
    matchId: "", seq: ++seq, moveX: 0, moveY: 0, aimX: 1, aimY: 0,
    dash: false, shoot: false, melee: false, ...fields,
  });
  const errors: string[] = [];
  b.onMessage(MOVE_INPUT_ERROR, reason => errors.push(reason));
  send(b, { hp: 0, alive: false, deaths: 999, scoreHalf: 999 });
  await expect.poll(() => errors).toContain("invalid_input");
  const self = (room: Lobby) => room.state.members.get(room.sessionId)!;
  expect(self(b).hp).toBe(100);
  await expect.poll(() => self(b).protectionUntilTick, { timeout: 2000 }).toBe(0);
  for (const hp of [82, 64, 46, 28, 10, 0]) {
    await expect.poll(() => self(a).shootCooldownTicks).toBe(0);
    send(a, { shoot: true });
    send(a, {});
    await expect.poll(() => self(b).hp).toBe(hp);
  }
  const death = batches.flatMap(batch => batch.events).filter(event => event.type === "death");
  expect(death).toMatchObject([{ targetId: b.sessionId, killerId: a.sessionId }]);
  expect(self(a)).toMatchObject({ kills: 1, scoreHalf: 2 });
  expect(self(b)).toMatchObject({ alive: false, deaths: 1, hp: 0 });
  const deadline = self(b).respawnAtTick;
  const corpseX = self(b).x;
  send(b, { moveX: 1, dash: true, melee: true });
  send(b, { moveX: 1, shoot: true });
  await delay(220);
  expect(self(b)).toMatchObject({ x: corpseX, alive: false, dashTicks: 0, defenseTicks: 0 });
  expect(batches.flatMap(batch => batch.events).some(event => event.type === "attack" && event.attackerId === b.sessionId))
    .toBe(false);
  await expect.poll(() => self(b).alive, { timeout: 3200 }).toBe(true);
  const revived = batches.find(batch => batch.events.some(event => event.type === "respawn"));
  expect(revived?.eventId).toBe(deadline);
  expect(self(b)).toMatchObject({ hp: 100, deaths: 1, dashTicks: 0, shootCooldownTicks: 0,
    meleeCooldownTicks: 0, protectionUntilTick: deadline + 60 });
  const spawn = self(b).x;
  await delay(120);
  expect(self(b).x).toBe(spawn);
  expect(self(other)).toMatchObject({ hp: 100, kills: 0, deaths: 0, scoreHalf: 0, respawnAtTick: 0 });
}, 12000);

test("FIGHT-012 validates attack packets, rejects stale input and isolates room combat state and events", async () => {
  const host = await create();
  const guest = await join(host.roomId);
  const other = await create("Other room");
  const observed = (room: Lobby) => {
    const batches: CombatEventBatch[] = [];
    room.onMessage<CombatEventBatch>(COMBAT_EVENTS, batch => batches.push(batch));
    return batches;
  };
  const a = observed(host), b = observed(guest), c = observed(other);
  const errors: string[] = [];
  host.onMessage(MOVE_INPUT_ERROR, reason => errors.push(reason));
  const input = { matchId: "", seq: 1, moveX: 0, moveY: 0, aimX: 1, aimY: 0,
    dash: false, shoot: true, melee: false };
  for (const forged of [
    { ...input, targetId: guest.sessionId }, { ...input, damage: 999 }, { ...input, x: 799 },
    { ...input, shoot: 1 }, { ...input, melee: undefined }, { ...input, matchId: "old-match" },
  ]) host.send(MOVE_INPUT, forged);
  await expect.poll(() => errors.length).toBe(6);
  expect(a).toEqual([]);
  expect(host.state.projectiles.size).toBe(0);
  expect(host.state.members.get(host.sessionId)?.shootCooldownTicks).toBe(0);

  host.send(MOVE_INPUT, input);
  host.send(MOVE_INPUT, { ...input, seq: 2, shoot: false });
  host.send(MOVE_INPUT, input);
  await expect.poll(() => errors.at(-1)).toBe("stale_input");
  await expect.poll(() => guest.state.projectiles.size).toBe(1);
  const projectileX = [...guest.state.projectiles.values()][0].x;
  await expect.poll(() => [...guest.state.projectiles.values()][0]?.x).toBeGreaterThan(projectileX);
  await expect.poll(() => b.length).toBe(1);
  expect(a).toEqual(b);
  expect(a[0].events).toMatchObject([{ type: "attack", kind: "shoot", attackerId: host.sessionId }]);
  expect(c).toEqual([]);
  expect(other.state.projectiles.size).toBe(0);
  await expect.poll(() => guest.state.members.get(host.sessionId)?.shootCooldownTicks).toBeGreaterThan(0);

  host.send(MOVE_INPUT, { ...input, seq: 3 });
  await expect.poll(() => guest.state.members.get(host.sessionId)?.shootCooldownTicks).toBe(0);
  expect(a).toHaveLength(1);
  await expect.poll(() => guest.state.projectiles.size).toBe(1);
  await host.leave();
  await expect.poll(() => guest.state.projectiles.size).toBe(0);
  expect(guest.state.members.has(host.sessionId)).toBe(false);
  expect(guest.state.hostId).toBe(guest.sessionId);
});

test("PARRY-020 defense state is authoritative, room-scoped and removed on disconnect", async () => {
  const host = await create();
  const guest = await join(host.roomId);
  const other = await create("Other room");
  const local: CombatEventBatch[] = [];
  const remote: CombatEventBatch[] = [];
  guest.onMessage<CombatEventBatch>(COMBAT_EVENTS, batch => local.push(batch));
  other.onMessage<CombatEventBatch>(COMBAT_EVENTS, batch => remote.push(batch));
  const errors: string[] = [];
  host.onMessage(MOVE_INPUT_ERROR, reason => errors.push(reason));
  const input = { matchId: "", seq: 1, moveX: 0, moveY: 0, aimX: -1, aimY: 0,
    dash: false, shoot: false, melee: true };
  for (const forged of [
    { ownerId: guest.sessionId }, { targetId: guest.sessionId }, { defenseTicks: 99 },
    { reflections: 2 }, { speedMultiplier: 5 }, { damageMultiplier: 2 },
  ]) host.send(MOVE_INPUT, { ...input, ...forged });
  await expect.poll(() => errors.length).toBe(6);
  expect(local).toEqual([]);
  expect(guest.state.members.get(host.sessionId)?.defenseTicks).toBe(0);
  host.send(MOVE_INPUT, input);
  await expect.poll(() => guest.state.members.get(host.sessionId)?.defenseTicks, { interval: 10 }).toBeGreaterThan(0);
  expect(guest.state.members.get(host.sessionId)).toMatchObject({ defenseAimX: -1, defenseAimY: 0 });
  expect(local[0].events).toMatchObject([{ type: "attack", kind: "melee", attackerId: host.sessionId }]);
  expect(remote).toEqual([]);
  expect(other.state.members.get(other.sessionId)?.defenseTicks).toBe(0);
  await host.leave(false);
  await expect.poll(() => guest.state.members.has(host.sessionId)).toBe(false);
  expect(guest.state.hostId).toBe(guest.sessionId);
  const roomId = guest.roomId;
  await guest.leave();
  await expect.poll(async () => (await matchMaker.query({ roomId })).length, { timeout: 3000 }).toBe(0);
});

test("ROOM-001 creates distinct codes and assigns the creator as host", async () => {
  const [first, second] = await Promise.all([create(), create("Another host")]);
  expect(normalizeRoomCode(first.roomId)).toBe(first.roomId);
  expect(second.roomId).not.toBe(first.roomId);
  await expect.poll(() => first.state?.roomCode).toBe(first.roomId);
  expect(first.state.hostId).toBe(first.sessionId);
  expect(first.state.phase).toBe("Lobby");
  expect(first.state.matchId).toBe("");
});

test("ROOM-002 joins an existing private room by code", async () => {
  const host = await create();
  const guest = await join(` ${host.roomId.toLowerCase()} `, " 客人 ");
  expect(guest.roomId).toBe(host.roomId);
  await expect.poll(() => guest.state?.members.get(guest.sessionId)?.nickname).toBe("客人");
});

test("ROOM-003 synchronizes the same IDs, names, host and flags to both clients", async () => {
  const host = await create();
  const guest = await join(host.roomId, "<b>Guest</b>");
  const expected = [[host.sessionId, "Host"], [guest.sessionId, "<b>Guest</b>"]];
  for (const room of [host, guest]) {
    await expect.poll(() => roster(room)).toEqual(expected);
    expect(room.state.hostId).toBe(host.sessionId);
    expect(room.state.members.get(guest.sessionId)).toMatchObject({ connected: true, ready: false });
  }
});

test("ROOM-004 rejects a valid-looking code for a nonexistent room", async () => {
  await expect(join("AAAAAA")).rejects.toMatchObject({ status: RoomError.notFound });
});

test("ROOM-005 enforces eight seats even for competing joins and reopens a free seat", async () => {
  const host = await create();
  for (let i = 1; i < MAX_PLAYERS - 1; i++) await join(host.roomId, `Guest ${i}`);
  const attempts = await Promise.allSettled([
    join(host.roomId, "Last seat A"),
    join(host.roomId, "Last seat B"),
  ]);
  const admitted = attempts.filter((attempt) => attempt.status === "fulfilled");
  const rejected = attempts.filter((attempt) => attempt.status === "rejected");
  expect(admitted).toHaveLength(1);
  expect(rejected.map(({ reason }) => reason)).toEqual([expect.objectContaining({ status: RoomError.full })]);
  await expect.poll(() => host.state?.members.size).toBe(MAX_PLAYERS);
  expect([...host.state.members.values()].sort((a, b) => a.slot - b.slot).map(({ x, y }) => ({ x, y })))
    .toEqual(SPAWN_POINTS);
  await admitted[0].value.leave();
  await expect.poll(() => host.state?.members.size).toBe(MAX_PLAYERS - 1);
  expect((await join(host.roomId, "Replacement")).roomId).toBe(host.roomId);
});

test("ROOM-006 rejects malformed codes and nicknames without affecting valid requests", async () => {
  const host = await create();
  await expect(join("O0/I")).rejects.toMatchObject({ status: RoomError.invalidCode });
  await expect(join(host.roomId, 42)).rejects.toMatchObject({ status: RoomError.invalidNickname });
  await expect(join(host.roomId, "😀".repeat(17))).rejects.toMatchObject({ status: RoomError.invalidNickname });
  await expect(new Client(endpoint).create(LOBBY_ROOM, { nickname: "   " })).rejects
    .toMatchObject({ code: RoomError.invalidNickname });
  const guest = await join(host.roomId, "😀".repeat(16));
  await expect.poll(() => roster(host)).toHaveLength(2);
  expect(roster(host)[1]).toEqual([guest.sessionId, "😀".repeat(16)]);
});

test("ROOM-007 removes a departing host and assigns the earliest connected member", async () => {
  const host = await create();
  const first = await join(host.roomId, "First");
  const second = await join(host.roomId, "Second");
  await host.leave();
  for (const room of [first, second]) {
    await expect.poll(() => roster(room)).toEqual([[first.sessionId, "First"], [second.sessionId, "Second"]]);
    expect(room.state.hostId).toBe(first.sessionId);
  }
});

test("ROOM-008 removes a client whose socket closes without a leave message", async () => {
  const host = await create();
  const guest = await join(host.roomId);
  await expect.poll(() => roster(host)).toHaveLength(2);
  await guest.leave(false);
  await expect.poll(() => roster(host)).toEqual([[host.sessionId, "Host"]]);
});

test("ROOM-009 expires an empty room after its grace period", async () => {
  const host = await create();
  const code = host.roomId;
  await host.leave();

  // A join would refill the room during the grace period, so check the matchmaker first.
  await expect.poll(async () => (await matchMaker.getRoomById(code))?.roomId, {
    timeout: 3000,
  }).toBeUndefined();
  await expect(join(code)).rejects.toMatchObject({ status: RoomError.notFound });
});

test("ROOM-010 rejects reuse of a seat without adding a duplicate member", async () => {
  const host = await create();
  const client = new Client(endpoint);
  const seat = await reserve(client, host.roomId, "Guest");
  const guest = track(await client.consumeSeatReservation<LobbyState>(seat));
  await expect(client.consumeSeatReservation<LobbyState>(seat)).rejects.toThrow();
  await expect.poll(() => roster(host)).toEqual([[host.sessionId, "Host"], [guest.sessionId, "Guest"]]);
});

function ownPlayer(room: Lobby) {
  return room.state?.members.get(room.sessionId);
}

function sendMove(room: Lobby, seq: number, moveX: MoveInput["moveX"], moveY: MoveInput["moveY"]) {
  room.send(MOVE_INPUT, { matchId: "", seq, moveX, moveY, aimX: 1, aimY: 0, dash: false } satisfies MoveInput);
}

test("MOVE-001 applies keyboard intent on the server and synchronizes the result", async () => {
  const host = await create();
  const spectator = await join(host.roomId);
  const spawn = SPAWN_POINTS[0];
  await expect.poll(() => ownPlayer(host)?.x).toBe(spawn.x);

  sendMove(host, 1, 1, 0);
  await expect.poll(() => ownPlayer(host)?.x).toBeGreaterThan(spawn.x);
  await expect.poll(() => spectator.state?.members.get(host.sessionId)?.x).toBeGreaterThan(spawn.x);
  expect(ownPlayer(host)?.y).toBe(spawn.y);
});

test("MOVE-003 stops at the authoritative position after explicit zero input", async () => {
  const host = await create();
  sendMove(host, 1, 0, 1);
  await expect.poll(() => ownPlayer(host)?.moveY).toBe(1);
  sendMove(host, 2, 0, 0);
  await expect.poll(() => ownPlayer(host)?.moveY).toBe(0);
  const stopped = ownPlayer(host)?.y;
  expect(stopped).toBeGreaterThan(SPAWN_POINTS[0].y);
  await delay(130);
  expect(ownPlayer(host)?.y).toBe(stopped);
});

test("MOVE-005 rejects forged coordinates, invalid axes, sequence and match ID", async () => {
  const host = await create();
  const errors: string[] = [];
  host.onMessage(MOVE_INPUT_ERROR, (reason) => errors.push(reason));
  const valid = { matchId: "", seq: 1, moveX: 1, moveY: 0, aimX: 1, aimY: 0, dash: false };
  for (const payload of [
    null,
    { ...valid, x: 900, y: 600 },
    { ...valid, moveX: 2 },
    { ...valid, moveY: 0.5 },
    { ...valid, seq: -1 },
    { ...valid, seq: 1.5 },
    { ...valid, matchId: "old-match" },
  ]) host.send(MOVE_INPUT, payload);

  await expect.poll(() => errors).toEqual(Array(7).fill("invalid_input"));
  expect(ownPlayer(host)).toMatchObject({ ...SPAWN_POINTS[0], moveX: 0, moveY: 0 });
  sendMove(host, 1, 1, 0);
  await expect.poll(() => ownPlayer(host)?.x).toBeGreaterThan(SPAWN_POINTS[0].x);
});

test("MOVE-006 rejects repeated or older sequence numbers and times out silent input", async () => {
  const host = await create();
  const errors: string[] = [];
  host.onMessage(MOVE_INPUT_ERROR, (reason) => errors.push(reason));

  sendMove(host, 5, 1, 0);
  await expect.poll(() => ownPlayer(host)?.moveX).toBe(1);
  sendMove(host, 5, -1, 0);
  sendMove(host, 4, 0, -1);
  await expect.poll(() => errors).toEqual(["stale_input", "stale_input"]);
  await expect.poll(() => ownPlayer(host)?.moveX).toBe(0);
  const stopped = ownPlayer(host)?.x;
  expect(stopped).toBeGreaterThan(SPAWN_POINTS[0].x);
  expect(ownPlayer(host)?.y).toBe(SPAWN_POINTS[0].y);
  await delay(100);
  expect(ownPlayer(host)?.x).toBe(stopped);
});

test("MOVE-007 drops a moving player and releases the slot without carrying over input", async () => {
  const host = await create();
  const guest = await join(host.roomId);
  sendMove(guest, 7, -1, 0);
  await expect.poll(() => host.state?.members.get(guest.sessionId)?.moveX).toBe(-1);

  await guest.leave(false);
  await expect.poll(() => host.state?.members.has(guest.sessionId)).toBe(false);
  const replacement = await join(host.roomId, "Next");
  await expect.poll(() => ownPlayer(replacement)?.x).toBe(SPAWN_POINTS[1].x);
  expect(ownPlayer(replacement)?.slot).toBe(1);
  await delay(130);
  expect(ownPlayer(replacement)).toMatchObject({ ...SPAWN_POINTS[1], moveX: 0, moveY: 0 });
  sendMove(replacement, 1, -1, 0);
  await expect.poll(() => ownPlayer(replacement)?.x).toBeLessThan(SPAWN_POINTS[1].x);
});

test("MOVE-008 simulates both players concurrently and lets them pass through each other", async () => {
  const host = await create();
  const guest = await join(host.roomId);
  let seq = 0;
  function drive() {
    seq += 1;
    sendMove(host, seq, 1, 0);
    sendMove(guest, seq, -1, 0);
  }
  drive();
  const timer = setInterval(drive, 1000 / INPUT_HZ);
  try {
    await expect.poll(() => {
      const first = host.state?.members.get(host.sessionId);
      const second = host.state?.members.get(guest.sessionId);
      return !!first && !!second && first.x > second.x + 25;
    }, { timeout: 3500 }).toBe(true);
    expect(ownPlayer(host)?.y).toBe(SPAWN_POINTS[0].y);
    expect(ownPlayer(guest)?.y).toBe(SPAWN_POINTS[1].y);
  } finally {
    clearInterval(timer);
    sendMove(host, seq + 1, 0, 0);
    sendMove(guest, seq + 1, 0, 0);
  }
});

test("MOVE-009 isolates player IDs, positions and inputs between rooms", async () => {
  const [first, second] = await Promise.all([create(), create()]);
  await expect.poll(() => ownPlayer(second)?.x).toBe(SPAWN_POINTS[0].x);
  sendMove(first, 1, 1, 0);

  await expect.poll(() => ownPlayer(first)?.x).toBeGreaterThan(SPAWN_POINTS[0].x);
  expect(ownPlayer(second)).toMatchObject(SPAWN_POINTS[0]);
  expect(first.state.members.has(second.sessionId)).toBe(false);
  expect(second.state.members.has(first.sessionId)).toBe(false);
});

test("DASH-003 validates aim and dash, preserves a tap, synchronizes dash and rejects cooldown bypass", async () => {
  const host = await create();
  const guest = await join(host.roomId);
  const errors: string[] = [];
  host.onMessage(MOVE_INPUT_ERROR, reason => errors.push(reason));
  const base = { matchId: "", seq: 1, moveX: 0, moveY: 0, aimX: 0, aimY: 1, dash: true };
  for (const payload of [
    { ...base, aimX: NaN }, { ...base, aimY: Infinity }, { ...base, aimY: 0 },
    { ...base, dash: 1 }, { ...base, dashCooldownTicks: 0 },
  ]) host.send(MOVE_INPUT, payload);
  await expect.poll(() => errors).toEqual(Array(5).fill("invalid_input"));
  host.send(MOVE_INPUT, base);
  host.send(MOVE_INPUT, { ...base, seq: 2, dash: false });
  await expect.poll(() => guest.state?.members.get(host.sessionId)?.dashTicks, { interval: 10 }).toBeGreaterThan(0);
  await expect.poll(() => ownPlayer(host)?.dashTicks).toBe(0);
  expect(ownPlayer(host)?.y).toBeCloseTo(SPAWN_POINTS[0].y + 72);
  expect(ownPlayer(host)?.aimY).toBe(1);
  host.send(MOVE_INPUT, { ...base, seq: 1 });
  host.send(MOVE_INPUT, { ...base, seq: 3 });
  host.send(MOVE_INPUT, { ...base, seq: 4, dash: false });
  host.send(MOVE_INPUT, { ...base, seq: 5 });
  await expect.poll(() => errors.at(-1)).toBe("stale_input");
  await delay(250);
  expect(ownPlayer(host)?.y).toBeCloseTo(SPAWN_POINTS[0].y + 72);
  expect(ownPlayer(host)?.dashCooldownTicks).toBeGreaterThan(0);
  await expect.poll(() => ownPlayer(host)?.dashCooldownTicks, { timeout: 4000 }).toBe(0);
  // Holding the old request does not auto-trigger at cooldown expiry.
  host.send(MOVE_INPUT, { ...base, seq: 6 });
  await delay(200);
  expect(ownPlayer(host)?.y).toBeCloseTo(SPAWN_POINTS[0].y + 72);
  host.send(MOVE_INPUT, { ...base, seq: 7, dash: false });
  host.send(MOVE_INPUT, { ...base, seq: 8, aimX: 1, aimY: 0 });
  await expect.poll(() => ownPlayer(host)?.dashTicks, { interval: 10 }).toBeGreaterThan(0);
  await expect.poll(() => ownPlayer(host)?.dashTicks).toBe(0);
  expect(ownPlayer(host)?.x).toBeCloseTo(SPAWN_POINTS[0].x + 72);
}, 8000);
