import { spawn } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { SPAWN_POINTS, WALLS } from "@rulebreak/shared";
import { verifyCombat } from "./phase22-browser.mjs";
import { verifyDefense } from "./phase22-defense-browser.mjs";
import { placementFixture, verifyLife } from "./phase23-browser.mjs";
import { verifyMap } from "./phase24-browser.mjs";
const sleep = ms => new Promise(r=>setTimeout(r,ms));
const chrome = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const serverPort = Number(process.env.RULEBREAK_TEST_SERVER_PORT ?? 2567);
const clientPort = Number(process.env.RULEBREAK_TEST_CLIENT_PORT ?? 5173);
const clientUrl = "http://127.0.0.1:" + clientPort;
const processes = [];
function launch(file,args, ipc = false) {
  const proc=spawn(file,args,{stdio:ipc ? ["ignore","ignore","inherit","ipc"] : ["ignore","ignore","inherit"],windowsHide:true});
  processes.push(proc);return proc;
}
async function waitFor(fn, timeout=5000){const end=Date.now()+timeout;while(Date.now()<end){try{const value=await fn();if(value)return value;}catch{}await sleep(40);}throw Error("wait timeout");}
async function browser() {
  const profile = await mkdtemp(join(tmpdir(),"rb21-"));
  const proc = launch(chrome, ["--headless=new","--disable-gpu","--no-first-run","--no-default-browser-check","--window-size=1440,1000","--remote-debugging-port=0","--user-data-dir="+profile,clientUrl]);
  let target;
  try {
    target = await waitFor(async () => {
      const [port] = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split(/\r?\n/);
      const tabs = await (await fetch("http://127.0.0.1:" + port + "/json/list")).json();
      return tabs.find(tab => tab.type === "page" && tab.url.startsWith(clientUrl));
    }, 25000);
  } catch (error) {
    throw new Error(`Browser startup timed out (${chrome}, exit code ${proc.exitCode})`, { cause: error });
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
  let id=0;const pending=new Map();const errors=[];
  ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){const f=pending.get(m.id);pending.delete(m.id);m.error?f.reject(new Error(JSON.stringify(m.error))):f.resolve(m.result);}else if(m.method==="Runtime.exceptionThrown")errors.push(m.params.exceptionDetails.text);};
  ws.onclose=()=>{for(const f of pending.values())f.reject(Error("Debug connection closed"));pending.clear();};
  function call(method, params = {}) {
    return new Promise((resolve, reject) => {
      const n = ++id;
      const timer = setTimeout(() => {
        pending.delete(n);
        reject(new Error(`Browser command timed out: ${method}`));
      }, 10000);
      pending.set(n, {
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); },
      });
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  }
  async function evalJS(expression){const r=await call("Runtime.evaluate",{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;}
  await call("Runtime.enable");
  try {
    await waitFor(()=>evalJS("!!document.querySelector('#create-room') && !!document.querySelector('canvas')"), 12000);
  } catch (error) {
    const page = await evalJS("({ url: location.href, title: document.title, text: document.body?.innerText.slice(0, 240) })")
      .catch(inspectError => ({ unavailable: inspectError.message }));
    ws.close();
    throw new Error(`Browser arena failed to load: ${JSON.stringify({ page, errors })}`, { cause: error });
  }
  return {ws,call,evalJS,errors};
}
const pos = color => `(()=>{const c=document.querySelector('canvas'),ctx=c.getContext('2d'),d=ctx.getImageData(0,0,c.width,c.height).data;let x=0,y=0,n=0,gold=0;for(let i=0;i<d.length;i+=4){if(d[i]===${color[0]}&&d[i+1]===${color[1]}&&d[i+2]===${color[2]}){x+=(i/4)%c.width;y+=Math.floor(i/4/c.width);n++}if(d[i]===255&&d[i+1]===220&&d[i+2]===120)gold++}return {x:x/n,y:y/n,n,gold,w:c.width,h:c.height}})()`;
const teal=[102,225,211], orange=[255,171,102];
const read=(b,c=teal)=>b.evalJS(pos(c));
const key=(b,code,down)=>b.call("Input.dispatchKeyEvent",{type:down?"keyDown":"keyUp",code,key:code==="Space"?" ":code.slice(3).toLowerCase(),windowsVirtualKeyCode:code==="Space"?32:code.charCodeAt(3)});
async function aim(b,x,y){const p=await b.evalJS(`(()=>{let r=document.querySelector('canvas').getBoundingClientRect();return {x:r.left+r.width*${x}/960,y:r.top+r.height*${y}/640}})()`);await b.call("Input.dispatchMouseEvent",{type:"mouseMoved",...p});await sleep(80);}
try{
 // Run against a fresh production build; stop existing development servers first.
 const lifeRun = process.argv.includes("--life");
 const mapRun = process.argv.includes("--map");
 const usePlacement = lifeRun || mapRun;
 const serverScript = `import { createGameServer } from './server/dist/game-server.js'; await createGameServer().server.listen(${serverPort}, '127.0.0.1');`
   + (usePlacement ? placementFixture : "");
 let serverProcess;
 for(const [url,args] of [["http://127.0.0.1:"+serverPort+"/health",["--input-type=module","-e",serverScript]],[clientUrl,["node_modules/vite/bin/vite.js","preview","client","--host","127.0.0.1","--port",String(clientPort),"--strictPort"]]]){
   let occupied = false; try { occupied = (await fetch(url)).ok; } catch {}
   if (occupied) throw Error("Stop the existing service at " + url + " before running this test.");
   const processHandle = launch(process.execPath,args, usePlacement && !serverProcess);
   serverProcess ??= processHandle;
   await waitFor(async()=>(await fetch(url)).ok,10000);
 }
 console.log("HTTP services ready");
 const a = await browser();
 const b = await browser();
 await a.evalJS("document.querySelector('#nickname').value='Phase21-A';document.querySelector('#create-room').click()");
 const code=await waitFor(()=>a.evalJS("document.querySelector('#current-room-code').textContent||false"));
 await b.evalJS(`document.querySelector('#nickname').value='Phase21-B';document.querySelector('#room-code').value='${code}';document.querySelector('#join-room').click()`);
 for(const v of [a,b])await waitFor(()=>v.evalJS("document.querySelector('#member-count').textContent.startsWith('2')"));
 for(const v of [a,b]) {
   for (const [slot, color] of [teal, orange].entries()) {
     const p = await read(v, color);
     const spawn = SPAWN_POINTS[slot];
     assert(p.n > 100 && Math.hypot(p.x - spawn.x, p.y - spawn.y) < 2);
   }
   const centres = WALLS.map(({ x, y, width, height }) => [x + width / 2, y + height / 2]);
   const walls=await v.evalJS(`(()=>{let c=document.querySelector('canvas'),ctx=c.getContext('2d');return ${JSON.stringify(centres)}.map(([x,y])=>Array.from(ctx.getImageData(x,y,1,1).data))})()`);
   assert(walls.every(p=>p[0]===72&&p[1]===97&&p[2]===115));
 }
 console.log(`Both rendered all ${WALLS.length} covers and matching spawn positions`);
 // The production client no longer allows Lobby free combat.
 for (const v of [a,b]) await v.evalJS("document.querySelector('#ready-player').click()");
 await waitFor(() => a.evalJS("!document.querySelector('#start-match').disabled"));
 await a.evalJS("document.querySelector('#start-match').click()");
 for (const v of [a,b]) await waitFor(() => v.evalJS("document.querySelector('#match-status').textContent.includes('3')"));
 for (const v of [a,b]) await waitFor(() => v.evalJS("document.querySelector('#match-status').textContent === '比赛已开始'"));
 console.log("Both clients prepared and entered the same match after the countdown");
 if (process.argv.includes("--match")) {
   await key(a, "KeyD", true);
   await waitFor(async () => (await read(a)).x > SPAWN_POINTS[0].x + 10);
   await key(a, "KeyD", false);
   await sleep(150);
   assert(Math.abs((await read(a)).x - (await read(b, teal)).x) < 2);
   console.log("Playing input synchronized on both browsers");
 } else
 if (mapRun) {
   await verifyMap({ a, b, read, teal, orange, key, aim, sleep, waitFor, code, serverProcess });
 } else if (lifeRun) {
   await verifyLife({ a, b, read, teal, orange, key, aim, sleep, waitFor, code, serverProcess });
 } else if (process.argv.includes("--defense")) {
   await verifyDefense({ a, b, read, teal, orange, key, aim, sleep, waitFor, code, serverPort });
 } else if (process.argv.includes("--combat")) {
   await verifyCombat({ a, b, read, teal, orange, key, aim, sleep, waitFor, code });
 } else {
 await a.evalJS("document.querySelector('#game').focus()");await key(a,"KeyD",true);await waitFor(async()=> (await read(a)).x>=293);await key(a,"KeyD",false);await sleep(120);
 const before=await read(a);assert(before.x>290&&before.x<335);
 await aim(a,before.x,500);
 await key(a,"Space",true);await key(a,"Space",false);
 let goldA=false,goldB=false;
 for(let i=0;i<25;i++){const [p,q]=await Promise.all([read(a),read(b)]);goldA||=p.gold>10;goldB||=q.gold>10;if(goldA&&goldB)break;await sleep(10);}
 assert(goldA&&goldB,"both render dash stroke");
 await sleep(350);
 const [p,q]=await Promise.all([read(a),read(b)]);
 assert(Math.abs(p.y-218)<2&&Math.abs(q.y-218)<2,JSON.stringify({p,q}));
 assert(Math.abs(p.x-q.x)<2);
 assert((await a.evalJS("document.querySelector('#dash-status').textContent")).includes("冷却"));
 console.log("aim-only dash blocked at wall y=218; gold stroke seen by both; cooldown shown");
 await aim(a,p.x,50);
 await key(a,"Space",true);await key(a,"Space",false);await sleep(220);
 assert(Math.abs((await read(a)).y-218)<2);
 await key(a,"KeyD",true);await key(a,"KeyS",true);await sleep(180);await key(a,"KeyD",false);await key(a,"KeyS",false);await sleep(130);
 const slide=await read(a);assert(slide.x>p.x+12&&slide.y<=220,JSON.stringify(slide));
 await waitFor(()=>a.evalJS("document.querySelector('#dash-status').textContent.includes('就绪')"),4500);
 await aim(a,700,slide.y);
 await key(a,"KeyW",true);await key(a,"Space",true);await key(a,"Space",false);await key(a,"KeyW",false);await sleep(300);
 const after=await read(a);assert(after.y<slide.y-60&&Math.abs(after.x-slide.x)<5,JSON.stringify({slide,after}));
 const remote=await read(b);assert(Math.hypot(after.x-remote.x,after.y-remote.y)<2);
 console.log("cooldown rejection, diagonal slide, movement-priority dash synchronized");
 }
 await b.evalJS("document.querySelector('#leave-room').click()");
 await waitFor(()=>a.evalJS("document.querySelector('#member-count').textContent.startsWith('1')"));
 await waitFor(async()=> (await read(a,orange)).n===0);
 if (process.argv.includes("--combat") || lifeRun) {
   await b.evalJS(`document.querySelector('#room-code').value='${code}';document.querySelector('#join-room').click()`);
   await waitFor(()=>a.evalJS("document.querySelector('#member-count').textContent.startsWith('2')"));
   await b.call("Page.navigate", { url: clientUrl });
   await waitFor(()=>a.evalJS("document.querySelector('#member-count').textContent.startsWith('1')"));
   await a.evalJS("document.querySelector('#leave-room').click()");
   await waitFor(()=>a.evalJS("document.querySelector('#room-panel').hidden"));
   await sleep(1250);
   await a.evalJS(`document.querySelector('#room-code').value='${code}';document.querySelector('#join-room').click()`);
   await waitFor(()=>a.evalJS("document.querySelector('#room-error').textContent.includes('房间不存在')"));
   console.log("Rejoin, disconnect and empty-room expiry passed");
 }
 assert.deepEqual([...a.errors,...b.errors],[]);
 console.log("leave cleanup and no uncaught browser exceptions");
 for(const v of [a,b])v.ws.close();
}catch(e){console.error(e);process.exitCode=1;}finally{for(const p of processes)p.kill();}
