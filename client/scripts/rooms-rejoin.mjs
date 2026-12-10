// Battle rooms: a reload in the middle of a battle, on the real GPU (gpu.mjs: a private Xvfb, never a window).
// One player makes a 5 対 5 room and starts (bots fill); once the war is active the page reloads: it comes back to
// the room as the same player, 「戦いに戻る」 is offered, and pressing it rejoins the same character (the match's
// reconnect token, kept per ticket in sessionStorage). Needs bin/rooms on PORT (default 8930).
//   OUT=<dir> node client/scripts/rooms-rejoin.mjs
import fs from 'node:fs';
import { launchBrowser } from './gpu.mjs';

const PORT = Number(process.env.PORT ?? 8930);
const OUT = process.env.OUT ?? 'rooms-rejoin';
fs.mkdirSync(OUT, { recursive: true });
const browser = await launchBrowser({ gpu: true, args: ['--disable-audio-output'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
const page = await ctx.newPage();
const r = { ok: false };
try {
  await page.goto(`http://localhost:${PORT}/?webgl&debug&title=0`);
  await page.fill('.rm-name .rm-input', '戻る人');
  await page.click('.rm-name .rm-go');
  await page.waitForFunction(() => window.__rooms?.me, null, { timeout: 30000 });
  r.id = await page.evaluate(() => window.__rooms.me.id);
  await page.click('.rm-card-war'); // the menu's 戦争に出る: the room list
  await page.click('.rm-create');
  await page.click('.rm-make');
  await page.waitForFunction(() => window.__rooms?.room?.id > 0);
  await page.click('.rm-start');
  await page.waitForFunction(() => window.__rw?.game?.war?.war?.phase === 'active', null, { timeout: 120000 });
  r.before = await page.evaluate(() => ({ id: window.__rw.game.w.id, team: window.__rw.game.w.team }));
  await page.reload();
  await page.waitForFunction(() => window.__rooms?.room?.id > 0, null, { timeout: 30000 });
  r.sameId = (await page.evaluate(() => window.__rooms.me.id)) === r.id;
  await page.waitForSelector('.rm-rejoin', { timeout: 10000 });
  await page.screenshot({ path: `${OUT}/rejoin-offered.png` });
  await page.click('.rm-rejoin');
  await page.waitForFunction(() => window.__rw?.game?.ready, null, { timeout: 60000 });
  r.after = await page.evaluate(() => ({ id: window.__rw.game.w.id, team: window.__rw.game.w.team, rejoin: !!window.__rw.game.w.rejoin }));
  await page.waitForTimeout(2000);
  await page.screenshot({ path: `${OUT}/rejoined.png` });
  r.ok = r.sameId && r.after.id === r.before.id && r.after.team === r.before.team && r.after.rejoin;
} catch (e) {
  r.error = String(e).slice(0, 1200);
  await page.screenshot({ path: `${OUT}/fail.png` }).catch(() => {});
}
await browser.close();
console.log(JSON.stringify(r, null, 1));
process.exit(r.ok ? 0 : 1);
