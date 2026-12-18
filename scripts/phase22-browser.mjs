import assert from "node:assert/strict";

export async function verifyCombat({ a, b, read, teal, orange, key, aim, sleep, waitFor, code }) {
  const browsers = [a, b];
  const colors = [teal, orange];
  const hitText = "#combat-feedback";
  for (const browser of browsers) {
    await browser.evalJS(`(() => {
      window.combatHits = [];
      window.frameGaps = [];
      let previous;
      function recordFrame(time) {
        if (previous !== undefined) window.frameGaps.push(time - previous);
        previous = time;
        requestAnimationFrame(recordFrame);
      }
      requestAnimationFrame(recordFrame);
      const hit = document.querySelector("${hitText}");
      new MutationObserver(() => {
        if (hit.textContent) window.combatHits.push({ text: hit.textContent, time: Date.now() });
      })
        .observe(hit, { childList: true });
      document.querySelector("#game").focus();
    })()`);
  }
  const log = browser => browser.evalJS("window.combatHits");
  const cooldowns = browser => browser.evalJS("document.querySelector('#combat-cooldowns').textContent");
  const own = i => read(browsers[i], colors[i]);
  const synced = async () => {
    for (const color of colors) {
      const [p, q] = await Promise.all(browsers.map(browser => read(browser, color)));
      assert(Math.hypot(p.x - q.x, p.y - q.y) < 2, JSON.stringify({ p, q }));
    }
  };
  async function move(i, axis, target) {
    const browser = browsers[i];
    const current = (await own(i))[axis];
    if (Math.abs(target - current) < 4) return;
    const sign = Math.sign(target - current);
    const code = axis === "x" ? (sign > 0 ? "KeyD" : "KeyA") : (sign > 0 ? "KeyS" : "KeyW");
    await key(browser, code, true);
    try {
      await waitFor(async () => sign * ((await own(i))[axis] - target) >= -2);
    } finally {
      await key(browser, code, false);
    }
    await sleep(120);
  }
  async function click(browser, button, x, y) {
    const point = await browser.evalJS(`(() => {
      const r = document.querySelector("canvas").getBoundingClientRect();
      return { x: r.left + r.width * ${x} / 960, y: r.top + r.height * ${y} / 640 };
    })()`);
    await browser.call("Input.dispatchMouseEvent", { type: "mousePressed", button, clickCount: 1, ...point });
    await browser.call("Input.dispatchMouseEvent", { type: "mouseReleased", button, clickCount: 1, ...point });
  }
  async function seePixels(rgb) {
    await Promise.all(browsers.map(browser => waitFor(() => browser.evalJS(`(() => {
      const c = document.querySelector("canvas");
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i] === ${rgb[0]} && d[i+1] === ${rgb[1]} && d[i+2] === ${rgb[2]}) return true;
      }
      return false;
    })()`))));
  }
  async function expectHits(count, pattern) {
    await Promise.all(browsers.map(browser => waitFor(async () => (await log(browser)).length >= count)));
    const [first, second] = await Promise.all(browsers.map(log));
    assert.deepEqual(first.map(hit => hit.text), second.map(hit => hit.text));
    assert.match(first.at(-1).text, pattern);
    return [first.at(-1).time, second.at(-1).time];
  }
  async function strike(i, button, target) {
    await click(browsers[i], button, target.x, target.y);
  }

  await Promise.all([move(0, "x", 390), move(1, "x", 638)]);
  // Test a dash on each connection before the first volley.
  await Promise.all(browsers.map(async (browser, i) => {
    const before = await own(i);
    await aim(browser, i === 0 ? 900 : 50, before.y);
    await key(browser, "Space", true);
    await key(browser, "Space", false);
    await waitFor(async () => Math.abs((await own(i)).x - before.x) > 62);
  }));
  await sleep(200);
  await synced();
  console.log("Both browsers moved, aimed, dashed and converged on matching positions");

  const p = await own(0), q = await own(1);
  const start = Date.now();
  await Promise.all([
    Promise.all([strike(0, "left", q), strike(1, "left", p)]),
    seePixels([251, 226, 156]),
  ]);
  await waitFor(async () => /左键射击 冷却.*右键近战 就绪/.test(await cooldowns(a)));
  // A second click within the same cooldown must produce no extra hit.
  await strike(0, "left", q);
  await Promise.all(browsers.map(browser => waitFor(async () => {
    return (await log(browser)).map(hit => hit.text).join(" / ").match(/远程命中/g)?.length === 2;
  })));
  const volley = await Promise.all(browsers.map(log));
  assert.deepEqual(volley[0].map(hit => hit.text), volley[1].map(hit => hit.text));
  assert(volley[0].some(hit => /Phase21-A 远程命中 Phase21-B/.test(hit.text)));
  assert(volley[0].some(hit => /Phase21-B 远程命中 Phase21-A/.test(hit.text)));
  console.log("Both rendered the volley; matching round-trip hit feedback (ms, includes flight):",
    volley.map(hits => hits.at(-1).time - start));
  await sleep(480);
  assert.deepEqual(await Promise.all(browsers.map(log)), volley);

  await move(1, "x", p.x + 47);
  const meleeTarget = await own(1);
  await Promise.all([strike(0, "right", meleeTarget), seePixels([168, 238, 251])]);
  const count = volley[0].length;
  await expectHits(count + 1, /Phase21-A 近战命中 Phase21-B.*32/);
  await waitFor(async () => /左键射击 就绪.*右键近战 冷却/.test(await cooldowns(a)));
  await waitFor(async () => (await own(1)).x >= meleeTarget.x + 20);
  await move(0, "x", (await own(1)).x - 48);
  const counterTarget = await own(0);
  await strike(1, "right", counterTarget);
  await expectHits(count + 2, /Phase21-B 近战命中 Phase21-A.*32/);
  await sleep(260);
  await synced();

  // Put the two players on opposite sides of the horizontal central wall.
  await Promise.all([move(0, "x", 480), move(1, "x", 572)]);
  await move(1, "y", 303);
  await move(1, "x", 480);
  await strike(0, "left", await own(1));
  await seePixels([251, 226, 156]);
  await sleep(600);
  assert((await log(a)).length === count + 2 && (await log(b)).length === count + 2);

  // Rejoin at full HP so both knockback checks are non-lethal.
  await b.evalJS("document.querySelector('#leave-room').click()");
  await waitFor(() => b.evalJS("document.querySelector('#room-panel').hidden"));
  await b.evalJS(`document.querySelector('#room-code').value=${JSON.stringify(code)};
    document.querySelector('#join-room').click()`);
  await waitFor(async () => (await own(1)).n > 100);
  await move(1, "x", 568);
  await move(1, "y", 182);
  await move(1, "x", 480);
  await move(1, "y", 206);
  await waitFor(() => b.evalJS("!document.querySelector('#life-status').textContent.includes('出生保护')"));
  const wallPushStart = await own(1);
  await strike(0, "right", wallPushStart);
  await expectHits(count + 3, /Phase21-A 近战命中 Phase21-B/);
  await sleep(260);
  const wallPushEnd = await own(1);
  assert(Math.abs(wallPushEnd.y - 212) < 2, JSON.stringify({ wallPushStart, wallPushEnd }));
  await synced();

  // Move to the top arena edge and push from below.
  await move(1, "y", 25);
  const boundaryTarget = await own(1);
  await move(0, "y", boundaryTarget.y + 33);
  await waitFor(async () => (await cooldowns(a)).includes("右键近战 就绪"));
  const boundaryAttacker = await own(0);
  assert(Math.hypot(boundaryTarget.x - boundaryAttacker.x, boundaryTarget.y - boundaryAttacker.y) < 65,
    JSON.stringify({ boundaryAttacker, boundaryTarget }));
  await aim(a, boundaryTarget.x, boundaryTarget.y);
  await strike(0, "right", boundaryTarget);
  try {
    await expectHits(count + 4, /Phase21-A 近战命中 Phase21-B/);
  } catch (error) {
    console.error("Boundary setup:", { boundaryAttacker, boundaryTarget, cooldowns: await cooldowns(a), hitLog: await log(a) });
    throw error;
  }
  await sleep(260);
  for (const browser of browsers) {
    const boundaryPushEnd = await read(browser, orange);
    assert(Math.abs(boundaryPushEnd.y - 12) < 2, JSON.stringify(boundaryPushEnd));
  }
  // At the edge the upper player's name can cover the lower player's marker.
  await move(0, "y", 87);
  await synced();
  console.log("Both melee directions and cooldown HUDs passed; cover blocked fire; pushes stopped at wall y=212 and edge y=12");
  const frameStats = await Promise.all(browsers.map(browser => browser.evalJS(`(() => {
    const gaps = [...window.frameGaps].sort((a, b) => a - b);
    return { frames: gaps.length, p95Ms: gaps[Math.floor(gaps.length * 0.95)], maxMs: gaps.at(-1) };
  })()`)));
  console.log("Headless browser frame intervals (includes test pixel readbacks):", frameStats);
}
