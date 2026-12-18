import { createEndpoint, createRouter, defineRoom, defineServer } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { LOBBY_ROOM, PROJECT_NAME } from "@rulebreak/shared";
import { joinLobby } from "./join-lobby.ts";
import { LobbyRoom } from "./lobby-room.ts";

export function createGameServer(gracefullyShutdown = true) {
  const transport = new WebSocketTransport();
  const server = defineServer({
    transport,
    gracefullyShutdown,
    greet: false,
    rooms: { [LOBBY_ROOM]: defineRoom(LobbyRoom) },
    routes: createRouter({
      joinLobby,
      health: createEndpoint("/health", { method: "GET" }, async () => ({
        status: "ok",
        project: PROJECT_NAME,
      })),
    }),
  });

  return { server, transport };
}
