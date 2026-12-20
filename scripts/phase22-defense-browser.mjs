import assert from "node:assert/strict";
import { Client } from "@colyseus/sdk";

const bullet = [251, 226, 156];
const reflected = [244, 114, 208];
const block = [255, 206, 82];
const guard = [100, 255, 225];

export async function verifyDefense({ a, b, read, teal, orange, key, sleep, waitFor, code, serverPort }) {
  const browsers = [a, b];
  const own = index => read(browsers[index], index === 0 ? teal : orange);
  const log = browser => browser.evalJS("window.defenseLog");
  async function sameFeedback() {
    const [first, second] = await Promise.all(browsers.map(log));
    assert.deepEqual(first, second);
    return first.join(" / ");
  }
  for (const browser of browsers) {
    await browser.evalJS(`(() => {
      window.defenseLog = [];
      const feedback = document.querySelector("#combat-feedback");
      new MutationObserver(() => defenseLog.push(feedback.textContent)).observe(feedback, { childList: true });
      document.querySelector("#game").focus();
    })()`);
  }
  async function pixels(browser, rgb, track = null) {
    return browser.evalJS(`(() => {
      const canvas = document.querySelector("canvas"), width = canvas.width;
      const pixels = canvas.getContext("2d").getImageData(0, 0, width, canvas.height).data;
      const path = ${JSON.stringify(track)};
      let n = 0, minX = width, maxX = -1;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] !== ${rgb[0]} || pixels[i + 1] !== ${rgb[1]} || pixels[i + 2] !== ${rgb[2]}) continue;
        const x = i / 4 % width;
        if (path) {
          if (x < path.x + 40 || x > path.x + 105) continue;
          const y = Math.floor(i / 4 / width);
          if (Math.abs(y - (path.y + (x - path.x) * path.slope)) > 6) continue;
        }
        minX = Math.min(x, minX);
        maxX = Math.max(x, maxX);
        n++;
      }
      return { n, minX, maxX };
    })()`);
  }
  async function bothSee(rgb) {
    await Promise.all(browsers.map(browser => waitFor(async () => (await pixels(browser, rgb)).n > 0)));
  }
  async function awaitFeedback(pattern) {
    await Promise.all(browsers.map(browser => waitFor(async () => pattern.test((await log(browser)).join(" / ")))));
  }
  async function resetLogs() {
    for (const browser of browsers) await browser.evalJS("window.defenseLog = []");
  }
  async function ready() {
    await Promise.all(browsers.map(browser => waitFor(() => browser.evalJS(
      "document.querySelector('#combat-cooldowns').textContent.includes('左键射击 就绪 · 右键近战 就绪')"))));
  }
  async function move(index, axis, target) {
    const browser = browsers[index];
    const start = (await own(index))[axis];
    if (Math.abs(start - target) < 3) return;
    const sign = Math.sign(target - start);
    const control = axis === "x" ? (sign < 0 ? "KeyA" : "KeyD") : (sign < 0 ? "KeyW" : "KeyS");
    await key(browser, control, true);
    try {
      await waitFor(async () => sign * ((await own(index))[axis] - target) >= -2);
    } finally {
      await key(browser, control, false);
    }
    await sleep(110);
  }
  async function click(browser, button, { x, y }) {
    const point = await browser.evalJS(`(() => {
      const r = document.querySelector("canvas").getBoundingClientRect();
      return { x: r.left + r.width * ${x} / 960, y: r.top + r.height * ${y} / 640 };
    })()`);
    await browser.call("Input.dispatchMouseEvent", { type: "mousePressed", button, clickCount: 1, ...point });
    await browser.call("Input.dispatchMouseEvent", { type: "mouseReleased", button, clickCount: 1, ...point });
  }
  async function defendIncoming(p, q, guardPoint = p) {
    await waitFor(async () => {
      const sample = await pixels(b, bullet);
      return sample.n && sample.maxX >= q.x - 103;
    });
    await click(b, "right", guardPoint);
  }

  await Promise.all([move(0, "x", 393), move(1, "x", 560)]);
  const p = await own(0), q = await own(1);
  await Promise.all([bothSee(guard), click(b, "right", p)]);
  await ready();

  await click(a, "left", q);
  await defendIncoming(p, q, { x: q.x - 100, y: q.y + 45 });
  await bothSee(reflected);
  const initial = await pixels(a, reflected);
  assert(initial.n > 0);
  await waitFor(async () => {
    const sample = await pixels(a, reflected);
    return sample.n && sample.maxX < initial.maxX - 5;
  });
  await awaitFeedback(/Phase21-B 远程命中 Phase21-A/);
  assert.match(await sameFeedback(), /Phase21-B 弹反了 Phase21-A 的子弹.*Phase21-B 远程命中 Phase21-A/);
  console.log("Both rendered defense and the reflected bullet; return flight hit its original shooter");

  await ready();
  await resetLogs();
  await click(a, "left", q);
  await defendIncoming(p, q);
  await awaitFeedback(/Phase21-B 弹反了 Phase21-A/);
  await Promise.all([bothSee(block), click(a, "right", q)]);
  await awaitFeedback(/Phase21-A 格挡了 Phase21-B/);
  await sleep(240);
  assert.doesNotMatch(await sameFeedback(), /命中/);
  for (const browser of browsers) assert.equal((await pixels(browser, reflected)).n, 0);
  console.log("Both rendered a distinct block; reflected projectile disappeared without hit feedback");

  // A third network participant supplies the second shot to the same two browsers.
  await ready();
  await resetLogs();
  const client = new Client("http://127.0.0.1:" + serverPort);
  const reservation = await client.http.post("/rooms/join", { body: { roomCode: code, nickname: "Volley-C" } });
  const helper = await client.consumeSeatReservation(reservation.data);
  helper.reconnection.enabled = false;
  const volleyEvents = [];
  const inputErrors = [];
  helper.onMessage("combat-events", batch => volleyEvents.push(...batch.events));
  helper.onMessage("input-error", reason => inputErrors.push(reason));
  let seq = 0;
  const getHelper = () => helper.state.members.get(helper.sessionId);
  function send(moveX, moveY, aimX, aimY, shoot = false) {
    helper.send("input", { matchId: "", seq: ++seq, moveX, moveY, aimX, aimY, dash: false, shoot, melee: false });
  }
  async function helperMove(axis, target) {
    const sign = Math.sign(target - getHelper()[axis]);
    const direction = axis === "x" ? [sign, 0] : [0, sign];
    await waitFor(() => {
      if (sign * (getHelper()[axis] - target) >= -2) return true;
      send(...direction, 1, 0);
      return false;
    });
    send(0, 0, 1, 0);
    await sleep(110);
  }
  try {
    await waitFor(() => helper.state?.members?.get(helper.sessionId));
    await helperMove("x", 216);
    await helperMove("y", p.y + 33);
    await helperMove("x", p.x + 12);
    const c = getHelper();
    await Promise.all([click(a, "left", q), Promise.resolve().then(() => {
      send(0, 0, q.x - c.x, q.y - c.y, true);
      send(0, 0, q.x - c.x, q.y - c.y);
    })]);
    await defendIncoming(p, q);
    await awaitFeedback(/(?:Phase21-A|Volley-C) 远程命中 Phase21-B/);
    await sleep(260);
    const feedback = await sameFeedback();
    assert.equal(feedback.match(/Phase21-B 弹反了/g)?.length, 1);
    assert.doesNotMatch(feedback, /格挡了/);
    console.log("Two overlapping incoming shots used one defense charge; the other hit the defender");
  } catch (error) {
    console.error("Two-shot setup:", { p, q, helper: getHelper(), volleyEvents, inputErrors, feedback: await log(a) });
    throw error;
  } finally {
    await helper.leave();
  }

  await ready();
  await resetLogs();
  await move(0, "x", 390);
  await move(0, "y", 318);
  await move(0, "x", 480);
  await move(1, "x", 480);
  await move(1, "y", 211);
  const below = await own(0), above = await own(1);
  await click(b, "right", below);
  await Promise.all([bothSee(bullet), click(a, "left", above)]);
  await sleep(330);
  assert.equal(await sameFeedback(), "");
  for (const browser of browsers) {
    assert.equal((await pixels(browser, bullet)).n, 0);
    assert.equal((await pixels(browser, reflected)).n, 0);
  }
  console.log("Cover destroyed the incoming shot and prevented defensive interception");

  await ready();
  await resetLogs();
  await move(0, "x", 390);
  await Promise.all([move(0, "y", 120), move(1, "y", 166)]);
  await move(0, "x", 150);
  const shooter = await own(0);
  const defender = await own(1);
  const separation = Math.hypot(defender.x - shooter.x, defender.y - shooter.y);
  assert(separation - 65 > 200 && separation - 65 < 400, JSON.stringify({ shooter, defender }));
  const path = { x: shooter.x, y: shooter.y, slope: (defender.y - shooter.y) / (defender.x - shooter.x) };
  await click(a, "left", defender);
  await defendIncoming(shooter, defender, { x: defender.x - 120, y: defender.y + 42 });
  await Promise.all(browsers.map(browser => waitFor(async () => (await pixels(browser, reflected, path)).n > 0)));
  await awaitFeedback(/Phase21-B 远程命中 Phase21-A/);
  assert.match(await sameFeedback(), /Phase21-B 弹反了 Phase21-A 的子弹.*Phase21-B 远程命中 Phase21-A/);
  console.log("Off-axis guard reversed a diagonal shot after more than 200 px; both saw it retrace the path and hit");
}
