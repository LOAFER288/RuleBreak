import type { Position } from "./arena.js";
import type { CombatCooldowns, LifeState, MeleeDefenseState, ProjectileState } from "./combat.js";

export const LOBBY_ROOM = "lobby";
export const LOBBY_JOIN_PATH = "/rooms/join";
export const MAX_PLAYERS = 8;
export const MATCH_COUNTDOWN_MS = 3000;
export const READY = "ready";
export const START = "start";
export const MATCH_ERROR = "match-error";
export type MatchPhase = "Lobby" | "Countdown" | "Playing" | "Results";
export const MAX_NICKNAME_LENGTH = 16;
export const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const ROOM_CODE_LENGTH = 6;

export const RoomError = {
  invalidNickname: 400,
  notFound: 404,
  full: 409,
  invalidCode: 422,
  locked: 423,
} as const;

export interface LobbyMember extends Position, CombatCooldowns, MeleeDefenseState, LifeState {
  nickname: string;
  connected: boolean;
  ready: boolean;
  slot: number;
  moveX: number;
  moveY: number;
  aimX: number;
  aimY: number;
  dashTicks: number;
  dashCooldownTicks: number;
}

export interface LobbyState {
  roomCode: string;
  hostId: string;
  phase: MatchPhase;
  matchId: string;
  serverTime: number;
  startsAt: number;
  endsAt: number;
  tick: number;
  members: ReadonlyMap<string, LobbyMember>;
  projectiles: ReadonlyMap<string, ProjectileState>;
}

const roomCodePattern = new RegExp(`^[${ROOM_CODE_ALPHABET}]{${ROOM_CODE_LENGTH}}$`, "i");

export function normalizeRoomCode(value: unknown) {
  if (typeof value !== "string") return undefined;
  const code = value.trim();
  return roomCodePattern.test(code) ? code.toUpperCase() : undefined;
}

export function normalizeNickname(value: unknown) {
  if (typeof value !== "string" || /\p{Cc}|\p{Bidi_Control}/u.test(value)) return undefined;
  const nickname = value.trim();
  return nickname && [...nickname].length <= MAX_NICKNAME_LENGTH ? nickname : undefined;
}
