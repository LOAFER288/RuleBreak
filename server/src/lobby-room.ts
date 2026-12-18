import { randomInt } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Room, ServerError, type Client } from "@colyseus/core";
import { schema, t } from "@colyseus/schema";
import {
  MAX_PLAYERS, ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH, RoomError, normalizeNickname,
  type LobbyState,
} from "@rulebreak/shared";

const Member = schema({
  nickname: t.string(),
  connected: t.boolean().default(true),
  ready: t.boolean().default(false),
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

  static override async onAuth(_token: string, options: { nickname?: unknown } | null) {
    return { nickname: requireNickname(options?.nickname) };
  }

  async onCreate(options: { nickname?: unknown }) {
    requireNickname(options?.nickname);
    this.roomId = allocateCode();
    this.state = new State({ roomCode: this.roomId }) satisfies LobbyState;
    await this.setPrivate();
  }

  onJoin(client: Client, options: { nickname?: unknown }) {
    const nickname = requireNickname(options?.nickname);
    const id = client.sessionId;
    this.state.members.set(id, new Member({ nickname }));
    if (!this.state.hostId) this.state.hostId = id;
  }

  async onLeave(client: Client) {
    const id = client.sessionId;
    if (!this.state.members.delete(id)) return;
    if (this.state.hostId === id) {
      this.state.hostId = this.state.members.keys().next().value ?? "";
    }
    // Colyseus disposes an empty room after onLeave returns and pending seats are released.
    if (this.state.members.size === 0) await delay(emptyRoomGraceMs);
  }

  onDispose() {
    activeCodes.delete(this.roomId);
  }
}
