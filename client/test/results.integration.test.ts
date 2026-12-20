import { Client, type Room, type SeatReservation } from "@colyseus/sdk";
import { matchMaker } from "@colyseus/core";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { COMBAT_EVENTS, INSUFFICIENT_PLAYERS_MS, LOBBY_JOIN_PATH, LOBBY_ROOM,
  MATCH_COUNTDOWN_MS, MOVE_INPUT, MOVE_INPUT_ERROR, READY, START,
  type CombatEventBatch, type LobbyState, type MoveInput } from "@rulebreak/shared";
import { createGameServer } from "../../server/src/game-server";
import { LobbyRoom } from "../../server/src/lobby-room";

// A test process owns this clock; no room message or creation option can set it.
class ClockRoom extends LobbyRoom {
  protected override readonly matchDurationMs = 60_000;
  private clockMs = 10_000;
  private realOffset: number | undefined;
  protected override monotonicNow() {
    return this.realOffset === undefined ? this.clockMs : performance.now() + this.realOffset;
  }
  protected override stepSimulation() {
    if (this.realOffset !== undefined) super.stepSimulation();
  }
  setTime(time: number) { this.clockMs = time; }
  advance(time: number) { this.setTime(time); super.stepSimulation(); }
  enableRealClock() { this.realOffset = this.clockMs - performance.now(); }
}

type Connection = Room<unknown, LobbyState>;
const { server, transport } = createGameServer(false, ClockRoom);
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
  room.onMessage(COMBAT_EVENTS, () => {});
  return room;
}
async function setup(count = 2) {
  const a = track(await new Client(endpoint).create<LobbyState>(LOBBY_ROOM, { nickname: "A", matchDurationMs: 1 }));
  const clients = [a];
  for (let i = 1; i < count; i++) {
    const client = new Client(endpoint);
    const response = await client.http.post(LOBBY_JOIN_PATH, { body: { roomCode: a.roomId, nickname: String.fromCharCode(65 + i) } });
    clients.push(track(await client.consumeSeatReservation<LobbyState>(response.data as SeatReservation)));
  }
  const room = matchMaker.getLocalRoomById(a.roomId) as ClockRoom;
  for (const client of clients) client.send(READY, true);
  await expect.poll(() => [...room.state.members.values()].every(member => member.ready)).toBe(true);
  a.send(START);
  await expect.poll(() => a.state.phase).toBe("Countdown");
  expect(room.state.endsAt).toBe(0);
  const start = 10_000 + MATCH_COUNTDOWN_MS;
  room.advance(start - 1);
  expect(room.state.phase).toBe("Countdown");
  room.advance(start);
  expect(room.state.endsAt - room.state.startsAt).toBe(60_000);
  for (const client of clients) await expect.poll(() => client.state.phase).toBe("Playing");
  return { room, clients, start, end: start + 60_000 };
}

const intent = (client: Connection, overrides: Partial<MoveInput> = {}): MoveInput => ({
  matchId: client.state.matchId, seq: 1, moveX: 0, moveY: 0, aimX: 1, aimY: 0,
  dash: false, shoot: false, melee: false, ...overrides,
});
async function queue(client: Connection, payload: MoveInput) {
  // The duplicate's response is a WebSocket ordering barrier: the first input was consumed.
  const errors: string[] = [];
  client.onMessage(MOVE_INPUT_ERROR, reason => errors.push(reason));
  client.send(MOVE_INPUT, payload);
  client.send(MOVE_INPUT, payload);
  await expect.poll(() => errors).toContain("stale_input");
}
const rows = (state: LobbyState) => Array.from(state.results, row => ({
  playerId: row.playerId, nickname: row.nickname, rank: row.rank, kills: row.kills,
  deaths: row.deaths, scoreHalf: row.scoreHalf, winner: row.winner,
}));

test("RESULT-001 both pre-cutoff same-step kills count, joint winners and immutable rankings reach every client", async () => {
  const { room, clients: [a, b, c], end } = await setup(3);
  const first = room.state.members.get(a.sessionId)!;
  const second = room.state.members.get(b.sessionId)!;
  Object.assign(first, { x: 180, y: 160, hp: 10, protectionUntilTick: 0 });
  Object.assign(second, { x: 220, y: 160, hp: 10, protectionUntilTick: 0 });
  const battle: CombatEventBatch[] = [];
  a.onMessage(COMBAT_EVENTS, batch => battle.push(batch));
  room.setTime(end - 1);
  await queue(a, intent(a, { melee: true }));
  await queue(b, intent(b, { melee: true, aimX: -1 }));
  room.advance(end - 1);
  expect(first).toMatchObject({ kills: 1, deaths: 1, scoreHalf: 2, alive: false, rank: 1 });
  expect(second).toMatchObject({ kills: 1, deaths: 1, scoreHalf: 2, alive: false, rank: 1 });
  expect(room.state.members.get(c.sessionId)!.rank).toBe(3);
  await expect.poll(() => battle.flatMap(batch => batch.events).filter(event => event.type === "death").length).toBe(2);
  const tick = room.state.tick;
  // A respawn becoming due on the deadline step must not run.
  first.respawnAtTick = second.respawnAtTick = tick + 1;
  room.advance(end);
  expect(room.state.tick).toBe(tick);
  expect(first.alive).toBe(false);
  expect(second.alive).toBe(false);
  expect(room.state.endedAt).toBe(room.state.endsAt);
  expect(room.state.resultReason).toBe("time_limit");
  const expected = rows(room.state);
  expect(expected.map(({ nickname, rank, winner, scoreHalf }) => ({ nickname, rank, winner, scoreHalf }))).toEqual([
    { nickname: "A", rank: 1, winner: true, scoreHalf: 2 },
    { nickname: "B", rank: 1, winner: true, scoreHalf: 2 },
    { nickname: "C", rank: 3, winner: false, scoreHalf: 0 },
  ]);
  for (const client of [a, b, c]) {
    await expect.poll(() => client.state.phase).toBe("Results");
    expect(rows(client.state)).toEqual(expected);
    expect(client.state.endedAt).toBe(room.state.endedAt);
  }
  room.advance(end + 1000);
  room.advance(end + 5000);
  expect(rows(room.state)).toEqual(expected);
  expect(room.state.tick).toBe(tick);
  await b.leave();
  await expect.poll(() => a.state.members.has(b.sessionId)).toBe(false);
  expect(rows(a.state)).toEqual(expected);
  expect(rows(c.state)).toEqual(expected);
});

test("RESULT-002 exact deadline input freezes pending attacks, in-flight bullets, movement and damage", async () => {
  const { room, clients: [a, b], end } = await setup();
  const shooter = room.state.members.get(a.sessionId)!;
  const target = room.state.members.get(b.sessionId)!;
  Object.assign(shooter, { x: 160, y: 160, protectionUntilTick: 0 });
  Object.assign(target, { x: 188, y: 160, hp: 18, protectionUntilTick: 0 });
  room.setTime(end - 20);
  await queue(a, intent(a, { shoot: true }));
  room.advance(end - 20);
  expect(room.state.projectiles.size).toBe(1);
  expect(target.hp).toBe(18);
  room.setTime(end - 1);
  await queue(b, intent(b, { melee: true, moveX: -1, dash: true, aimX: -1 }));
  const frozen = { tick: room.state.tick, x: target.x, y: target.y, hp: target.hp, scoreHalf: shooter.scoreHalf };
  room.setTime(end);
  const errors: string[] = [];
  a.onMessage(MOVE_INPUT_ERROR, reason => errors.push(reason));
  a.send(MOVE_INPUT, intent(a, { seq: 2, melee: true, moveX: 1, dash: true }));
  await expect.poll(() => errors).toContain("not_playing");
  await expect.poll(() => b.state.phase).toBe("Results");
  await expect.poll(() => a.state.phase).toBe("Results");
  expect(room.state.projectiles.size).toBe(0);
  expect(b.state.projectiles.size).toBe(0);
  room.advance(end + 20);
  a.send(MOVE_INPUT, intent(a, { seq: 3, shoot: true }));
  await expect.poll(() => errors).toHaveLength(2);
  expect(errors).toEqual(["not_playing", "not_playing"]);
  expect({ tick: room.state.tick, x: target.x, y: target.y, hp: target.hp, scoreHalf: shooter.scoreHalf }).toEqual(frozen);
  expect(shooter.kills).toBe(0);
  expect(target.deaths).toBe(0);
  expect(target.dashTicks).toBe(0);
  expect(rows(a.state).every(row => row.scoreHalf === 0 && row.winner)).toBe(true);
});

test("RESULT-003 exactly 30 seconds alone is not abnormal end; beyond grace ends without a winner", async () => {
  const { room, clients: [a, b], start } = await setup();
  const player = room.state.members.get(a.sessionId)!;
  Object.assign(player, { kills: 2, scoreHalf: 4 });
  await b.leave(false);
  await expect.poll(() => room.state.members.size).toBe(1);
  room.advance(start + INSUFFICIENT_PLAYERS_MS);
  expect(room.state.phase).toBe("Playing");
  room.advance(start + INSUFFICIENT_PLAYERS_MS + 1);
  await expect.poll(() => a.state.phase).toBe("Results");
  expect(a.state.resultReason).toBe("insufficient_players");
  expect(rows(a.state)).toEqual([{ playerId: a.sessionId, nickname: "A", rank: 1, kills: 2, deaths: 0, scoreHalf: 4, winner: false }]);
});

test("RESULT-004 earlier single-player deadline wins if the server skips past both deadlines", async () => {
  const { room, clients: [a, b], end } = await setup();
  await b.leave();
  await expect.poll(() => room.state.members.size).toBe(1);
  room.advance(end + 1000);
  await expect.poll(() => a.state.phase).toBe("Results");
  expect(a.state.resultReason).toBe("insufficient_players");
  expect(rows(a.state).every(row => !row.winner)).toBe(true);
});

test("RESULT-005 server timer ends an idle match through real websocket without client requests", async () => {
  const { room, clients: [a, b], end } = await setup();
  room.advance(end - 150);
  room.enableRealClock();
  for (const client of [a, b]) await expect.poll(() => client.state.phase).toBe("Results");
  expect(a.state.resultReason).toBe("time_limit");
  expect(rows(a.state)).toEqual(rows(b.state));
  expect(a.state.serverTime).toBe(a.state.endsAt);
});

test("RESULT-006 at time limit a departure cannot remove a contestant from the frozen result", async () => {
  const { room, clients: [a, b], end } = await setup();
  room.setTime(end);
  await b.leave();
  await expect.poll(() => a.state.phase).toBe("Results");
  expect(a.state.resultReason).toBe("time_limit");
  expect(rows(a.state).map(row => row.playerId)).toEqual([a.sessionId, b.sessionId]);
  expect(rows(a.state).every(row => row.winner)).toBe(true);
});

test("RESULT-007 single player within grace at time limit still uses ordinary score ranking", async () => {
  const { room, clients: [a, b], end } = await setup();
  room.advance(end - 1000);
  await b.leave();
  await expect.poll(() => room.state.members.size).toBe(1);
  room.advance(end);
  await expect.poll(() => a.state.phase).toBe("Results");
  expect(a.state.resultReason).toBe("time_limit");
  expect(rows(a.state)).toHaveLength(1);
  expect(rows(a.state)[0].winner).toBe(true);
});
