import { expect, test, vi } from "vitest";
import type { LobbyMember } from "@rulebreak/shared";

const { circle, text } = vi.hoisted(() => ({ circle: vi.fn(), text: vi.fn() }));
vi.mock("phaser", () => ({
  default: {
    Scene: class {
      add = {
        circle,
        text,
        graphics: () => ({
          fillStyle: () => ({ fillRect() {} }),
          lineStyle: () => ({ strokeRect() {} }),
          lineBetween() {}, clear() {}, setDepth() {}, destroy() {},
        }),
      };
    },
    Math: { Clamp: (value: number) => value },
  },
}));

import { arena } from "../src/arena";

test("LIFE-004 destroys a partially created marker and clears a later complete marker", () => {
  const body = { setDepth: vi.fn(), setStrokeStyle: vi.fn(), setPosition: vi.fn(), destroy: vi.fn() };
  const label = { width: 20, setDepth: vi.fn().mockReturnThis(), setOrigin: vi.fn(),
    setPosition: vi.fn(), destroy: vi.fn() };
  circle.mockReturnValue(body);
  text.mockImplementationOnce(() => { throw new Error("nickname rendering failed"); });
  text.mockReturnValue(label);
  vi.stubGlobal("document", { querySelector: () => ({ textContent: "" }) });
  try {
    arena.create();
    const members = new Map<string, LobbyMember>([["local", {
      nickname: "Tester", connected: true, ready: false, slot: 0, rank: 1,
      x: 160, y: 160, moveX: 0, moveY: 0, aimX: 1, aimY: 0, dashTicks: 0, dashCooldownTicks: 0,
      shootCooldownTicks: 0, meleeCooldownTicks: 0,
      defenseTicks: 0, defenseAimX: 1, defenseAimY: 0,
      hp: 100, maxHp: 100, alive: true, respawnAtTick: 0, protectionUntilTick: 0, kills: 0, deaths: 0, scoreHalf: 0,
    }]]);
    expect(() => arena.syncPlayers(members, "local")).toThrow("nickname rendering failed");
    expect(body.destroy).toHaveBeenCalledOnce();

    arena.syncPlayers(members, "local");
    arena.syncPlayers();
    expect(body.destroy).toHaveBeenCalledTimes(2);
    expect(label.destroy).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
