// Battle rooms: 「戦場を離れる」 on the real GPU (gpu.mjs: private Xvfb; never a window). Two players on side A
// of a 5 対 5 room; once the war is active the second one leaves from the settings screen (the kit confirm), comes
// back to its room (no 「戦いに戻る」), and the first one reads 「…が離脱、BOTが交代しました」 while a stand-in bot
// plays the same character. Needs bin/rooms on PORT (default 8930), best with -dev-match-master (a short
// preparation).
//   OUT=<dir> node client/scripts/rooms-leave.mjs
import fs from 'node:fs';
import { launchBrowser } from './gpu.mjs';

const PORT = Number(process.env.PORT ?? 8930);
const OUT = process.env.OUT ?? 'rooms-leave';
fs.mkdirSync(OUT, { recursive: true });
const browser = await launchBrowser({ gpu: true, args: ['--disable-audio-output'] });
const r = { ok: false };
const open = async (name) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${PORT}/?webgl&debug&title=0`);
  await page.fill('.rm-name .rm-input', name);
  await page.click('.rm-name .rm-go');
  await page.waitForFunction(() => window.__rooms?.me, null, { timeout: 30000 });
  return page;
};
const [a, b] = [await open('のこる人'), await open('はなれる人')];
try {
  await a.click('.rm-card-war');
  await a.click('.rm-create');
  await a.click('.rm-make');
  await a.waitForFunction(() => window.__rooms?.room?.id > 0);
  const rid = await a.evaluate(() => window.__rooms.room.id);
  await b.evaluate((id) => window.__rooms.send({ t: 'join', room: id }), rid);
  await b.waitForFunction((id) => window.__rooms?.room?.id === id, rid);
  await b.evaluate(() => window.__rooms.send({ t: 'side', team: 0 }));
  r.bId = await b.evaluate(() => window.__rooms.me.id);
  await a.waitForFunction(() => window.__rooms.room.sides?.[0]?.players?.length === 2);
  await a.click('.rm-start');
  for (const p of [a, b]) await p.waitForFunction(() => window.__rw?.game?.war?.war?.phase === 'active', null, { timeout: 180000 });
  const bChar = await b.evaluate(() => window.__rw.game.w.id);
  await b.waitForTimeout(1500);
  await b.keyboard.press('KeyH');
  await b.waitForSelector('.set-leave', { state: 'visible', timeout: 10000 });
  await b.click('.set-leave');
  await b.waitForSelector('.k-confirm', { timeout: 5000 });
  await b.screenshot({ path: `${OUT}/leave-confirm.png` });
  await b.click('.k-confirm-yes');
  await b.waitForFunction(() => !window.__rooms.inMatch && window.__rooms.screen === 'room', null, { timeout: 20000 });
  await b.waitForTimeout(1500);
  r.bRejoin = await b.evaluate(() => !!window.__rooms.room.rejoin);
  await b.screenshot({ path: `${OUT}/leave-room.png` });
  // a: the team line, and b's character now a bot with its own name
  await a.waitForFunction((id) => window.__rw.game.meta.get(id)?.bot === true, bChar, { timeout: 20000 });
  r.bAsBot = await a.evaluate((id) => ({ ...window.__rw.game.meta.get(id) }), bChar);
  r.line = await a.evaluate(() => window.__rw.game.log.lines.map((l) => l.text).filter((t) => t.includes('BOT')));
  await a.waitForTimeout(300);
  await a.screenshot({ path: `${OUT}/leave-team-msg.png` });
  r.ok = !r.bRejoin && r.bAsBot.bot && r.bAsBot.name !== 'はなれる人' && r.line.some((t) => t === 'はなれる人が離脱、BOTが交代しました');
} catch (e) {
  r.error = String(e).slice(0, 1200);
  await a.screenshot({ path: `${OUT}/fail-a.png` }).catch(() => {});
  await b.screenshot({ path: `${OUT}/fail-b.png` }).catch(() => {});
}
await browser.close();
console.log(JSON.stringify(r, null, 1));
process.exit(r.ok ? 0 : 1);
