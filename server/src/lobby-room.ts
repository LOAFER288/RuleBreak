import { randomInt } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Room, ServerError, type Client } from "@colyseus/core";
import { schema, t } from "@colyseus/schema";
import {
  MAX_PLAYERS, MOVE_INPUT, MOVE_INPUT_ERROR, ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH,
  SIMULATION_HZ, SPAWN_POINTS, STATE_SYNC_HZ, RoomError, isMoveInput, normalizeNickname,
  type LobbyState, type MoveInput,
} from "@rulebreak/shared";
import { movePlayer } from "./movement.ts";

const Member = schema({
  nickname: t.string(),
  connected: t.boolean().default(true),
  ready: t.boolean().default(false),
  slot: t.uint8(),
  x: t.float32(),
  y: t.float32(),
  moveX: t.int8().default(0),
  moveY: t.int8().default(0),
});

const State = schema({
  roomCode: t.string(),
  hostId: t.string().default(""),
  phase: t.string<"Lobby">().default("Lobby"),
  matchId: t.string().default(""),
  members: t.map(Member),
});

const activeCodes = new Set<string>();
const emptyRoomGraceMs = 1000;
const inputTimeoutMs = 250;

function allocateCode() {
  let code: string;
  do {
    code = Array.from({ length: ROOM_CODE_LENGTH }, () =>
      ROOM_CODE_ALPHABET[randomInt(ROOM_CODE_ALPHABET.length)],
    ).join("");
  } while (activeCodes.has(code));
  activeCodes.add(code);
  return code;
}

function requireNickname(value: unknown) {
  const nickname = normalizeNickname(value);
  if (!nickname) throw new ServerError(RoomError.invalidNickname, "Invalid nickname");
  return nickname;
}

export class LobbyRoom extends Room<{ state: InstanceType<typeof State> }> {
  maxClients = MAX_PLAYERS;
  maxMessagesPerSecond = 120;
  private readonly latestInput = new Map<string, MoveInput & { receivedAt: number }>();

  static override async onAuth(_token: string, options: { nickname?: unknown } | null) {
    return { nickname: requireNickname(options?.nickname) };
  }

  async onCreate(options: { nickname?: unknown }) {
    requireNickname(options?.nickname);
    this.roomId = allocateCode();
    this.state = new State({ roomCode: this.roomId }) satisfies LobbyState;
    await this.setPrivate();
    this.patchRate = 1000 / STATE_SYNC_HZ;
    this.onMessage(MOVE_INPUT, (client, payload: unknown) => this.receiveInput(client, payload));
    this.setFixedTimestep(({ dt }) => this.stepMovement(dt), SIMULATION_HZ);
  }

  onJoin(client: Client, options: { nickname?: unknown }) {
    const nickname = requireNickname(options?.nickname);
    const id = client.sessionId;
    const occupiedSlots = new Set(Array.from(this.state.members.values(), (member) => member.slot));
    const slot = SPAWN_POINTS.findIndex((_, index) => !occupiedSlots.has(index));
    if (slot === -1) throw new ServerError(RoomError.full, "Room is full");
    const { x, y } = SPAWN_POINTS[slot];
    this.state.members.set(id, new Member({ nickname, slot, x, y }));
    if (!this.state.hostId) this.state.hostId = id;
  }

  async onLeave(client: Client) {
    const id = client.sessionId;
    this.latestInput.delete(id);
    if (!this.state.members.delete(id)) return;
    if (this.state.hostId === id) {
      this.state.hostId = this.state.members.keys().next().value ?? "";
    }
    // Colyseus disposes an empty room after onLeave returns and pending seats are released.
    if (this.state.members.size === 0) await delay(emptyRoomGraceMs);
  }

  onDispose() {
    this.latestInput.clear();
    activeCodes.delete(this.roomId);
  }

  private receiveInput(client: Client, payload: unknown) {
    const id = client.sessionId;
    if (!this.state.members.has(id) || this.state.phase !== "Lobby") return;
    if (!isMoveInput(payload) || payload.matchId !== this.state.matchId) {
      client.send(MOVE_INPUT_ERROR, "invalid_input");
      return;
    }
    if (payload.seq <= (this.latestInput.get(id)?.seq ?? 0)) {
      client.send(MOVE_INPUT_ERROR, "stale_input");
      return;
    }
    this.latestInput.set(id, { ...payload, receivedAt: performance.now() });
  }

  private stepMovement(seconds: number) {
    const now = performance.now();
    for (const [id, member] of this.state.members) {
      const input = this.latestInput.get(id);
      const fresh = input && now - input.receivedAt < inputTimeoutMs;
      member.moveX = fresh ? input.moveX : 0;
      member.moveY = fresh ? input.moveY : 0;
      movePlayer(member, member.moveX, member.moveY, seconds);
    }
  }
}
