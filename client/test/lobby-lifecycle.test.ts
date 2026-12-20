import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { COMBAT_EVENTS, INPUT_HZ, READY, START, MOVE_INPUT, type CombatEventBatch, type LobbyState } from "@rulebreak/shared";

const { create, syncPlayers, showCombat } = vi.hoisted(() => ({
  create: vi.fn(), syncPlayers: vi.fn(), showCombat: vi.fn(),
}));
vi.mock("@colyseus/sdk", async (importOriginal) => ({
  ...await importOriginal<typeof import("@colyseus/sdk")>(),
  Client: class { create = create; },
}));
vi.mock("../src/arena", () => ({ arena: { syncPlayers, syncProjectiles: vi.fn(), showCombat } }));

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
    roomCode: "ABCDEF", hostId: "local", phase: "Playing", matchId: "test-match", tick: 0,
    serverTime: 0, startsAt: 0, endsAt: 360_000, endedAt: 0, resultReason: "", results: [],
    projectiles: new Map(),
    members: new Map([["local", {
      nickname: "Tester", connected: true, ready: false, slot: 0, rank: 1, x: 160, y: 160, moveX: 0, moveY: 0, aimX: 1, aimY: 0, dashTicks: 0, dashCooldownTicks: 0,
      shootCooldownTicks: 0, meleeCooldownTicks: 0,
      defenseTicks: 0, defenseAimX: 1, defenseAimY: 0,
      hp: 100, maxHp: 100, alive: true, respawnAtTick: 0, protectionUntilTick: 0, kills: 0, deaths: 0, scoreHalf: 0,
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

test("FIGHT-013 plays only fresh combat batches for the active connection", async () => {
  const first = makeRoom();
  const next = makeRoom();
  create.mockResolvedValueOnce(first).mockResolvedValueOnce(next);
  clickCreate();
  await vi.advanceTimersByTimeAsync(0);
  const handler = (target: typeof first) =>
    target.onMessage.mock.calls.find(([name]) => name === COMBAT_EVENTS)?.[1];
  const batch: CombatEventBatch = { eventId: 7, timeMs: 140, matchId: "test-match", events: [
    { type: "attack", kind: "shoot", attackerId: "local", origin: { x: 160, y: 160 }, aim: { x: 1, y: 0 } },
  ] };
  const receive = handler(first);
  receive(batch);
  receive(batch);
  receive({ ...batch, eventId: 6 });
  receive({ ...batch, eventId: 8, matchId: "old" });
  expect(showCombat).toHaveBeenCalledExactlyOnceWith(batch.events);
  await first.leave();
  receive({ ...batch, eventId: 8 });
  expect(showCombat).toHaveBeenCalledOnce();
  clickCreate();
  await vi.advanceTimersByTimeAsync(0);
  handler(next)({ ...batch, eventId: 1 });
  expect(showCombat).toHaveBeenCalledTimes(2);
  await next.leave();
});

test("MATCH-UI-001 gates controls and resets held input at the Playing transition", async () => {
  const next = makeRoom();
  const state = next.state!;
  state.phase = "Lobby";
  state.matchId = "";
  create.mockResolvedValueOnce(next);
  clickCreate();
  await vi.advanceTimersByTimeAsync(0);
  expect(element("#start-match").disabled).toBe(true);
  element("#ready-player").dispatchEvent(new Event("click"));
  expect(next.send).toHaveBeenLastCalledWith(READY, true);
  pressKey();
  expect(next.send.mock.calls.filter(([name]) => name === MOVE_INPUT)).toEqual([]);
  const own = state.members.get("local")!;
  own.ready = true;
  (state.members as Map<string, typeof own>).set("guest", { ...own, slot: 1 });
  next.pushState();
  expect(element("#start-match").disabled).toBe(false);
  element("#start-match").dispatchEvent(new Event("click"));
  expect(next.send).toHaveBeenLastCalledWith(START);
  state.phase = "Countdown";
  state.matchId = "new-match";
  state.startsAt = 3000;
  next.pushState();
  expect(element("#match-status").textContent).toContain("3");
  expect(element("#start-match").disabled).toBe(true);
  state.serverTime = 2050;
  next.pushState();
  expect(element("#match-status").textContent).toContain("1");
  state.phase = "Playing";
  next.pushState();
  await vi.advanceTimersByTimeAsync(1000 / INPUT_HZ);
  expect(next.send.mock.calls.filter(([name]) => name === MOVE_INPUT)).toEqual([]);
  pressKey();
  expect(next.send).toHaveBeenLastCalledWith(MOVE_INPUT, expect.objectContaining({ matchId: "new-match", seq: 1, moveX: 1 }));
  await next.leave();
  expect(vi.getTimerCount()).toBe(0);
});

test("RESULT-UI-001 renders the authority clock, rank, frozen results and disposes controls", async () => {
  const next = makeRoom();
  const state = next.state!;
  state.serverTime = 60_001;
  create.mockResolvedValueOnce(next);
  clickCreate();
  await vi.advanceTimersByTimeAsync(0);
  expect(element("#match-status").textContent).toBe("剩余 05:00");
  expect(element("#life-rank").textContent).toBe("当前排名：第 1 名");
  pressKey();
  expect(next.send).toHaveBeenCalled();
  state.phase = "Results";
  state.resultReason = "time_limit";
  state.endedAt = state.endsAt;
  state.results = [
    { playerId: "local", nickname: "Tester", rank: 1, kills: 1, deaths: 0, scoreHalf: 2, winner: true },
    { playerId: "guest", nickname: "Guest", rank: 1, kills: 1, deaths: 3, scoreHalf: 2, winner: true },
  ];
  next.pushState();
  expect(element("#results-panel").hidden).toBe(false);
  expect(element("#game").hidden).toBe(true);
  expect(element("#result-winners").textContent).toBe("并列获胜：Tester、Guest");
  expect(element("#result-reason").textContent).toBe("结束原因：比赛时间到");
  expect(element("#result-rows").replaceChildren.mock.calls.at(-1)).toHaveLength(2);
  expect(element("#life-status").textContent).toBe("");
  expect(vi.getTimerCount()).toBe(0);
  const sent = next.send.mock.calls.length;
  pressKey();
  await vi.advanceTimersByTimeAsync(1000);
  expect(next.send).toHaveBeenCalledTimes(sent);
  await next.leave();
  expect(element("#results-panel").hidden).toBe(true);
  expect(element("#game").hidden).toBe(false);
});
