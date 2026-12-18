import { ARENA_HEIGHT, ARENA_WIDTH, INPUT_HZ, unitDirection, type MoveInput, type Position } from "@rulebreak/shared";

const movementKeys = new Set(["KeyW", "KeyA", "KeyS", "KeyD"]);

export function bindMovement(
  element: HTMLElement,
  send: (input: Omit<MoveInput, "matchId">) => void,
  ownPosition: () => Position | undefined,
) {
  const controller = new AbortController();
  const options = { signal: controller.signal };
  const held = new Set<string>();
  const buttons = new Set<number>();
  let seq = 0;
  let moveX: MoveInput["moveX"] = 0;
  let moveY: MoveInput["moveY"] = 0;
  let aim = { x: 1, y: 0 };
  let pointer: Position | undefined;

  function updateAim() {
    if (!pointer) return false;
    const canvas = element.querySelector("canvas");
    const position = ownPosition();
    if (!canvas || !position) return false;
    const bounds = canvas.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return false;
    const direction = unitDirection(
      (pointer.x - bounds.left) * ARENA_WIDTH / bounds.width - position.x,
      (pointer.y - bounds.top) * ARENA_HEIGHT / bounds.height - position.y,
    );
    if ((!direction.x && !direction.y) || Math.hypot(direction.x - aim.x, direction.y - aim.y) < 0.0001) return false;
    aim = direction;
    return true;
  }

  function transmit() {
    updateAim();
    send({ seq: ++seq, moveX, moveY, aimX: aim.x, aimY: aim.y, dash: held.has("Space"),
      shoot: buttons.has(0), melee: buttons.has(2) });
  }

  function updateDirection(force = false) {
    const x = Number(held.has("KeyD")) - Number(held.has("KeyA"));
    const y = Number(held.has("KeyS")) - Number(held.has("KeyW"));
    if (!force && x === moveX && y === moveY) return;
    moveX = x as MoveInput["moveX"];
    moveY = y as MoveInput["moveY"];
    transmit();
  }

  function release() {
    const actionHeld = held.has("Space") || buttons.size > 0;
    held.clear();
    buttons.clear();
    pointer = undefined;
    updateDirection(actionHeld);
  }

  try {
    element.addEventListener("keydown", (event) => {
      if ((!movementKeys.has(event.code) && event.code !== "Space") || event.ctrlKey || event.altKey || event.metaKey) return;
      event.preventDefault();
      if (held.has(event.code) || event.repeat) return;
      held.add(event.code);
      updateDirection(event.code === "Space");
    }, options);
    element.addEventListener("keyup", (event) => {
      if (!movementKeys.has(event.code) && event.code !== "Space") return;
      event.preventDefault();
      if (!held.delete(event.code)) return;
      updateDirection(event.code === "Space");
    }, options);
    element.addEventListener("pointermove", (event) => {
      pointer = { x: event.clientX, y: event.clientY };
    }, options);
    element.addEventListener("mousedown", (event) => {
      if ((event.button !== 0 && event.button !== 2) || event.target !== element.querySelector("canvas")
        || !ownPosition() || buttons.has(event.button)) return;
      event.preventDefault();
      element.focus({ preventScroll: true });
      pointer = { x: event.clientX, y: event.clientY };
      buttons.add(event.button);
      transmit();
    }, options);
    window.addEventListener("mouseup", (event) => {
      if (buttons.delete(event.button)) transmit();
    }, options);
    element.addEventListener("contextmenu", (event) => {
      if (event.target === element.querySelector("canvas")) event.preventDefault();
    }, options);
    element.addEventListener("blur", release, options);
    window.addEventListener("blur", release, options);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) release();
    }, options);

    const heartbeat = window.setInterval(() => {
      const aimChanged = updateAim();
      if (moveX || moveY || held.has("Space") || aimChanged) transmit();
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
