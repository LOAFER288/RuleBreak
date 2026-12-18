import { Client, type Room, type SeatReservation } from "@colyseus/sdk";
import { matchMaker } from "@colyseus/core";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import {
  LOBBY_JOIN_PATH, LOBBY_ROOM, MAX_PLAYERS, RoomError, normalizeRoomCode, type LobbyState,
} from "@rulebreak/shared";
import { createGameServer } from "../../server/src/game-server";

type Lobby = Room<unknown, LobbyState>;
const { server, transport } = createGameServer(false);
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
