// The practice range end to end on the real GPU (gpu.mjs: a private Xvfb, never a window).
// Needs bin/rooms on PORT (default 8990) with its match ports in 899x, e.g.
//   bin/rooms -http :8990 -addr :8991 -match-ports 8992-8995 -match-udp 8996-8999
//   OUT=<dir> node client/scripts/range-run.mjs
// From the room list's 「練習場」 button into the range; the style screen (P) in range mode picks every offered
// style, its default set and then 「残りの技」, and every skill of each set is cast at the dummies (Pw 無限 on); the
// script checks that each cast reached the server (its cast message) and that the meter counts. Then the dummy
// reset, the meter reset, the brace dummy and the walker, and 「練習場を出る」 back to the lobby. Stills only.
import fs from 'node:fs';
import { launchBrowser, rendererString, warmWebGPU } from './gpu.mjs';

const PORT = Number(process.env.PORT ?? 8990);
const OUT = process.env.OUT ?? 'range-run';
const WEBGL = process.env.WEBGL === '1';
fs.mkdirSync(OUT, { recursive: true });
const base = `http://localhost:${PORT}`;
const t0 = performance.now();
const mark = (k) => console.log(`[${((performance.now() - t0) / 1000).toFixed(1).padStart(6)}s] ${k}`);
const B = { Fwd: 1, Cast: 256 };

const browser = await launchBrowser({ gpu: true, webgpu: !WEBGL, args: ['--disable-audio-output'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
const P = await ctx.newPage();
const errors = [];
P.on('pageerror', (e) => errors.push(e.message));
P.on('console', (m) => m.type() === 'error' && errors.push(`console: ${m.text()}`));
const wait = (ms) => P.waitForTimeout(ms);
const result = { ok: false, styles: {}, missing: [] };

const st = () => P.evaluate(() => {
  const g = window.__rw?.game;
  if (!g) return null;
  const s = g.debugState();
  return { self: s.self, range: s.range, style: g.w.style, loadout: g.w.loadout, phase: g.war?.war?.phase ?? '', remotes: s.remotes };
});
const setForced = (b) => P.evaluate((b) => { window.__rw.input.forced = b; }, b);
const face = (x, z) => P.evaluate(([x, z]) => {
  const g = window.__rw.game, me = g.debugState().self;
  g.cam.yaw = Math.atan2(-(x - me.x), -(z - me.z));
}, [x, z]);
const key = async (code, hold = 60) => {
  await P.keyboard.down(code);
  await wait(hold);
  await P.keyboard.up(code);
};
async function walk(x, z, r = 1.5, ms = 30000) {
  const end = Date.now() + ms;
  let prev = null, stuck = 0;
  for (;;) {
    if (Date.now() > end) throw new Error(`walk to ${x},${z} timed out`);
    const s = await st();
    if (Math.hypot(x - s.self.x, z - s.self.z) < r) break;
    await face(x, z);
    stuck = prev && Math.hypot(prev.x - s.self.x, prev.z - s.self.z) < 0.15 ? stuck + 1 : 0;
    prev = s.self;
    await setForced(B.Fwd | (stuck > 3 ? 16 : 0));
    await wait(100);
  }
  await setForced(0);
}
/** the dummies' positions now (remotes of team 1) */
const dummies = () => P.evaluate(() => window.__rw.game.debugState().remotes.filter((r) => r.team === 1));
/** casts of skill seen in the page's message list since the last call */
const casts = (skill) => P.evaluate((skill) => {
  let n = 0;
  for (const m of window.__rw.game.events) if (m.t === 'cast' && m.skill === skill && !m.__seen) { m.__seen = true; n++; }
  return n;
}, skill);
/** aims at p and casts slot n (1-based): the key, a click, then waits for the body to be free again */
async function castAt(n, p) {
  await P.evaluate(([p]) => {
    const g = window.__rw.game, me = g.debugState().self;
    g.debugAim = p;
    g.cam.yaw = Math.atan2(-(p[0] - me.x), -(p[2] - me.z));
  }, [p]);
  await key(`Digit${n}`);
  await setForced(B.Cast);
  await wait(140);
  await setForced(0);
  await P.waitForFunction(() => window.__rw.game.debugState().self.state === 0, null, { timeout: 6000, polling: 50 }).catch(() => {});
  await wait(250);
}
const shot = async (name) => {
  await P.screenshot({ path: `${OUT}/${name}.png` });
  mark(`shot:${name}`);
};
/** picks style and a set (the default or 残りの技) in the range's style screen and applies it */
async function pick(style, rest, snap) {
  await key('KeyP');
  await P.waitForSelector('.k-modal.prep.on', { timeout: 5000 });
  const n = await P.evaluate(() => [...document.querySelectorAll('.prep-style')].length);
  if (n !== 8) throw new Error(`${n} styles in the picker`);
  // the style card: click the one whose index matches the offered order
  await P.evaluate((style) => {
    const offered = ['guardian', 'vanguard', 'pyromancer', 'frostbinder', 'stormcaller', 'ranger', 'infiltrator', 'mender'];
    document.querySelectorAll('.prep-style')[offered.indexOf(style)].click();
  }, style);
  await wait(200);
  if (rest) await P.click('.prep-rest');
  await wait(300);
  if (snap) await shot(snap);
  await P.click('.prep-ok');
  await P.waitForFunction(([style]) => window.__rw.game.w.style === style && !document.querySelector('.k-modal.prep.on'), [style], { timeout: 5000 });
  await wait(300);
}

try {
  if (!WEBGL) await warmWebGPU(P, base);
  await P.goto(`${base}/${WEBGL ? '?webgl&' : '?'}debug&title=0`);
  result.renderer = await rendererString(P);
  console.log('renderer', result.renderer);
  await P.evaluate(() => localStorage.setItem('ryoiki.tutorial.done', 'done'));
  await P.fill('.rm-name .rm-input', 'ためし手');
  await wait(400);
  await P.click('.rm-name .rm-go');
  await P.waitForFunction(() => window.__rooms?.me, null, { timeout: 30000 });
  await P.waitForSelector('.rm-card-range:not([disabled])', { timeout: 10000 });
  await wait(1200);
  await shot('range-1-lobby');
  await P.click('.rm-card-range');
  mark('lobby:range');
  await P.waitForFunction(() => window.__rw?.game?.ready && window.__rw.game.debugState().range, null, { timeout: 120000 });
  mark('inrange');
  await wait(2500);
  await P.waitForFunction(() => window.__rw.game.debugState().remotes.filter((r) => r.team === 1).length >= 14, null, { timeout: 15000 }).catch(() => {});
  result.dummies = (await dummies()).length;
  if (result.dummies !== 14) throw new Error(`${result.dummies} dummies`);
  // to the start, facing the dummies
  await walk(40, 100, 1.5);
  await P.click('.rng-pw');
  await P.waitForFunction(() => window.__rw.game.debugState().range?.pw === true, null, { timeout: 5000 });

  // the settings screen: H opens it (the pointer released, W does not walk), the hold box, Esc closes it
  await P.keyboard.press('KeyH');
  await P.waitForSelector('.k-modal.settings.on', { timeout: 5000 });
  const at0 = (await st()).self;
  await P.keyboard.down('KeyW');
  await wait(600);
  await P.keyboard.up('KeyW');
  const at1 = (await st()).self;
  result.settingsWalk = Math.hypot(at1.x - at0.x, at1.z - at0.z);
  if (result.settingsWalk > 0.2) throw new Error(`walked ${result.settingsWalk} m with the settings open`);
  await wait(300);
  await P.screenshot({ path: `${OUT}/settings-1-panel.png` });
  await P.click('.set-check input');
  result.holdAfterClick = await P.evaluate(() => localStorage.getItem('rw.holdRepeat'));
  await P.click('.set-check input');
  await P.keyboard.press('Escape');
  await P.waitForFunction(() => !document.querySelector('.k-modal.settings.on'), null, { timeout: 5000 });
  await P.click('.set-gear');
  await P.waitForSelector('.k-modal.settings.on', { timeout: 5000 });
  await P.keyboard.press('KeyH');
  await P.waitForFunction(() => !document.querySelector('.k-modal.settings.on'), null, { timeout: 5000 });
  await wait(300);
  await P.screenshot({ path: `${OUT}/settings-2-hud.png` });
  mark('settings');

  const STYLES = ['guardian', 'vanguard', 'pyromancer', 'frostbinder', 'stormcaller', 'ranger', 'infiltrator', 'mender'];
  const group = [62.6, 7.2, 107.4];
  let shotGroup = false, shotMeter = false;
  for (const style of STYLES) {
    for (const rest of [false, true]) {
      await pick(style, rest, style === 'pyromancer' && rest === false ? 'range-2-picker' : null);
      const s = await st();
      const melee = ['guardian', 'vanguard', 'infiltrator'].includes(style);
      // melee styles step up to the group; casters stay at 12 m
      await walk(melee ? 59.5 : 50, melee ? 107.4 : 104, 1.2);
      for (const [k, id] of s.loadout.entries()) {
        await casts(id); // forget older ones
        await castAt(k + 1, group);
        await wait(id.includes('rain') || id.includes('burst') || id.includes('storm') || id.includes('hail') ? 1500 : 200);
        let n = await casts(id);
        if (n === 0) {
          // refused (out of range after a dash, the body busy): once more at the nearest dummy
          const me = (await st()).self;
          const near = (await dummies()).sort((a, b) => Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z))[0];
          await castAt(k + 1, [near.x, near.y + 1, near.z]);
          await wait(1200);
          n = await casts(id);
        }
        (result.styles[style] ??= []).push(id);
        if (n === 0) {
          result.missing.push(`${style}:${id}`);
          console.log(`  no cast message for ${style} ${id}`);
        }
        if (!shotGroup && (id === 'fire_burst' || id === 'arrow_rain')) {
          await wait(400);
          shotGroup = true;
          await shot('range-3-group');
        }
      }
      if (!shotMeter && style === 'pyromancer' && rest) {
        shotMeter = true;
        await shot('range-4-meter');
      }
      mark(`${style}${rest ? ' rest' : ''}: ${s.loadout.join(',')}`);
    }
  }
  const r1 = (await st()).range;
  result.meter = r1.meter;
  if (!(r1.meter.total > 0 && r1.meter.hits > 0 && r1.meter.best >= 6)) throw new Error(`meter ${JSON.stringify(r1.meter)}`);
  // the brace dummy from the front (bolts stop) and the walker: a ranger shooting both
  await pick('ranger', false, null);
  await walk(44, 92, 1.5);
  const brace = (await dummies()).find((d) => Math.hypot(d.x - 54, d.z - 82) < 2);
  for (let i = 0; i < 3; i++) await castAt(1, [brace.x, brace.y + 1, brace.z]);
  await wait(150);
  await shot('range-5-brace');
  const walker = (await dummies()).find((d) => Math.abs(d.x - 66) < 1 && d.z > 112);
  if (!walker) throw new Error('no walker');
  const z0 = walker.z;
  await wait(1000);
  const w1 = (await dummies()).find((d) => d.id === walker.id);
  result.walkerMoved = Math.abs(w1.z - z0);
  if (result.walkerMoved < 1) throw new Error(`the walker moved ${result.walkerMoved} m`);
  for (let i = 0; i < 2; i++) await castAt(1, [w1.x, w1.y + 1, w1.z]);
  // reset the dummies and the meter
  const ids0 = (await dummies()).map((d) => d.id).sort().join();
  await P.click('.rng-reset');
  await P.waitForFunction((ids0) => window.__rw.game.debugState().remotes.filter((r) => r.team === 1).map((d) => d.id).sort().join() !== ids0, ids0, { timeout: 5000 });
  await P.click('.rng-clear');
  await P.waitForFunction(() => window.__rw.game.debugState().range?.meter.total === 0, null, { timeout: 5000 });
  await P.click('.rng-pw');
  await P.waitForFunction(() => window.__rw.game.debugState().range?.pw === false, null, { timeout: 5000 });
  // a refused key
  await key('KeyB');
  // leave
  // the game's own confirm (never the browser's): a native dialog would fail the run
  P.once('dialog', (d) => { errors.push(`native dialog: ${d.message()}`); d.dismiss(); });
  await P.click('.rng-quit');
  await P.waitForSelector('.k-confirm .k-confirm-yes', { timeout: 5000 });
  await shot('range-quit-confirm');
  // Esc is 続ける (still in the range), then the yes button leaves
  await P.keyboard.press('Escape');
  await P.waitForSelector('.k-confirm', { state: 'detached', timeout: 5000 });
  if (!(await P.evaluate(() => window.__rooms?.inMatch))) throw new Error('Esc on the confirm left the range');
  if (await P.evaluate(() => !!document.querySelector('.k-modal.settings.on'))) throw new Error('Esc on the confirm opened the settings');
  await P.click('.rng-quit');
  await P.click('.k-confirm .k-confirm-yes');
  await P.waitForFunction(() => window.__rooms && !window.__rooms.inMatch, null, { timeout: 30000 });
  mark('lobby:back');
  await P.waitForSelector('.rm-menu', { timeout: 10000 });
  result.notice = await P.evaluate(() => !!document.querySelector('.rm-menu .rm-notice')?.textContent.includes('練習場から戻りました'));
  // back on the main menu (not the room list), the notice there
  result.menu = await P.evaluate(() => !!document.querySelector('.rm-menu') && !document.querySelector('.rm-list'));
  result.ok = result.missing.length === 0 && result.menu && result.notice;
} catch (e) {
  result.error = String(e?.stack ?? e);
  console.error(e);
  await P.screenshot({ path: `${OUT}/fail.png` }).catch(() => {});
  result.lastState = await st().catch(() => null);
} finally {
  result.errors = errors.slice(0, 20);
  fs.writeFileSync(`${OUT}/result.json`, JSON.stringify(result, null, 1));
  const within = (p, ms) => Promise.race([p.catch(() => {}), new Promise((r) => setTimeout(r, ms))]);
  await within(ctx.close(), 30000);
  await within(browser.close(), 10000);
  console.log(JSON.stringify({ ok: result.ok, missing: result.missing, meter: result.meter, error: result.error?.split('\n')[0], renderer: result.renderer }));
}
process.exit(result.ok ? 0 : 1);
