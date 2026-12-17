import { PROJECT_NAME } from "@rulebreak/shared";
import { createGameServer } from "./game-server.ts";

const host = "127.0.0.1";
const port = 2567;
const { server } = createGameServer();

await server.listen(port, host);
console.log(`${PROJECT_NAME} server ready at http://${host}:${port}/health`);
