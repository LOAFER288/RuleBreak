import { createEndpoint, createRouter, defineServer } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { PROJECT_NAME } from "@rulebreak/shared";

export function createGameServer(gracefullyShutdown = true) {
  const transport = new WebSocketTransport();
  const server = defineServer({
    transport,
    gracefullyShutdown,
    greet: false,
    rooms: {},
    routes: createRouter({
      health: createEndpoint("/health", { method: "GET" }, async () => ({
        status: "ok",
        project: PROJECT_NAME,
      })),
    }),
  });

  return { server, transport };
}
