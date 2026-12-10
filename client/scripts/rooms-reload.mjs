// Battle rooms: a reload (page.reload) or a closed and reopened tab at a given moment of a battle, on the real GPU
// (gpu.mjs: a private Xvfb, never a window). One player makes a 5 対 5 room and starts (bots fill); at MOMENT
// the page reloads (HOW=reload) or the tab is closed and a new one opened (HOW=reopen: localStorage kept,
// sessionStorage gone); the player must come back to the room as the same guest and, while the battle runs, get
// 「戦いに戻る」 that puts it back on its own seat (same character id and team).
//   MOMENT: starting (right after 開始), prep (出撃準備), war (the war is active), late (active, then away past the
//           match's 90 s reconnect reserve; WAIT_S seconds, default 100), after (the war is over, back in the room),
//           leave (reload in the war, then 部屋を出る, a new room and 開始: never refused for the old battle's seat)
//   PORT (default 8930): a bin/rooms. OUT=<dir> for screenshots.
//   MOMENT=prep HOW=reload node client/scripts/rooms-reload.mjs
import fs from 'node:fs';
import { launchBrowser } from './gpu.mjs';

const PORT = Number(process.env.PORT ?? 8930);
const MOMENT = process.env.MOMENT ?? 'prep';
const HOW = process.env.HOW ?? 'reload';
const WAIT_S = Number(process.env.WAIT_S ?? 100);
const OUT = process.env.OUT ?? `rooms-reload-${MOMENT}-${HOW}`;
fs.mkdirSync(OUT, { recursive: true });
const browser = await launchBrowser({ gpu: true, args: ['--disable-audio-output'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
let page = await ctx.newPage();
const r = { moment: MOMENT, how: HOW, ok: false };
const phase = () => page.evaluate(() => window.__rw?.game?.war?.war?.phase ?? null);
const errors = [];
const watch = (p) => p.on('console', (m) => { if (/ticket|入場券|参加できません/.test(m.text())) errors.push(m.text().slice(0, 200)); });
watch(page);
try {
  await page.goto(`http://localhost:${PORT}/?webgl&debug`);
  // the title (every page load): one click through, then the name
  await page.click('.rm-titlescr');
  await page.fill('.rm-name .rm-input', '戻る人');
  await page.click('.rm-name .rm-go');
  await page.waitForFunction(() => window.__rooms?.me, null, { timeout: 30000 });
  r.id = await page.evaluate(() => window.__rooms.me.id);
  await page.click('.rm-card-war'); // the menu's 戦争に出る: the room list
  await page.click('.rm-create');
  await page.click('.rm-make');
  await page.waitForFunction(() => window.__rooms?.room?.id > 0);
  await page.click('.rm-start');
  if (MOMENT !== 'starting') {
    const want = MOMENT === 'prep' ? ['preparation'] : MOMENT === 'after' ? null : ['active'];
    if (want) {
      await page.waitForFunction((w) => w.includes(window.__rw?.game?.war?.war?.phase), want, { timeout: 180000 });
      r.before = await page.evaluate(() => ({ id: window.__rw.game.w.id, team: window.__rw.game.w.team }));
    } else {
      await page.waitForFunction(() => window.__rooms && !window.__rooms.inMatch && window.__rooms.room?.state === 'waiting' && window.__rooms.room?.last,
        null, { timeout: 900000, polling: 1000 }); // preparation + a 10 min war + resolution
    }
  }
  r.phaseAtReload = await phase();
  if (HOW === 'reload') {
    if (MOMENT === 'late') {
      // away past the reserve: the page is gone (about:blank), then comes back
      await page.goto('about:blank');
      await page.waitForTimeout(WAIT_S * 1000);
      await page.goto(`http://localhost:${PORT}/?webgl&debug`);
    } else await page.reload();
  } else {
    await page.close();
    if (MOMENT === 'late') await new Promise((ok) => setTimeout(ok, WAIT_S * 1000));
    page = await ctx.newPage();
    watch(page);
    await page.goto(`http://localhost:${PORT}/?webgl&debug`);
  }
  // back: the title again; one click goes straight to the room (past the menu), the seat kept
  await page.waitForSelector('.rm-titlescr', { timeout: 30000 });
  await page.waitForFunction(() => window.__rooms?.room?.id > 0, null, { timeout: 30000 });
  r.titleAgain = true;
  await page.click('.rm-titlescr');
  await page.waitForSelector('.rm-room', { timeout: 10000 });
  r.straightToRoom = !(await page.$('.rm-menu'));
  if (!r.straightToRoom) throw new Error('the title led to the menu, not the room');
  r.sameId = (await page.evaluate(() => window.__rooms.me.id)) === r.id;
  if (MOMENT === 'leave') {
    await page.click('.rm-leave');
    await page.waitForFunction(() => window.__rooms?.room?.id === 0);
    await page.click('.rm-card-war'); // the menu's 戦争に出る: the room list
    await page.click('.rm-create');
    await page.click('.rm-make');
    await page.waitForFunction(() => window.__rooms?.room?.id > 1);
    await page.click('.rm-start');
    await page.waitForFunction(() => window.__rw?.game?.ready || document.querySelector('.rm-toast.on'), null, { timeout: 90000 });
    const toast = await page.evaluate(() => !window.__rw?.game?.ready && document.querySelector('.rm-toast.on')?.textContent);
    if (toast) throw new Error(`start refused: ${toast}`);
    r.after = await page.evaluate(() => ({ id: window.__rw.game.w.id, team: window.__rw.game.w.team }));
    r.ok = r.sameId;
  } else if (MOMENT === 'after') {
    await page.waitForTimeout(1500);
    r.room = await page.evaluate(() => ({ state: window.__rooms.room.state, battle: !!window.__rooms.room.battle }));
    r.ok = r.sameId && r.room.state === 'waiting' && !r.room.battle && !(await page.$('.rm-rejoin'));
  } else {
    await page.waitForSelector('.rm-rejoin', { timeout: 30000 });
    await page.screenshot({ path: `${OUT}/rejoin-offered.png` });
    await page.click('.rm-rejoin');
    await page.waitForFunction(() => window.__rw?.game?.ready || (window.__rooms && !window.__rooms.inMatch && document.querySelector('.rm-notice')),
      null, { timeout: 90000 });
    const back = await page.evaluate(() => !window.__rw?.game?.ready && document.querySelector('.rm-notice')?.textContent);
    if (back) throw new Error(`back in the room: ${back}`);
    r.after = await page.evaluate(() => ({ id: window.__rw.game.w.id, team: window.__rw.game.w.team, rejoin: !!window.__rw.game.w.rejoin }));
    r.phaseAfter = await phase();
    await page.waitForTimeout(2000);
    await page.screenshot({ path: `${OUT}/rejoined.png` });
    // starting: the reload came before the match was joined, so the first join is a plain one
    r.ok = r.sameId && (MOMENT === 'starting' ? r.after.id > 0 : r.after.id === r.before.id && r.after.team === r.before.team && r.after.rejoin);
  }
} catch (e) {
  r.error = String(e).slice(0, 1200);
  await page.screenshot({ path: `${OUT}/fail.png` }).catch(() => {});
}
if (errors.length) r.console = errors;
await browser.close();
console.log(JSON.stringify(r));
process.exit(r.ok && r.straightToRoom ? 0 : 1);
