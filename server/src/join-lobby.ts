import { createAuthContext, createEndpoint, matchMaker } from "@colyseus/core";
import { LOBBY_JOIN_PATH, RoomError, normalizeNickname, normalizeRoomCode } from "@rulebreak/shared";
import { LobbyRoom } from "./lobby-room.ts";

export const joinLobby = createEndpoint(LOBBY_JOIN_PATH, { method: "POST" }, async (ctx) => {
  const roomCode = normalizeRoomCode(ctx.body?.roomCode);
  if (!roomCode) throw ctx.error(RoomError.invalidCode, { message: "Invalid room code" });
  const nickname = normalizeNickname(ctx.body?.nickname);
  if (!nickname) throw ctx.error(RoomError.invalidNickname, { message: "Invalid nickname" });

  const availableLobby = () => {
    const room = matchMaker.getLocalRoomById(roomCode);
    if (!(room instanceof LobbyRoom)) {
      throw ctx.error(RoomError.notFound, { message: "Room not found or expired" });
    }
    if (room.hasReachedMaxClients()) {
      throw ctx.error(RoomError.full, { message: "Room is full" });
    }
    if (room.locked || room.state.phase !== "Lobby") throw ctx.error(RoomError.locked, { message: "Room is locked" });
  };

  availableLobby();
  try {
    return await matchMaker.joinById(roomCode, { nickname }, createAuthContext({
      headers: ctx.request?.headers ?? new Headers(),
      req: ctx.request,
    }));
  } catch (error) {
    // The room may fill up or dispose while Colyseus reserves the seat.
    availableLobby();
    throw error;
  }
});
