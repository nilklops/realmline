// The tutorial stage end to end on the real GPU (gpu.mjs: a private Xvfb, never a window).
// Needs bin/rooms on PORT (default 8960) with its match ports in 89xx (e.g. -match-ports 8961-8969
// -match-udp 4561-4569), the built client and bin/server.
//   OUT=<dir> node client/scripts/tutorial-run.mjs
// A first-time player: the room list shows the big tutorial card; 「チュートリアルをはじめる」 starts the tutorial
// match. A scripted player then does every step the way a player does (walk with the camera's yaw, keys, aim
// and click) and the script asserts each step completes, up to winning the final fight and the lobby again with
// the flag set. Writes events.json (ms from the video start per step), one still per chapter and the raw video.
import fs from 'node:fs';
import { launchBrowser, rendererString, warmWebGPU } from './gpu.mjs';

const PORT = Number(process.env.PORT ?? 8960);
const OUT = process.env.OUT ?? 'tutorial-run';
const WEBGL = process.env.WEBGL === '1';
fs.mkdirSync(OUT, { recursive: true });
const base = `http://localhost:${PORT}`;
const t0 = performance.now();
const events = {};
const mark = (k) => {
  events[k] = Math.round(performance.now() - t0);
  console.log(`[${(events[k] / 1000).toFixed(1).padStart(6)}s] ${k}`);
};
const B = { Fwd: 1, Back: 2, Left: 4, Right: 8, Jump: 16, StepL: 32, StepR: 64, Crouch: 128, Cast: 256 };

const browser = await launchBrowser({ gpu: true, webgpu: !WEBGL, video: OUT, args: ['--disable-audio-output'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
const P = await ctx.newPage();
mark('video');
const errors = [];
P.on('pageerror', (e) => errors.push(e.message));
P.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`));
const wait = (ms) => P.waitForTimeout(ms);
const result = { ok: false, steps: [] };

/** the player's state, the tutorial message and the war phase */
const st = () => P.evaluate(() => {
  const g = window.__rw?.game;
  if (!g) return null;
  const s = g.debugState();
  return { self: s.self, tut: s.tut, phase: g.war?.war?.phase ?? '', team: g.w.team, remotes: s.remotes, summon: s.summon };
});
const tutStep = async () => (await st())?.tut?.step ?? '';
const setForced = (b) => P.evaluate((b) => { window.__rw.input.forced = b; }, b);
const tap = (b) => P.evaluate((b) => window.__rw.input.tap(b), b);
/** turns the camera (and so the walk) toward (x, z) */
const face = (x, z) => P.evaluate(([x, z]) => {
  const g = window.__rw.game, me = g.debugState().self;
  g.cam.yaw = Math.atan2(-(x - me.x), -(z - me.z));
}, [x, z]);
const key = async (code, hold = 60) => {
  await P.keyboard.down(code);
  await wait(hold);
  await P.keyboard.up(code);
};

/** walks to (x, z) through the waypoints (camera yaw + forward), until within r; jumps when stuck */
// (a walk stops when the step changes: the next chapter may have moved us, and its walk is the next one's)
async function walk(path, r = 1.5, ms = 40000) {
  const end = Date.now() + ms;
  const step0 = await tutStep();
  for (const [i, [x, z]] of path.entries()) {
    const last = i === path.length - 1;
    let prev = null, stuck = 0;
    for (;;) {
      if (Date.now() > end) throw new Error(`walk to ${x},${z} timed out`);
      const s = await st();
      if (s.tut?.step !== step0) return setForced(0);
      const d = Math.hypot(x - s.self.x, z - s.self.z);
      if (d < (last ? r : 2.5)) break;
      await face(x, z);
      stuck = prev && Math.hypot(prev.x - s.self.x, prev.z - s.self.z) < 0.15 ? stuck + 1 : 0;
      prev = s.self;
      await setForced(B.Fwd | (stuck > 3 ? B.Jump : 0));
      await wait(100);
    }
  }
  await setForced(0);
}

/** waits until the tutorial has left step id (it completed) */
async function done(id, ms = 30000) {
  await P.waitForFunction((id) => { const t = window.__rw?.game?.debugState().tut; return t && t.step !== id; }, id, { timeout: ms, polling: 100 });
  result.steps.push(id);
  mark(`step:${id}`);
}

/** aims at (x, y, z) and casts slot n (1-based) once: the key, then a click (the cast button's rising edge) */
async function castAt(n, p) {
  await P.evaluate(([p]) => {
    const g = window.__rw.game, me = g.debugState().self;
    g.debugAim = p;
    g.cam.yaw = Math.atan2(-(p[0] - me.x), -(p[2] - me.z));
  }, [p]);
  await key(`Digit${n}`);
  await setForced(B.Cast);
  await wait(130);
  await setForced(0);
}

/** the position of the nearest remote matching f (in the page) */
const remote = (team, near) => P.evaluate(([team, near]) => {
  const s = window.__rw.game.debugState();
  let best = null, bd = Infinity;
  for (const r of s.remotes) {
    if (r.team !== team || r.state === 9 || r.hp <= 0) continue;
    const d = Math.hypot(r.x - near[0], r.z - near[1]);
    if (d < bd) { bd = d; best = r; }
  }
  return best && bd < 6 ? best : null;
}, [team, near]);

/** casts that reached the page since the last call, from role-less ids (the scene's event list) */
const newCasts = (skill) => P.evaluate((skill) => {
  const ev = window.__rw.game.events;
  let n = 0;
  for (const m of ev) if (m.t === 'cast' && m.skill === skill && !m.__seen) { m.__seen = true; n++; }
  return n;
}, skill);

const shot = async (name) => {
  await P.screenshot({ path: `${OUT}/${name}.png` });
  mark(`shot:${name}`);
};

try {
  if (!WEBGL) await warmWebGPU(P, base);
  await P.goto(`${base}/${WEBGL ? '?webgl&' : '?'}debug&title=0`);
  result.renderer = await rendererString(P);
  console.log('renderer', result.renderer);
  await P.evaluate(() => localStorage.removeItem('ryoiki.tutorial.done'));
  await P.fill('.rm-name .rm-input', 'はじめての旅人');
  await wait(400);
  await P.click('.rm-name .rm-go');
  await P.waitForFunction(() => window.__rooms?.me, null, { timeout: 30000 });
  await P.waitForSelector('.rm-card-tutorial.rm-card-hot:not([disabled])', { timeout: 10000 });
  await wait(1500);
  await shot('0-lobby-card');
  await P.click('.rm-card-tutorial');
  mark('lobby:start');
  await P.waitForFunction(() => window.__rw?.game?.ready && window.__rw.game.debugState().tut, null, { timeout: 120000 });
  result.backend = await P.evaluate(() => window.__rw.game.debugState().backend);
  mark('inmatch');
  await wait(2500);
  if ((await tutStep()) !== 'move') throw new Error(`first step ${await tutStep()}`);

  // ---- chapter 1: 基本の動き (the first light ahead)
  await face(46, 84);
  await wait(1500);
  await shot('1-basics');
  await walk([[46, 84]], 2);
  await done('move');
  for (let i = 0; i < 40 && (await tutStep()) === 'look'; i++) {
    await P.evaluate(() => { window.__rw.game.cam.yaw += 0.25; });
    await wait(80);
  }
  await done('look');
  await tap(B.Jump);
  await done('jump');
  await walk([[46, 66], [46, 58]], 2);
  await done('hop');
  await tap(B.StepL);
  await done('step');
  await setForced(B.Crouch);
  await done('crouch');
  await setForced(0);
  await walk([[44, 50], [40, 42], [61, 30], [70, 26]], 2.5);
  await done('plateau');
  await walk([[61, 30], [40, 42], [60, 48], [86, 44], [89, 30], [107, 30], [112, 30]], 2.5, 60000);
  await done('bridge');

  // ---- chapter 2: 戦い方 (dummies at (124,24) and (126,36))
  await wait(800);
  const dummies = [[124, 24], [126, 36]];
  const dummyAt = async (i) => {
    const r = await remote(1, dummies[i]);
    return r ? [r.x, r.y + 1, r.z] : [dummies[i][0], 7.5, dummies[i][1]];
  };
  for (let i = 0; i < 12 && (await tutStep()) === 'aim'; i++) {
    await castAt(1, await dummyAt(i % 2));
    await wait(900);
  }
  await done('aim');
  await shot('2-combat');
  for (const n of [2, 3, 5, 7, 2, 3, 5, 7, 8]) {
    if ((await tutStep()) !== 'skills') break;
    await castAt(n, await dummyAt(0));
    await wait(1500);
  }
  await done('skills');
  for (let i = 0; i < 40 && (await tutStep()) === 'pw'; i++) {
    const s = await st();
    if (s.self.pw * 2 >= s.self.maxPw && !s.tut.sub) {
      await castAt([2, 3, 5, 7][i % 4], await dummyAt(i % 2));
      await wait(1300);
    } else await wait(1000);
  }
  await done('pw', 40000);
  // dodge: the caster's thunder lands where we stood; a step away as each cast shows
  await walk([[112, 30]], 2);
  await newCasts('thunder_push');
  let side = 0;
  for (const end = Date.now() + 45000; Date.now() < end && (await tutStep()) === 'dodge';) {
    if (await newCasts('thunder_push')) {
      await face(130, 44);
      await tap(side++ % 2 ? B.StepR : B.StepL);
      await wait(700);
      await shot('2-dodge');
    }
    await wait(60);
  }
  await done('dodge', 1000);
  for (let i = 0; i < 6 && (await tutStep()) === 'status'; i++) {
    await castAt(6, await dummyAt(1));
    await wait(2000);
  }
  await done('status');

  // ---- chapter 3: 大軍の中で (moved to the field)
  await wait(1500);
  await walk([[80, 108]], 1.2);
  await face(104, 108);
  await wait(2500);
  await shot('3-wall');
  await done('wall', 40000);
  // the barrage: run to the other spot as each circle shows
  await newCasts('fire_burst');
  const spots = [[80, 108], [84, 96]];
  let k = 0;
  for (const end = Date.now() + 50000; Date.now() < end && (await tutStep()) === 'barrage';) {
    if (await newCasts('fire_burst')) {
      k = 1 - k;
      await walk([spots[k]], 1.5, 6000);
      await wait(400);
      await shot('3-barrage');
    }
    await wait(60);
  }
  await done('barrage', 1000);
  // the marked enemy: aim at the one with 印 (the middle one) and fire everything
  for (let i = 0; i < 80 && (await tutStep()) === 'mark'; i++) {
    const m = await remote(1, [108, 105]);
    if (!m) { await wait(300); continue; }
    if (i === 4) await shot('3-mark');
    await castAt([8, 1, 3, 7, 1, 2][i % 6], [m.x, m.y + 1, m.z]);
    await wait(700);
  }
  await done('mark', 2000);
  // the front: the target is not drawn; the minimap's crossed blades are at the tutorial's front point
  await key('KeyM');
  await wait(1200);
  await shot('3-front');
  await key('KeyM');
  const front = (await st()).tut.target;
  await walk([[92, 100], [front[0] - 3, front[2] + 3]], 4, 60000);
  await done('front', 10000);

  // ---- chapter 4: 戦争の勝ち方 (moved home)
  await wait(1500);
  for (let i = 0; i < 80 && (await tutStep()) === 'gauge'; i++) {
    const sc = await remote(1, [56, 106]);
    if (!sc) { await wait(300); continue; }
    await castAt([1, 3, 2, 7, 1, 8][i % 6], [sc.x, sc.y + 1, sc.z]);
    await wait(700);
  }
  await done('gauge', 2000);
  await shot('4-gauge');
  await walk([[36, 121]], 1.5);
  await face(36, 124);
  await key('KeyX');
  await wait(3000);
  await shot('4-mine');
  await done('mine', 30000);
  await key('KeyX'); // stop mining (if still on)
  await walk([[44, 112]], 1.5);
  // the tower 3 m ahead (east) of us: inside the 5 m construction range and the step's 6 m light
  await P.evaluate(() => { const g = window.__rw.game, me = g.debugState().self; g.debugAim = [me.x + 3, me.y, me.z]; g.cam.yaw = -Math.PI / 2; });
  await key('KeyB');
  await wait(500);
  await key('Digit1');
  await wait(800);
  await shot('4-build');
  // the left click that places it (Input.click: the same onClick as a click in the locked view; a first real
  // click would only take the pointer lock)
  await P.evaluate(() => window.__rw.input.click());
  await done('build', 10000);
  await wait(1500);
  await shot('4-built');
  await P.evaluate(() => { window.__rw.game.debugAim = null; });
  await key('KeyB'); // build mode off (R in build mode turns the ghost)
  await wait(300);
  await key('KeyR');
  await P.waitForFunction(() => window.__rw.game.debugState().self.mounted, null, { timeout: 15000 });
  await walk([[56, 96], [70, 86]], 4, 30000);
  await shot('4-horse');
  await done('horse', 5000);
  await key('KeyR'); // off the horse
  await wait(1200);
  await walk([[28, 100]], 3, 30000);
  await key('KeyT');
  await wait(600);
  const row = await P.evaluate(() => [...document.querySelectorAll('.sm-row')].findIndex((r) => r.textContent.includes('霊騎兵')));
  if (row < 0) throw new Error('no 霊騎兵 row in the summon menu');
  await key(`Digit${row + 1}`);
  await done('summon', 20000);
  await wait(2500);
  await shot('4-summon');
  await key('KeyT');
  await done('unsummon', 20000);
  await wait(1200);
  await key('KeyF');
  await done('item', 10000);

  // ---- chapter 5: しあげの戦い
  mark('final');
  await wait(3000);
  let shotFinal = false;
  for (const end = Date.now() + 360000; Date.now() < end;) {
    const s = await st();
    if (s.phase !== 'active') break;
    const foes = s.remotes.filter((r) => r.team === 1 - s.team && r.state !== 9 && r.hp > 0);
    let to = null, d = Infinity;
    for (const r of foes) {
      const k = Math.hypot(r.x - s.self.x, r.z - s.self.z);
      if (k < d) { d = k; to = r; }
    }
    if (!to) {
      // toward the enemy base (the map's east, rotate180 of ours)
      await face(200 - 24, 200 - 100);
      await setForced(B.Fwd);
      await wait(250);
      continue;
    }
    if (d > 18) {
      await face(to.x, to.z);
      await setForced(B.Fwd);
      await wait(200);
      continue;
    }
    await setForced(0);
    if (!shotFinal && d < 16) {
      shotFinal = true;
      await shot('5-final');
    }
    await castAt([1, 2, 3, 1, 7, 5][Math.floor(Math.random() * 6)], [to.x, to.y + 1, to.z]);
    await wait(500);
  }
  await setForced(0);
  await P.waitForSelector('.k-modal.result.on', { timeout: 60000 });
  const tut = (await st()).tut;
  if (!tut?.done || tut.step !== 'end') throw new Error(`the end: ${JSON.stringify(tut)}`);
  result.steps.push('final');
  mark('step:final');
  await wait(2500);
  await shot('5-result');
  await P.waitForFunction(() => window.__rooms && !window.__rooms.inMatch, null, { timeout: 120000 });
  mark('lobby:back');
  await wait(2000);
  result.flag = await P.evaluate(() => localStorage.getItem('ryoiki.tutorial.done'));
  result.smallButton = await P.evaluate(() => !document.querySelector('.rm-card-hot') && !!document.querySelector('.rm-menu .rm-card-tutorial'));
  await shot('6-lobby-after');
  if (result.flag !== 'done' || !result.smallButton) throw new Error(`after: flag ${result.flag} small button ${result.smallButton}`);
  result.ok = true;
} catch (e) {
  result.error = String(e?.stack ?? e);
  console.error(e);
  await P.screenshot({ path: `${OUT}/fail.png` }).catch(() => {});
  result.lastState = await st().catch(() => null);
} finally {
  result.errors = errors.slice(0, 20);
  result.events = events;
  fs.writeFileSync(`${OUT}/events.json`, JSON.stringify(result, null, 1));
  const within = (p, ms) => Promise.race([p.catch(() => {}), new Promise((r) => setTimeout(r, ms))]);
  await within(ctx.close(), 30000); // the video is written here
  await within(browser.close(), 10000);
  console.log(JSON.stringify({ ok: result.ok, steps: result.steps.length, error: result.error?.split('\n')[0], renderer: result.renderer, backend: result.backend }));
}
process.exit(result.ok ? 0 : 1);
