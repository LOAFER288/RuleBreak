import { expect, test } from "vitest";
import { ARENA_HEIGHT, ARENA_WIDTH, MOVE_SPEED, PLAYER_RADIUS, SIMULATION_HZ } from "@rulebreak/shared";
import { movePlayer } from "../src/movement";

test("MOVE-002 cardinal and diagonal inputs cover the same distance in one second", () => {
  const straight = { x: 300, y: 300 };
  const diagonal = { ...straight };

  for (let tick = 0; tick < SIMULATION_HZ; tick++) {
    movePlayer(straight, 1, 0, 1 / SIMULATION_HZ);
    movePlayer(diagonal, 1, 1, 1 / SIMULATION_HZ);
  }

  expect(straight.x - 300).toBeCloseTo(MOVE_SPEED);
  expect(straight.y).toBe(300);
  expect(Math.hypot(diagonal.x - 300, diagonal.y - 300)).toBeCloseTo(MOVE_SPEED);
  expect(diagonal.x - 300).toBeCloseTo(diagonal.y - 300);
});

test("MOVE-004 clamps the entire player circle inside all four boundaries", () => {
  const topLeft = { x: PLAYER_RADIUS + 1, y: PLAYER_RADIUS + 1 };
  const bottomRight = { x: ARENA_WIDTH - PLAYER_RADIUS - 1, y: ARENA_HEIGHT - PLAYER_RADIUS - 1 };

  movePlayer(topLeft, -1, -1, 1 / SIMULATION_HZ);
  movePlayer(bottomRight, 1, 1, 1 / SIMULATION_HZ);

  expect(topLeft).toEqual({ x: PLAYER_RADIUS, y: PLAYER_RADIUS });
  expect(bottomRight).toEqual({ x: ARENA_WIDTH - PLAYER_RADIUS, y: ARENA_HEIGHT - PLAYER_RADIUS });
});
