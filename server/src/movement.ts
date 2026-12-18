import { ARENA_HEIGHT, ARENA_WIDTH, MOVE_SPEED, PLAYER_RADIUS, type Position } from "@rulebreak/shared";

function clampCenter(value: number, size: number) {
  return Math.max(PLAYER_RADIUS, Math.min(size - PLAYER_RADIUS, value));
}

export function movePlayer(position: Position, moveX: number, moveY: number, seconds: number) {
  if (moveX === 0 && moveY === 0) return;
  const distance = MOVE_SPEED * seconds / Math.hypot(moveX, moveY);
  position.x = clampCenter(position.x + moveX * distance, ARENA_WIDTH);
  position.y = clampCenter(position.y + moveY * distance, ARENA_HEIGHT);
}
