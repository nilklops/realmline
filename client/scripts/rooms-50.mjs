// Battle rooms: a 50 対 50 start with bots, on the real GPU (gpu.mjs: a private Xvfb, never a window).
// One player makes a 50 対 50 room and presses 開始; the match fills 99 army bots. Once the war is active, the
// match server's CPU (/proc/<pid>/stat utime+stime, every match process child of bin/rooms) is sampled for
// SAMPLE_S seconds, with the page's frame rate. Needs bin/rooms on PORT (default 8930) and its pid in ROOMS_PID.
//   OUT=<dir> ROOMS_PID=<pid> node client/scripts/rooms-50.mjs
import fs from 'node:fs';
import { launchBrowser, rendererString } from './gpu.mjs';

const PORT = Number(process.env.PORT ?? 8930);
const OUT = process.env.OUT ?? 'rooms-50';
const ROOMS_PID = Number(process.env.ROOMS_PID);
const SAMPLE_S = Number(process.env.SAMPLE_S ?? 30);
fs.mkdirSync(OUT, { recursive: true });
const base = `http://localhost:${PORT}`;
const HZ = 100; // USER_HZ
const children = () => {
  const out = [];
  for (const d of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const st = fs.readFileSync(`/proc/${d}/stat`, 'utf8');
      const f = st.slice(st.lastIndexOf(')') + 2).split(' ');
      if (Number(f[1]) === ROOMS_PID) out.push(Number(d));
    } catch { /* gone */ }
  }
  return out;
};
const cpu = (pid) => {
  const st = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
  const f = st.slice(st.lastIndexOf(')') + 2).split(' ');
  return (Number(f[11]) + Number(f[12])) / HZ;
};
const rss = (pid) => Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? 0) / 1024;

const browser = await launchBrowser({ gpu: true, args: ['--disable-audio-output'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
const page = await ctx.newPage();
const r = { ok: false };
try {
  await page.goto(`${base}/?webgl&debug&title=0`);
  r.renderer = await rendererString(page);
  await page.fill('.rm-name .rm-input', '大将');
  await page.click('.rm-name .rm-go');
  await page.waitForFunction(() => window.__rooms?.me, null, { timeout: 30000 });
  await page.click('.rm-card-war'); // the menu's 戦争に出る: the room list
  await page.click('.rm-create');
  await page.click('.rm-createform .rm-segb[data-mode="war_50"]');
  await page.click('.rm-make');
  await page.waitForFunction(() => window.__rooms?.room?.per === 50, null, { timeout: 10000 });
  r.botsShown = await page.evaluate(() => window.__rooms.room.sides.map((s) => s.bots));
  await page.screenshot({ path: `${OUT}/room-50.png` });
  const t0 = Date.now();
  await page.click('.rm-start');
  await page.waitForFunction(() => window.__rw?.game?.ready, null, { timeout: 180000 });
  r.loadS = (Date.now() - t0) / 1000;
  r.map = await page.evaluate(() => window.__rw.game.w.mapInfo?.id);
  await page.waitForFunction(() => window.__rw?.game?.war?.war?.phase === 'active', null, { timeout: 180000 });
  r.activeS = (Date.now() - t0) / 1000;
  r.players = await page.evaluate(() => window.__rw.game.war.war?.players);
  const pids = children();
  r.matchPids = pids;
  const c0 = pids.map(cpu), w0 = Date.now();
  let frames = 0;
  await page.evaluate(() => { window.__fc = 0; const f = () => { window.__fc++; requestAnimationFrame(f); }; requestAnimationFrame(f); });
  await page.waitForTimeout(SAMPLE_S * 1000);
  frames = await page.evaluate(() => window.__fc);
  const wall = (Date.now() - w0) / 1000;
  r.cpu = pids.map((p, i) => ({ pid: p, cores: +((cpu(p) - c0[i]) / wall).toFixed(3), rssMB: +rss(p).toFixed(0) }));
  r.fps = +(frames / wall).toFixed(1);
  r.roomsCpu = +(cpu(ROOMS_PID)).toFixed(2);
  await page.screenshot({ path: `${OUT}/war-50.png` });
  r.ok = r.players?.[0] === 50 && r.players?.[1] === 50;
} catch (e) {
  r.error = String(e).slice(0, 1200);
  await page.screenshot({ path: `${OUT}/fail-50.png` }).catch(() => {});
}
await browser.close();
fs.writeFileSync(`${OUT}/rooms-50.json`, JSON.stringify(r, null, 1));
console.log(JSON.stringify(r, null, 1));
process.exit(r.ok ? 0 : 1);
