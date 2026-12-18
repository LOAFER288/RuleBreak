import { INPUT_HZ, type MoveInput } from "@rulebreak/shared";

const movementKeys = new Set(["KeyW", "KeyA", "KeyS", "KeyD"]);

export function bindMovement(element: HTMLElement, send: (input: Omit<MoveInput, "matchId">) => void) {
  const controller = new AbortController();
  const options = { signal: controller.signal };
  const held = new Set<string>();
  let seq = 0;
  let moveX: MoveInput["moveX"] = 0;
  let moveY: MoveInput["moveY"] = 0;

  function transmit() {
    send({ seq: ++seq, moveX, moveY });
  }

  function updateDirection() {
    const x = Number(held.has("KeyD")) - Number(held.has("KeyA"));
    const y = Number(held.has("KeyS")) - Number(held.has("KeyW"));
    if (x === moveX && y === moveY) return;
    moveX = x as MoveInput["moveX"];
    moveY = y as MoveInput["moveY"];
    transmit();
  }

  function release() {
    held.clear();
    updateDirection();
  }

  try {
    element.addEventListener("keydown", (event) => {
      if (!movementKeys.has(event.code) || event.ctrlKey || event.altKey || event.metaKey) return;
      event.preventDefault();
      held.add(event.code);
      updateDirection();
    }, options);
    element.addEventListener("keyup", (event) => {
      if (!movementKeys.has(event.code)) return;
      event.preventDefault();
      held.delete(event.code);
      updateDirection();
    }, options);
    element.addEventListener("blur", release, options);
    window.addEventListener("blur", release, options);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) release();
    }, options);

    const heartbeat = window.setInterval(() => {
      if (moveX || moveY) transmit();
    }, 1000 / INPUT_HZ);
    return () => {
      controller.abort();
      window.clearInterval(heartbeat);
    };
  } catch (error) {
    controller.abort();
    throw error;
  }
}
