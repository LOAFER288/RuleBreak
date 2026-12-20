import assert from "node:assert/strict";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";

export async function verifyMap({ a, b, read, teal, orange, key, aim, sleep, waitFor, code, serverProcess }) {
  const clients = [a, b];
  const colors = [teal, orange];
  const own = i => read(clients[i], colors[i]);
  const hp = (i) => clients[i].evalJS("document.querySelector('#life-hp').textContent");

  if (process.env.RULEBREAK_MAP_SCREENSHOT) {
    const photo = await a.evalJS("document.querySelector('canvas').toDataURL('image/png').split(',')[1]");
    await writeFile(process.env.RULEBREAK_MAP_SCREENSHOT, Buffer.from(photo, "base64"));
  }

  async function checkSynced() {
    for (const color of colors) {
      const [first, second] = await Promise.all(clients.map(client => read(client, color)));
      assert(Math.hypot(first.x - second.x, first.y - second.y) < 2, JSON.stringify({ first, second }));
    }
  }

  async function move(i, axis, end) {
    const client = clients[i];
    const start = (await own(i))[axis];
    const sign = Math.sign(end - start);
    if (Math.abs(end - start) <= 2) return;
    const control = axis === "x" ? (sign > 0 ? "KeyD" : "KeyA") : (sign > 0 ? "KeyS" : "KeyW");
    await key(client, control, true);
    try {
      await waitFor(async () => ((await own(i))[axis] - end) * sign >= -2);
    } finally {
      await key(client, control, false);
    }
    await sleep(110);
  }

  async function place(first, second) {
    const response = once(serverProcess, "message", { signal: AbortSignal.timeout(2000) });
    serverProcess.send({ code, positions: { "Phase21-A": first, "Phase21-B": second } });
    const [result] = await response;
    assert(result.ok, result.error);
    await waitFor(async () => {
      const positions = await Promise.all([own(0), own(1)]);
      return positions.every(({ x, y }, i) => {
        const target = [first, second][i];
        return Math.hypot(x - target[0], y - target[1]) < 2;
      });
    });
  }

  async function click(client, button, x, y) {
    const point = await client.evalJS(`(() => {
      const r = document.querySelector("canvas").getBoundingClientRect();
      return { x: r.left + r.width * ${x} / 960, y: r.top + r.height * ${y} / 640 };
    })()`);
    await client.call("Input.dispatchMouseEvent", { type: "mousePressed", button, clickCount: 1, ...point });
    await client.call("Input.dispatchMouseEvent", { type: "mouseReleased", button, clickCount: 1, ...point });
  }

  const bulletVisible = client => client.evalJS(`(() => {
    const canvas = document.querySelector("canvas");
    const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] === 251 && pixels[i + 1] === 226 && pixels[i + 2] === 156) return true;
    }
    return false;
  })()`);

  await Promise.all([move(0, "x", 384), move(1, "x", 576)]);
  await Promise.all([move(0, "y", 364), move(1, "y", 364)]);
  await checkSynced();
  await Promise.all([move(0, "y", 522), move(1, "y", 522)]);
  await Promise.all([move(0, "x", 640), move(1, "x", 320)]);
  await checkSynced();
  console.log("Both crossed separate inner routes and exchanged sides along the southern lane");

  await place([200, 320], [84, 320]);
  await aim(a, 84, 320);
  await key(a, "Space", true);
  await key(a, "Space", false);
  await waitFor(async () => Math.abs((await own(0)).x - 184) < 2);
  await sleep(220);
  await key(a, "KeyA", true);
  await sleep(180);
  assert(Math.abs((await own(0)).x - 184) < 2);
  await key(a, "KeyW", true);
  await waitFor(async () => (await own(0)).y < 287);
  await key(a, "KeyW", false);
  await key(a, "KeyA", false);
  await sleep(120);
  assert(Math.abs((await own(0)).x - 184) < 2);
  await checkSynced();
  console.log("West flank stopped dash and movement and allowed wall sliding");

  await place([225, 320], [84, 320]);
  await Promise.all([
    click(a, "left", 84, 320),
    ...clients.map(client => waitFor(() => bulletVisible(client))),
  ]);
  await sleep(300);
  assert.match(await hp(1), /100 \/ 100/);

  // The corner puts both players within 65 px, with their centre line occluded.
  await place([104, 262], [134, 232]);
  await waitFor(() => a.evalJS("document.querySelector('#combat-cooldowns').textContent.includes('左键射击 就绪')"));
  await click(b, "right", 104, 262);
  await Promise.all([
    click(a, "left", 104, 480),
    ...clients.map(client => waitFor(() => bulletVisible(client))),
  ]);
  await sleep(180);
  for (const client of clients) {
    assert.equal(await client.evalJS("document.querySelector('#combat-feedback').textContent"), "");
  }
  assert.match(await hp(0), /100 \/ 100/);
  assert.match(await hp(1), /100 \/ 100/);

  await place([224, 320], [194, 320]);
  await click(a, "right", 194, 320);
  await waitFor(async () => (await hp(1)) === "HP 68 / 100");
  await sleep(260);
  assert(Math.abs((await own(1)).x - 184) < 2);
  await checkSynced();
  console.log("New cover blocked bullets, corner melee and reflection, and stopped a real knockback");
}
