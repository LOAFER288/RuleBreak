import { Client, type Room, type SeatReservation } from "@colyseus/sdk";
import { matchMaker } from "@colyseus/core";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { COMBAT_EVENTS, LOBBY_JOIN_PATH, LOBBY_ROOM, MATCH_DURATION_MS, MATCH_ERROR, MOVE_INPUT,
  MOVE_INPUT_ERROR, READY, START, SPAWN_POINTS, RoomError, type LobbyState } from "@rulebreak/shared";
import { createGameServer } from "../../server/src/game-server";
import type { LobbyRoom } from "../../server/src/lobby-room";

type Connection = Room<unknown, LobbyState>;
const { server, transport } = createGameServer(false);
const open = new Set<Connection>();
let endpoint: string;
beforeAll(async () => {
  await server.listen(0, "127.0.0.1");
  const address = transport.server?.address();
  if (!address || typeof address === "string") throw Error("Expected TCP port");
  endpoint = `http://127.0.0.1:${address.port}`;
});
afterEach(async () => { await Promise.all([...open].map(room => room.leave())); });
afterAll(() => server.gracefullyShutdown(false));
function track(room: Connection) {
  open.add(room);
  room.reconnection.enabled = false;
  room.onLeave(() => open.delete(room));
  return room;
}
async function create() {
  return track(await new Client(endpoint).create<LobbyState>(LOBBY_ROOM, { nickname: "Host", testCombatInLobby: true }));
}
async function join(host: Connection) {
  const client = new Client(endpoint);
  const result = await client.http.post(LOBBY_JOIN_PATH, { body: { roomCode: host.roomId, nickname: "Guest" } });
  return track(await client.consumeSeatReservation<LobbyState>(result.data as SeatReservation));
}
const self = (room: Connection) => room.state.members.get(room.sessionId)!;
const phase = (room: Connection, value: LobbyState["phase"]) =>
  expect.poll(() => room.state?.phase, { timeout: 4500 }).toBe(value);
const input = (matchId: string, seq = 1) => ({
  matchId, seq, moveX: 1, moveY: 0, aimX: 1, aimY: 0, dash: true, shoot: true, melee: true,
});
function errors(room: Connection, event = MATCH_ERROR) {
  const result: string[] = [];
  room.onMessage(event, reason => result.push(reason));
  return result;
}
async function prepare(...rooms: Connection[]) {
  for (const r of rooms) r.send(READY, true);
  for (const r of rooms) await expect.poll(() => [...r.state.members.values()].every(p => p.ready)).toBe(true);
}

test("MATCH-001 production lobby denies battle and invalid start/ready permissions", async () => {
  const a = await create();
  const aErrors = errors(a);
  const inputErrors = errors(a, MOVE_INPUT_ERROR);
  await phase(a, "Lobby");
  a.send(MOVE_INPUT, input(""));
  await expect.poll(() => inputErrors).toContain("not_playing");
  expect(self(a)).toMatchObject({ ...SPAWN_POINTS[0], hp: 100, dashTicks: 0, scoreHalf: 0 });
  a.send(READY, true);
  a.send(START);
  await expect.poll(() => aErrors).toContain("not_ready");
  const b = await join(a);
  const bErrors = errors(b);
  b.send(START);
  b.send(READY, { playerId: a.sessionId, ready: false });
  await expect.poll(() => bErrors).toEqual(["not_host", "invalid_ready"]);
  await expect.poll(() => a.state.members.size).toBe(2);
  expect(self(a).ready).toBe(true);
  expect(self(b).ready).toBe(false);
  a.send(START);
  await expect.poll(() => aErrors.filter(e => e === "not_ready")).toHaveLength(2);
  expect(a.state.phase).toBe("Lobby");
  a.send(START, { durationMs: 1 });
  await expect.poll(() => aErrors).toContain("invalid_start");
});

test("MATCH-002 countdown cancels on any departure, reopens, and discards match ID", async () => {
  const a = await create(), b = await join(a), c = await join(a);
  const notice = errors(a);
  await prepare(a, b, c);
  a.send(START);
  await phase(a, "Countdown");
  const firstId = a.state.matchId;
  expect(firstId).not.toBe("");
  await expect(join(a)).rejects.toMatchObject({ status: RoomError.locked });
  await c.leave(false);
  await phase(a, "Lobby");
  await phase(b, "Lobby");
  expect(a.state.matchId).toBe("");
  expect(a.state.startsAt).toBe(0);
  expect([...a.state.members.values()].every(p => !p.ready)).toBe(true);
  expect(notice).toContain("countdown_cancelled");
  const replacement = await join(a);
  await prepare(a, b, replacement);
  a.send(START);
  await phase(a, "Countdown");
  expect(a.state.matchId).not.toBe(firstId);
  b.send(READY, false);
  await phase(a, "Lobby");
  await delay(3100);
  expect(a.state.phase).toBe("Lobby");
  expect(a.state.matchId).toBe("");
}, 10000);

test("MATCH-003 synchronized three-second start, full reset, locked admission and real combat", async () => {
  const a = await create(), b = await join(a);
  const aErrors = errors(a), inputErrors = errors(a, MOVE_INPUT_ERROR);
  const battle: unknown[] = [];
  a.onMessage(COMBAT_EVENTS, batch => battle.push(batch));
  b.onMessage(COMBAT_EVENTS, () => {});
  await prepare(a, b);
  // A seat reserved in Lobby must not be consumed after countdown begins.
  const lateClient = new Client(endpoint);
  const seat = (await lateClient.http.post(LOBBY_JOIN_PATH, {
    body: { roomCode: a.roomId, nickname: "Late" },
  })).data as SeatReservation;
  const authoritative = matchMaker.getLocalRoomById(a.roomId) as LobbyRoom;
  const player = authoritative.state.members.get(a.sessionId)!;
  Object.assign(player, { x: 220, y: 320, hp: 23, alive: false, kills: 5, deaths: 3,
    scoreHalf: 10, dashCooldownTicks: 99, shootCooldownTicks: 10, meleeCooldownTicks: 11,
    defenseTicks: 4, respawnAtTick: 500 });
  a.send(START);
  await phase(a, "Countdown");
  await phase(b, "Countdown");
  const id = a.state.matchId;
  expect(b.state.matchId).toBe(id);
  expect(b.state.startsAt).toBe(a.state.startsAt);
  expect(a.state.startsAt - a.state.serverTime).toBeGreaterThan(2500);
  expect(a.state.endsAt).toBe(0);
  a.send(START);
  await expect.poll(() => aErrors).toContain("already_started");
  await expect(lateClient.consumeSeatReservation<LobbyState>(seat)).rejects.toThrow();
  a.send(MOVE_INPUT, input(id, 999));
  await expect.poll(() => inputErrors).toContain("not_playing");
  expect(a.state.matchId).toBe(id);
  expect(self(a)).toMatchObject({ x: 220, y: 320, hp: 23, kills: 5, scoreHalf: 10 });
  expect(a.state.projectiles.size).toBe(0);
  expect(battle).toEqual([]);
  const deadline = a.state.startsAt;
  await phase(a, "Playing");
  await phase(b, "Playing");
  expect(a.state.startsAt).toBeGreaterThanOrEqual(deadline);
  expect(a.state.endsAt - a.state.startsAt).toBe(MATCH_DURATION_MS);
  expect(b.state.endsAt).toBe(a.state.endsAt);
  expect(b.state.matchId).toBe(id);
  expect(self(a)).toMatchObject({ ...SPAWN_POINTS[0], hp: 100, alive: true, kills: 0, deaths: 0,
    scoreHalf: 0, dashCooldownTicks: 0, shootCooldownTicks: 0, meleeCooldownTicks: 0,
    defenseTicks: 0, respawnAtTick: 0, moveX: 0, moveY: 0 });
  await expect(join(a)).rejects.toMatchObject({ status: RoomError.locked });
  a.send(MOVE_INPUT, input("old", 1000));
  await expect.poll(() => inputErrors).toContain("invalid_input");
  expect(battle).toEqual([]);
  a.send(MOVE_INPUT, { ...input(id), dash: false, melee: false });
  await expect.poll(() => self(a).x).toBeGreaterThan(SPAWN_POINTS[0].x);
  await expect.poll(() => battle.length).toBeGreaterThan(0);
  a.send(MOVE_INPUT, input(id));
  await expect.poll(() => inputErrors).toContain("stale_input");
  expect(a.state.matchId).toBe(id);
}, 10000);
