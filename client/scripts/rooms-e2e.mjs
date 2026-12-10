// Battle rooms end to end on the real GPU (gpu.mjs: a private Xvfb, never a window).
// Needs bin/rooms on PORT (default 8930) with its static client and, for a short run, -dev-match-master (a master
// with a short preparation and war).
//   OUT=<dir> node client/scripts/rooms-e2e.mjs
// Two players: A (desktop 1280×720, the owner) and B (a phone, 844×390 touch). A makes a 5 対 5 room; B joins and
// switches side; A moves to the other side; both on opposite sides, bots shown. A presses 開始: 出撃準備, the war
// with bots to the result, back in the room (sides kept), and a second 開始 (both land in the match again).
// Writes events.json (ms from A's video start for each step), stills and A's / B's raw videos into OUT.
import fs from 'node:fs';
import { launchBrowser, rendererString } from './gpu.mjs';

const PORT = Number(process.env.PORT ?? 8930);
const OUT = process.env.OUT ?? 'rooms-e2e';
const SECOND = process.env.SECOND !== '0';
fs.mkdirSync(OUT, { recursive: true });
const base = `http://localhost:${PORT}`;
const t0 = performance.now();
const events = {};
const mark = (k) => {
  events[k] = Math.round(performance.now() - t0);
  console.log(`[${(events[k] / 1000).toFixed(1).padStart(6)}s] ${k}`);
};

const browser = await launchBrowser({ gpu: true, video: OUT, args: ['--disable-audio-output'] });
const ctxA = await browser.newContext({ viewport: { width: 1280, height: 720 } });
const A = await ctxA.newPage();
mark('videoA');
const ctxB = await browser.newContext({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
const B = await ctxB.newPage();
const errors = [];
for (const [n, p] of [['A', A], ['B', B]]) {
  p.on('pageerror', (e) => errors.push(`${n}: ${e.message}`));
  p.on('console', (m) => m.type() === 'error' && errors.push(`${n} console: ${m.text()}`));
}
const roomOf = (p) => p.evaluate(() => window.__rooms?.room);
const waitRoom = (p, f, arg, ms = 30000) => p.waitForFunction(f, arg, { timeout: ms });
const result = { ok: false };
try {
  // the room list and a name
  await A.goto(`${base}/?webgl&debug&title=0`);
  result.renderer = await rendererString(A);
  console.log('renderer', result.renderer);
  await A.fill('.rm-name .rm-input', '隊長あかね');
  await A.waitForTimeout(600);
  await A.click('.rm-name .rm-go');
  await waitRoom(A, () => window.__rooms?.me);
  await A.waitForTimeout(1500);
  mark('list');
  await A.click('.rm-card-war'); // the menu's 戦争に出る: the room list
  await A.click('.rm-create');
  await A.waitForTimeout(500);
  await A.fill('.rm-createform .rm-input', '夜の合戦');
  await A.waitForTimeout(800);
  await A.click('.rm-make');
  await waitRoom(A, () => window.__rooms?.room?.id > 0);
  mark('created');
  await A.screenshot({ path: `${OUT}/room-alone-desktop.png` });

  // B joins from its list (a phone), then switches side
  await B.goto(`${base}/?webgl&debug&title=0`);
  await B.fill('.rm-name .rm-input', 'ゆうと');
  await B.click('.rm-name .rm-go');
  await waitRoom(B, () => window.__rooms?.list?.length > 0);
  await B.click('.rm-card-war'); // the menu's 戦争に出る: the room list
  await B.waitForTimeout(500);
  await B.screenshot({ path: `${OUT}/list-phone.png` });
  await B.click('.rm-row .rm-join');
  await waitRoom(B, () => window.__rooms?.room?.id > 0);
  mark('joined');
  await A.waitForTimeout(2000);
  await B.click('.rm-col.side0 .rm-move'); // to 陣営A, next to the owner
  await waitRoom(A, () => window.__rooms.room.sides[0].players.length === 2);
  mark('switched');
  await A.waitForTimeout(2000);
  await A.click('.rm-col.side1 .rm-move'); // the owner moves to 陣営B: opposite sides
  await waitRoom(A, () => window.__rooms.room.sides[1].players.some((p) => p.id === window.__rooms.me.id));
  await A.waitForTimeout(800);
  const r0 = await roomOf(A);
  result.sides = r0.sides.map((s) => ({ players: s.players.map((p) => p.name), bots: s.bots }));
  if (r0.sides[0].bots !== 4 || r0.sides[1].bots !== 4) throw new Error(`bots shown ${JSON.stringify(result.sides)}`);
  await A.evaluate(() => window.__rooms.send({ t: 'chat', text: 'よろしく！' }));
  await A.waitForTimeout(1500);
  await A.screenshot({ path: `${OUT}/room-desktop.png` });
  await B.screenshot({ path: `${OUT}/room-phone.png` });
  mark('sides');

  // 開始 → 出撃準備 → the war → the result → back in the room
  const battle = async (n) => {
    await A.click('.rm-start');
    mark(`start${n}`);
    await Promise.all([A, B].map((p) => p.waitForFunction(() => window.__rw?.game?.ready, null, { timeout: 120000 })));
    mark(`inmatch${n}`);
    const w = await A.evaluate(() => ({ mode: window.__rw.game.w.mode, map: window.__rw.game.w.mapInfo?.id, team: window.__rw.game.w.team }));
    const wb = await B.evaluate(() => ({ team: window.__rw.game.w.team }));
    result[`battle${n}`] = { ...w, teamB: wb.team };
    if (w.team === wb.team) throw new Error(`same team in the match: ${w.team}`);
    return w;
  };
  await battle(1);
  await A.waitForTimeout(3000);
  await A.screenshot({ path: `${OUT}/prep-desktop.png` });
  await B.screenshot({ path: `${OUT}/prep-phone.png` });
  // the war: wait for active, then walk forward toward the middle
  const phase = (p) => p.evaluate(() => window.__rw?.game?.war?.war?.phase ?? '');
  result.prepPhase = await phase(A);
  await A.waitForFunction(() => window.__rw?.game?.war?.war?.phase === 'active', null, { timeout: 90000 });
  mark('active1');
  // A goes for the nearest enemy it sees (else the enemy base) and swings at it: the fight on A's screen
  for (const end = Date.now() + Number(process.env.FIGHT_MS ?? 24000); Date.now() < end;) {
    await A.evaluate(() => {
      const g = window.__rw.game, s = g.debugState(), me = s.self, team = g.w.team;
      const foes = s.remotes.filter((r) => r.team !== team && r.team < 2 && r.state !== 9);
      let to = null, d = Infinity;
      for (const r of foes) {
        const k = Math.hypot(r.x - me.x, r.z - me.z);
        if (k < d) { d = k; to = r; }
      }
      if (!to) {
        const b = g.w.mapInfo?.bases?.[1 - team];
        to = b ? { x: b[0] ?? b.x_m, z: b[1] ?? b.z_m } : { x: g.w.mapInfo.size / 2, z: g.w.mapInfo.size / 2 };
        d = Math.hypot(to.x - me.x, to.z - me.z);
      }
      g.cam.yaw = Math.atan2(-(to.x - me.x), -(to.z - me.z));
      window.__rw.input.forced = (d > 2.5 ? 1 : 0) | (d < 5 ? 1 << 8 : 0);
    });
    await A.waitForTimeout(150);
  }
  await A.evaluate(() => { window.__rw.input.forced = 0; });
  await A.screenshot({ path: `${OUT}/war-desktop.png` });
  mark('fight1');
  await A.waitForSelector('.k-modal.result.on', { timeout: 150000 });
  mark('result1');
  await A.waitForTimeout(2500);
  await A.screenshot({ path: `${OUT}/result-desktop.png` });
  await Promise.all([A, B].map((p) => p.waitForFunction(() => window.__rooms && !window.__rooms.inMatch, null, { timeout: 120000 })));
  mark('back1');
  await waitRoom(A, () => window.__rooms.room.state === 'waiting');
  await A.waitForTimeout(2500);
  const r1 = await roomOf(A);
  result.after = { state: r1.state, last: r1.last, sides: r1.sides.map((s) => s.players.map((p) => p.name)) };
  if (JSON.stringify(result.after.sides) !== JSON.stringify(result.sides.map((s) => s.players))) throw new Error(`sides changed: ${JSON.stringify(result.after)}`);
  await A.screenshot({ path: `${OUT}/back-desktop.png` });
  await B.screenshot({ path: `${OUT}/back-phone.png` });
  mark('backshown1');
  if (SECOND) {
    await battle(2);
    await A.waitForTimeout(4000);
    await A.screenshot({ path: `${OUT}/second-desktop.png` });
    mark('second');
  }
  result.ok = true;
} catch (e) {
  result.error = String(e).replace(/\u001b\[\d+m/g, '').slice(0, 1500);
  await A.screenshot({ path: `${OUT}/fail-A.png` }).catch(() => {});
  await B.screenshot({ path: `${OUT}/fail-B.png` }).catch(() => {});
}
result.errors = errors.slice(0, 30);
result.events = events;
const vA = await A.video()?.path();
const vB = await B.video()?.path();
await ctxA.close();
await ctxB.close();
await browser.close();
result.videoA = vA;
result.videoB = vB;
fs.writeFileSync(`${OUT}/e2e.json`, JSON.stringify(result, null, 1));
console.log(JSON.stringify(result, null, 1));
process.exit(result.ok ? 0 : 1);
