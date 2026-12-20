import { randomInt, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Room, ServerError, type Client } from "@colyseus/core";
import { schema, t } from "@colyseus/schema";
import {
  COMBAT_EVENTS, MAX_HP, MAX_PLAYERS, MOVE_INPUT, MOVE_INPUT_ERROR, ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH,
  MATCH_COUNTDOWN_MS, MATCH_DURATION_MS, INSUFFICIENT_PLAYERS_MS, MATCH_ERROR, READY, START,
  type MatchPhase, type MatchEndReason,
  SIMULATION_HZ, SPAWN_POINTS, SPAWN_PROTECTION_TICKS, STATE_SYNC_HZ, RoomError, isMoveInput, normalizeNickname,
  type CombatEvent, type CombatEventBatch, type LobbyState, type MoveInput, type Position, unitDirection,
} from "@rulebreak/shared";
import { Combat } from "./combat.ts";
import { startDash, stepPlayer } from "./movement.ts";
import { LifeFrame, respawn } from "./life.ts";
import { rankPlayers } from "./match-results.ts";

const Member = schema({
  nickname: t.string(),
  connected: t.boolean().default(true),
  ready: t.boolean().default(false),
  slot: t.uint8(),
  rank: t.uint8().default(0),
  x: t.float32(),
  y: t.float32(),
  moveX: t.int8().default(0),
  moveY: t.int8().default(0),
  aimX: t.float32().default(1),
  aimY: t.float32().default(0),
  dashTicks: t.uint8().default(0),
  dashCooldownTicks: t.uint16().default(0),
  shootCooldownTicks: t.uint8().default(0),
  meleeCooldownTicks: t.uint8().default(0),
  defenseTicks: t.uint16().default(0),
  defenseAimX: t.float32().default(1),
  defenseAimY: t.float32().default(0),
  hp: t.float32().default(MAX_HP),
  maxHp: t.float32().default(MAX_HP),
  alive: t.boolean().default(true),
  respawnAtTick: t.uint32().default(0),
  protectionUntilTick: t.uint32().default(0),
  kills: t.uint32().default(0),
  deaths: t.uint32().default(0),
  scoreHalf: t.uint32().default(0),
});

const Projectile = schema({
  x: t.float32(), y: t.float32(), ownerId: t.string(),
  aimX: t.float32(), aimY: t.float32(), reflections: t.uint16(),
});

const Result = schema({
  playerId: t.string(), nickname: t.string(), rank: t.uint8(),
  kills: t.uint32(), deaths: t.uint32(), scoreHalf: t.uint32(), winner: t.boolean(),
});

const State = schema({
  roomCode: t.string(),
  hostId: t.string().default(""),
  phase: t.string<MatchPhase>().default("Lobby"),
  matchId: t.string().default(""),
  serverTime: t.float64().default(0),
  startsAt: t.float64().default(0),
  endsAt: t.float64().default(0),
  endedAt: t.float64().default(0),
  resultReason: t.string<MatchEndReason | "">().default(""),
  results: t.array(Result),
  tick: t.uint32().default(0),
  members: t.map(Member),
  projectiles: t.map(Projectile),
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
  // Only a process-local test subclass may opt into the legacy simulation.
  protected readonly testCombatInLobby: boolean = false;
  // Configuration is process-local only; room creation messages cannot set it.
  protected readonly matchDurationMs: number = MATCH_DURATION_MS;
  protected readonly insufficientPlayersMs: number = INSUFFICIENT_PLAYERS_MS;
  protected monotonicNow() { return performance.now(); }
  private singlePlayerSince: number | undefined;
  private readonly latestInput = new Map<string, MoveInput & { receivedAt: number }>();

  private readonly pendingDash = new Map<string, MoveInput & { receivedAt: number }>();
  private readonly dashDirections = new Map<string, Position>();
  private readonly combat = new Combat({
    set: (id, state) => {
      const existing = this.state.projectiles.get(id);
      if (existing) {
        existing.x = state.x;
        existing.y = state.y;
        existing.ownerId = state.ownerId;
        existing.aimX = state.aimX;
        existing.aimY = state.aimY;
        existing.reflections = state.reflections;
      } else {
        this.state.projectiles.set(id, new Projectile(state));
      }
    },
    delete: (id) => this.state.projectiles.delete(id),
    clear: () => this.state.projectiles.clear(),
  });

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
    this.onMessage(READY, (client, payload: unknown) => this.receiveReady(client, payload));
    this.onMessage(START, (client, payload: unknown) => this.receiveStart(client, payload));
    this.setFixedTimestep(() => this.stepSimulation(), SIMULATION_HZ);
  }

  onJoin(client: Client, options: { nickname?: unknown }) {
    // A previously reserved seat may connect after the room was locked.
    if (this.state.phase !== "Lobby") throw new ServerError(RoomError.locked, "Match already started");
    const nickname = requireNickname(options?.nickname);
    const id = client.sessionId;
    const occupiedSlots = new Set(Array.from(this.state.members.values(), (member) => member.slot));
    const slot = SPAWN_POINTS.findIndex((_, index) => !occupiedSlots.has(index));
    if (slot === -1) throw new ServerError(RoomError.full, "Room is full");
    const { x, y } = SPAWN_POINTS[slot];
    this.state.members.set(id, new Member({ nickname, slot, x, y,
      protectionUntilTick: this.state.tick + 1 + SPAWN_PROTECTION_TICKS }));
    if (!this.state.hostId) this.state.hostId = id;
  }

  async onLeave(client: Client) {
    const id = client.sessionId;
    const now = performance.timeOrigin + this.monotonicNow();
    // A departure at/after cutoff must not change the already-final standings.
    this.settleIfDue(now);
    this.latestInput.delete(id);
    this.pendingDash.delete(id);
    this.dashDirections.delete(id);
    this.combat.removePlayer(id);
    if (!this.state.members.delete(id)) return;
    if (this.state.hostId === id) {
      this.state.hostId = this.state.members.keys().next().value ?? "";
    }
    if (this.state.phase === "Countdown") this.cancelCountdown();
    if (this.state.phase === "Playing") {
      this.updateSinglePlayerSince(now);
      this.updateRanks();
    }
    // Colyseus disposes an empty room after onLeave returns and pending seats are released.
    if (this.state.members.size === 0) await delay(emptyRoomGraceMs);
  }

  onDispose() {
    this.latestInput.clear();
    this.pendingDash.clear();
    this.dashDirections.clear();
    this.combat.clear();
    activeCodes.delete(this.roomId);
  }

  private receiveInput(client: Client, payload: unknown) {
    const id = client.sessionId;
    if (!this.state.members.has(id)) return;
    const receivedAt = this.monotonicNow();
    this.settleIfDue(performance.timeOrigin + receivedAt);
    if (!this.canSimulate()) {
      client.send(MOVE_INPUT_ERROR, "not_playing");
      return;
    }
    if (!isMoveInput(payload) || payload.matchId !== this.state.matchId) {
      client.send(MOVE_INPUT_ERROR, "invalid_input");
      return;
    }
    if (payload.seq <= (this.latestInput.get(id)?.seq ?? 0)) {
      client.send(MOVE_INPUT_ERROR, "stale_input");
      return;
    }
    const member = this.state.members.get(id)!;
    const previous = this.latestInput.get(id);
    if (!member.alive) {
      this.latestInput.set(id, { ...payload, receivedAt: -Infinity });
      return;
    }
    if (payload.dash && !previous?.dash && !member.dashCooldownTicks && !this.pendingDash.has(id)) {
      this.pendingDash.set(id, { ...payload, receivedAt });
    }
    this.combat.receive(id, member, payload, previous, receivedAt);
    this.latestInput.set(id, { ...payload, receivedAt });
  }

  private canSimulate() {
    return this.state.phase === "Playing" || (this.testCombatInLobby && this.state.phase === "Lobby");
  }

  private readyToStart() {
    return this.state.members.size >= 2 &&
      [...this.state.members.values()].every(member => member.connected && member.ready);
  }

  private receiveReady(client: Client, payload: unknown) {
    const member = this.state.members.get(client.sessionId);
    if (!member || typeof payload !== "boolean" ||
        (this.state.phase !== "Lobby" && this.state.phase !== "Countdown")) {
      client.send(MATCH_ERROR, "invalid_ready");
      return;
    }
    member.ready = payload;
    if (this.state.phase === "Countdown" && !this.readyToStart()) this.cancelCountdown();
  }

  private receiveStart(client: Client, payload: unknown) {
    if (client.sessionId !== this.state.hostId || !this.state.members.has(client.sessionId)) {
      client.send(MATCH_ERROR, "not_host");
      return;
    }
    if (payload !== undefined && payload !== null) {
      client.send(MATCH_ERROR, "invalid_start");
      return;
    }
    if (this.state.phase !== "Lobby") {
      client.send(MATCH_ERROR, "already_started");
      return;
    }
    if (!this.readyToStart()) {
      client.send(MATCH_ERROR, "not_ready");
      return;
    }
    const now = performance.timeOrigin + this.monotonicNow();
    this.state.phase = "Countdown";
    this.state.matchId = randomUUID();
    this.state.serverTime = now;
    this.state.startsAt = now + MATCH_COUNTDOWN_MS;
    this.state.endsAt = 0;
    void this.lock();
  }

  private cancelCountdown() {
    this.state.phase = "Lobby";
    this.state.matchId = "";
    this.state.startsAt = this.state.endsAt = 0;
    // A changed roster requires renewed consent from everyone.
    for (const member of this.state.members.values()) member.ready = false;
    void this.unlock();
    this.broadcast(MATCH_ERROR, "countdown_cancelled");
  }

  private beginMatch(now: number) {
    this.latestInput.clear();
    this.pendingDash.clear();
    this.dashDirections.clear();
    this.combat.clear();
    this.state.tick = 0;
    for (const [id, member] of this.state.members) {
      // Reconstruct from schema defaults rather than carrying any per-life fields.
      const { nickname, slot, connected, ready } = member;
      this.state.members.set(id, new Member({ nickname, slot, connected, ready,
        ...SPAWN_POINTS[slot], protectionUntilTick: 1 + SPAWN_PROTECTION_TICKS }));
    }
    this.state.startsAt = now;
    this.state.endsAt = now + this.matchDurationMs;
    this.singlePlayerSince = undefined;
    this.updateRanks();
    this.state.phase = "Playing";
  }

  private updateRanks() {
    for (const row of rankPlayers(this.state.members)) {
      this.state.members.get(row.playerId)!.rank = row.rank;
    }
  }

  private updateSinglePlayerSince(now: number) {
    const online = [...this.state.members.values()].filter(member => member.connected).length;
    if (online === 1) this.singlePlayerSince ??= now;
    else this.singlePlayerSince = undefined;
  }

  private settleIfDue(now: number) {
    if (this.state.phase !== "Playing") return;
    const singleDeadline = this.singlePlayerSince === undefined ? Infinity
      : this.singlePlayerSince + this.insufficientPlayersMs;
    // If the server wakes late and both deadlines passed, honor the earlier one.
    if (now > singleDeadline && singleDeadline < this.state.endsAt) {
      this.finishMatch("insufficient_players", now);
    } else if (now >= this.state.endsAt) {
      this.finishMatch("time_limit", this.state.endsAt);
    }
  }

  private finishMatch(reason: MatchEndReason, endedAt: number) {
    if (this.state.phase !== "Playing") return;
    this.state.phase = "Results";
    this.state.endedAt = endedAt;
    this.state.serverTime = endedAt;
    this.state.resultReason = reason;
    this.latestInput.clear();
    this.pendingDash.clear();
    this.dashDirections.clear();
    this.combat.clear();
    this.singlePlayerSince = undefined;
    for (const member of this.state.members.values()) {
      member.moveX = member.moveY = member.dashTicks = member.defenseTicks = 0;
    }
    // Independent snapshot. Leaving after Results only changes the room roster.
    for (const row of rankPlayers(this.state.members, reason)) this.state.results.push(new Result(row));
  }

  protected stepSimulation() {
    const now = this.monotonicNow();
    if (this.state.phase === "Results") return;
    this.state.serverTime = performance.timeOrigin + now;
    if (this.state.phase === "Countdown") {
      if (!this.readyToStart()) this.cancelCountdown();
      else if (this.state.serverTime >= this.state.startsAt) this.beginMatch(this.state.serverTime);
      return;
    }
    // One simulation step is an atomic batch at its sampled server time. A step
    // at or after the cutoff may not move, respawn, attack or award points.
    this.settleIfDue(this.state.serverTime);
    if (!this.canSimulate()) return;
    const tick = ++this.state.tick;
    const events: CombatEvent[] = [];
    const active = new Map<string, InstanceType<typeof Member>>();
    const members = [...this.state.members].sort(([, a], [, b]) => a.slot - b.slot);
    // Respawn decisions use positions before this step's movement.
    for (const [id, member] of members) {
      if (respawn(member, this.state.members.values(), tick)) {
        events.push({ type: "respawn", playerId: id, position: { x: member.x, y: member.y } });
      }
    }
    for (const [id, member] of this.state.members) {
      if (!member.alive) {
        member.dashCooldownTicks = Math.max(0, member.dashCooldownTicks - 1);
        member.shootCooldownTicks = Math.max(0, member.shootCooldownTicks - 1);
        member.meleeCooldownTicks = Math.max(0, member.meleeCooldownTicks - 1);
        continue;
      }
      active.set(id, member);
      if (member.protectionUntilTick <= tick) member.protectionUntilTick = 0;
      const input = this.latestInput.get(id);
      const fresh = input && now - input.receivedAt < inputTimeoutMs;
      member.moveX = fresh ? input.moveX : 0;
      member.moveY = fresh ? input.moveY : 0;
      if (fresh) {
        const aim = unitDirection(input.aimX, input.aimY);
        member.aimX = aim.x;
        member.aimY = aim.y;
      }
      const request = this.pendingDash.get(id);
      if (request) {
        this.pendingDash.delete(id);
        if (now - request.receivedAt < inputTimeoutMs) {
          const direction = startDash(member, { x: request.moveX, y: request.moveY },
            { x: request.aimX, y: request.aimY });
          if (direction) this.dashDirections.set(id, direction);
        }
      }
      stepPlayer(member, this.dashDirections.get(id));
      if (!member.dashTicks) this.dashDirections.delete(id);
    }
    const battle = this.combat.step(active, now - inputTimeoutMs, new LifeFrame(this.state.members, tick));
    for (const event of battle.events) {
      if (event.type !== "death") continue;
      const member = this.state.members.get(event.targetId)!;
      member.dashTicks = member.moveX = member.moveY = 0;
      this.pendingDash.delete(event.targetId);
      this.dashDirections.delete(event.targetId);
      const input = this.latestInput.get(event.targetId);
      if (input) input.receivedAt = -Infinity;
    }
    events.push(...battle.events);
    if (events.some(event => event.type === "death")) this.updateRanks();
    for (const [id, member] of this.state.members) {
      const defense = this.combat.activeDefense(id);
      member.defenseTicks = defense?.ticks ?? 0;
      if (defense) {
        member.defenseAimX = defense.aim.x;
        member.defenseAimY = defense.aim.y;
      }
    }
    if (events.length) this.broadcast(COMBAT_EVENTS, {
      matchId: this.state.matchId, eventId: tick, timeMs: tick * 1000 / SIMULATION_HZ, events,
    } satisfies CombatEventBatch);
  }
}
