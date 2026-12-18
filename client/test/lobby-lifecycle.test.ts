import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { INPUT_HZ, type LobbyState } from "@rulebreak/shared";

const { create, syncPlayers } = vi.hoisted(() => ({ create: vi.fn(), syncPlayers: vi.fn() }));
vi.mock("@colyseus/sdk", async (importOriginal) => ({
  ...await importOriginal<typeof import("@colyseus/sdk")>(),
  Client: class { create = create; },
}));
vi.mock("../src/arena", () => ({ arena: { syncPlayers } }));

class ElementStub extends EventTarget {
  hidden = false;
  disabled = false;
  textContent = "";
  value = "Tester";
  focus = vi.fn();
  replaceChildren = vi.fn();
  append = vi.fn();
}

const elements = new Map<string, ElementStub>();
function element(selector: string) {
  let stub = elements.get(selector);
  if (!stub) {
    stub = new ElementStub();
    elements.set(selector, stub);
  }
  return stub;
}

function makeRoom(initialState = true) {
  const state: LobbyState = {
    roomCode: "ABCDEF", hostId: "local", phase: "Lobby", matchId: "",
    members: new Map([["local", {
      nickname: "Tester", connected: true, ready: false, slot: 0, x: 160, y: 160, moveX: 0, moveY: 0, aimX: 1, aimY: 0, dashTicks: 0, dashCooldownTicks: 0,
    }]]),
  };
  let onLeave: (code: number) => void;
  let onStateChange: (state: LobbyState) => void;
  return {
    sessionId: "local",
    state: initialState ? state : undefined,
    reconnection: { enabled: true },
    onStateChange: (listener: typeof onStateChange) => { onStateChange = listener; },
    onMessage: vi.fn(),
    onLeave: (listener: typeof onLeave) => { onLeave = listener; },
    leave: vi.fn(async (consented = true) => {
      onLeave?.(consented ? 4000 : 1006);
      return 4000;
    }),
    send: vi.fn(),
    pushState: () => onStateChange(state),
  };
}

const clickCreate = () => element("#create-room").dispatchEvent(new Event("click"));
const pressKey = () => {
  const key = new Event("keydown", { cancelable: true });
  Object.defineProperty(key, "code", { value: "KeyD" });
  element("#game").dispatchEvent(key);
};

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal("document", Object.assign(new EventTarget(), {
    querySelector: element,
    createElement: () => new ElementStub(),
  }));
  vi.stubGlobal("window", Object.assign(new EventTarget(), { setInterval, clearInterval }));
  await import("../src/lobby");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  elements.clear();
});

test("LIFE-001 rolls back a connected room when final initialization fails and allows retries", async () => {
  const failed = makeRoom();
  const next = makeRoom();
  create.mockResolvedValueOnce(failed).mockResolvedValueOnce(next);
  element("#game").focus.mockImplementationOnce(() => { throw new Error("focus failed"); });

  clickCreate();
  await vi.advanceTimersByTimeAsync(0);

  expect(failed.leave).toHaveBeenCalledOnce();
  expect(syncPlayers).toHaveBeenLastCalledWith();
  expect(element("#current-room-code").textContent).toBe("");
  expect(element("#member-count").textContent).toBe("");
  expect(element("#lobby-form").hidden).toBe(false);
  expect(element("#lobby-controls").disabled).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
  pressKey();
  expect(failed.send).not.toHaveBeenCalled();

  clickCreate();
  clickCreate();
  await vi.advanceTimersByTimeAsync(0);
  expect(create).toHaveBeenCalledTimes(2);
  pressKey();
  await vi.advanceTimersByTimeAsync(1000 / INPUT_HZ);
  expect(next.send).toHaveBeenCalledTimes(2);
  expect(failed.send).not.toHaveBeenCalled();
  await next.leave();
  expect(vi.getTimerCount()).toBe(0);
});

test("LIFE-002 rolls back if the first synchronized state fails after connect returns", async () => {
  const failed = makeRoom(false);
  create.mockResolvedValueOnce(failed);
  syncPlayers.mockImplementationOnce(() => { throw new Error("render failed"); });

  clickCreate();
  await vi.advanceTimersByTimeAsync(0);
  expect(element("#room-panel").hidden).toBe(false);
  failed.pushState();
  await vi.advanceTimersByTimeAsync(0);

  expect(failed.leave).toHaveBeenCalledOnce();
  expect(syncPlayers).toHaveBeenLastCalledWith();
  expect(element("#room-panel").hidden).toBe(true);
  expect(element("#room-error").hidden).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

test("LIFE-003 removes partially installed movement listeners when timer setup fails", async () => {
  const failed = makeRoom();
  create.mockResolvedValueOnce(failed);
  vi.spyOn(window, "setInterval").mockImplementationOnce(() => { throw new Error("timer failed"); });

  clickCreate();
  await vi.advanceTimersByTimeAsync(0);

  expect(failed.leave).toHaveBeenCalledOnce();
  pressKey();
  expect(failed.send).not.toHaveBeenCalled();
  expect(element("#lobby-form").hidden).toBe(false);
});
