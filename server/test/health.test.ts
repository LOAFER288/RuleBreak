import { expect, test } from "vitest";
import { createGameServer } from "../src/game-server";

test("serves a health response with the shared project name", async () => {
  const { server, transport } = createGameServer(false);

  try {
    await server.listen(0, "127.0.0.1");
    const address = transport.server?.address();
    if (!address || typeof address === "string") {
      throw new Error("Colyseus did not bind to a TCP port");
    }

    const response = await fetch(`http://127.0.0.1:${address.port}/health`);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      status: "ok",
      project: "RuleBreak",
    });
  } finally {
    await server.gracefullyShutdown(false);
  }
});
