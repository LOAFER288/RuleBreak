import assert from "node:assert/strict";
import { once } from "node:events";

// This process-local fixture is enabled only for --life and --map. It places living
// players on legal test lanes without altering HP, clocks, inputs or scores.
export const placementFixture = `
import { matchMaker } from "@colyseus/core";
import { WALLS, ARENA_WIDTH, ARENA_HEIGHT, PLAYER_RADIUS } from "@rulebreak/shared";
process.on("message", ({ code, positions }) => {
  try {
    const room = matchMaker.getLocalRoomById(code);
    for (const [nickname, [x, y]] of Object.entries(positions)) {
      const member = [...room.state.members.values()].find(player => player.nickname === nickname);
      const r = PLAYER_RADIUS;
      const legal = x >= r && x <= ARENA_WIDTH - r && y >= r && y <= ARENA_HEIGHT - r
        && WALLS.every(wall => {
          const dx = x - Math.max(wall.x, Math.min(x, wall.x + wall.width));
          const dy = y - Math.max(wall.y, Math.min(y, wall.y + wall.height));
          return Math.hypot(dx, dy) >= r;
        });
      if (!member?.alive || !legal) throw new Error("Invalid placement for " + nickname);
      member.x = x;
      member.y = y;
    }
    process.send({ ok: true });
  } catch (error) {
    process.send({ error: error.message });
  }
});
`;

export async function verifyLife({ a, b, read, teal, orange, key, sleep, waitFor, code, serverProcess }) {
  const browsers = [a, b];
  const names = ["Phase21-A", "Phase21-B"];
  const own = index => read(browsers[index], [teal, orange][index]);
  const position = index => waitFor(async () => {
    const p = await own(index);
    return p.n > 100 && p;
  });
  const text = (browser, selector) => browser.evalJS(`document.querySelector(${JSON.stringify(selector)}).textContent`);
  const hp = browser => text(browser, "#life-hp").then(value => Number(value.match(/HP ([\d.]+)/)?.[1]));
  const waitHp = (browser, expected) => waitFor(async () => await hp(browser) === expected);
  const score = browser => text(browser, "#life-score");
  const status = browser => text(browser, "#life-status");
  const ready = browser => waitFor(async () => (await text(browser, "#combat-cooldowns")).includes("左键射击 就绪"));

  async function place(...locations) {
    const positions = Object.fromEntries(locations.map(([index, x, y]) => [names[index], [x, y]]));
    const response = once(serverProcess, "message", { signal: AbortSignal.timeout(2000) });
    serverProcess.send({ code, positions });
    const [result] = await response;
    assert.equal(result.ok, true, result.error);
    await waitFor(async () => {
      const positions = await Promise.all(locations.map(([i]) => own(i)));
      return positions.every((position, i) => Math.hypot(position.x - locations[i][1], position.y - locations[i][2]) < 3);
    });
  }

  async function click(browser, button, { x, y }) {
    const point = await browser.evalJS(`(() => {
      const r = document.querySelector("canvas").getBoundingClientRect();
      return { x: r.left + r.width * ${x} / 960, y: r.top + r.height * ${y} / 640 };
    })()`);
    await browser.call("Input.dispatchMouseEvent", { type: "mousePressed", button, clickCount: 1, ...point });
    await browser.call("Input.dispatchMouseEvent", { type: "mouseReleased", button, clickCount: 1, ...point });
  }

  async function expectRoster(target, pattern) {
    await Promise.all(browsers.map(browser => waitFor(async () =>
      pattern.test(await browser.evalJS(`Array.from(document.querySelectorAll("#member-list li"))
        .find(item => item.textContent.startsWith(${JSON.stringify(target)})).textContent`)))));
  }

  async function shoot(from, to, nextHp) {
    await ready(browsers[from]);
    await click(browsers[from], "left", await position(to));
    await waitHp(browsers[to], nextHp);
  }

  for (const browser of browsers) {
    await browser.evalJS(`(() => {
      window.lifeLog = [];
      const feedback = document.querySelector("#combat-feedback");
      new MutationObserver(() => lifeLog.push(feedback.textContent)).observe(feedback, { childList: true });
      document.querySelector("#game").focus();
    })()`);
  }

  // Real movement and dash before using the fixture for precise shot spacing.
  const start = await own(0);
  await key(a, "KeyD", true);
  await waitFor(async () => (await own(0)).x > start.x + 20);
  await key(a, "Space", true);
  await key(a, "Space", false);
  await key(a, "KeyD", false);
  await waitFor(async () => (await own(0)).x > start.x + 80);
  await waitFor(async () => !(await text(a, "#dash-status")).includes("冲刺中"));
  await place([0, 410, 160], [1, 464, 160]);
  await waitFor(async () => !(await status(b)).includes("出生保护"));
  await shoot(0, 1, 82);
  await expectRoster(names[1], /82 HP/);
  const beforePush = await position(1);
  await click(a, "right", beforePush);
  await waitHp(b, 50);
  await waitFor(async () => (await own(1)).x > beforePush.x + 20);
  await expectRoster(names[1], /50 HP/);
  for (const remaining of [32, 14, 0]) await shoot(0, 1, remaining);
  const deathTime = performance.now();
  await expectRoster(names[1], /已阵亡/);
  assert.match(await score(a), /击杀 1 · 死亡 0 · 积分 1/);
  assert.match(await score(b), /死亡 1/);
  assert.match(await status(b), /已阵亡.*复活/);
  await key(b, "KeyD", true);
  await key(b, "Space", true);
  await click(b, "left", await position(0));
  await sleep(190);
  await key(b, "KeyD", false);
  await key(b, "Space", false);
  assert.equal((await own(1)).n, 0);
  assert.equal(await hp(a), 100);
  await waitHp(b, 100);
  const elapsed = performance.now() - deathTime;
  assert(elapsed > 2200 && elapsed < 2900, `Death to respawn display: ${elapsed} ms`);
  const spawn = await position(1);
  assert.match(await status(b), /出生保护/);
  const laneX = Math.round(spawn.x + (spawn.x < 480 ? 90 : -90));
  await place([0, laneX, Math.round(spawn.y)]);
  await click(a, "left", spawn);
  await sleep(285);
  assert.equal(await hp(b), 100);
  assert.match(await status(b), /出生保护/);
  await shoot(1, 0, 82);
  assert.equal(await status(b), "");
  await shoot(0, 1, 82);
  console.log("Damage, melee push, kill, dead input, full respawn and protected/active attack:", Math.round(elapsed), "ms");

  await place([0, 390, 160], [1, 560, 160]);
  async function reflect(nextHp) {
    await ready(a);
    await waitFor(async () => (await text(b, "#combat-cooldowns")).includes("右键近战 就绪"));
    const attacker = await position(0), defender = await position(1);
    await click(a, "left", defender);
    await waitFor(() => b.evalJS(`(() => {
      const canvas = document.querySelector("canvas");
      const x = Math.floor(${defender.x} - 112);
      const y = Math.floor(${attacker.y} - 6);
      const pixels = canvas.getContext("2d").getImageData(x, y, 57, 14).data;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] === 251 && pixels[i + 1] === 226 && pixels[i + 2] === 156) return true;
      }
      return false;
    })()`));
    await click(b, "right", attacker);
    await waitHp(a, nextHp);
  }
  await reflect(64);
  for (const remaining of [46, 28, 10]) await shoot(1, 0, remaining);
  await reflect(0);
  await expectRoster(names[0], /已阵亡/);
  await waitFor(async () => (await score(b)).includes("击杀 1 · 死亡 1 · 积分 1"));
  const histories = await Promise.all(browsers.map(browser => browser.evalJS("lifeLog")));
  assert.deepEqual(histories[0], histories[1]);
  assert(histories[0].some(line => /Phase21-B 远程命中 Phase21-A · 18 伤害 · 弹反/.test(line)));
  assert(histories[0].some(line => /Phase21-B 击杀 Phase21-A/.test(line)));
  console.log("Both saw reflected real damage and killing blow credited to the reflector");
}
