// Battle rooms: the 出撃準備 view of one war map on the real GPU (gpu.mjs: a private Xvfb, never a window).
// Makes a room (MODE, MAP), presses 開始 and shoots the preparation view at QUALITY (high|mid|low), WebGL2 or WebGPU.
//   PORT=8930 MODE=war_15 MAP=shoro_15 QUALITY=high WEBGPU=0 OUT=<dir> node client/scripts/rooms-terrain.mjs
// Writes prep-<map>-<quality>-<backend>.png/.json (the console errors and the scene's meshes). Note: WEBGPU=1 here is
// Dawn's compat mode over GL; the missing-ground bug (look/sun.ts placeholder) showed only on core WebGPU (Windows
// Chrome/Edge on D3D12), so a clean run here does not clear a WebGPU-only shader failure.
import fs from 'node:fs';
import { launchBrowser, rendererString, warmWebGPU } from './gpu.mjs';

const PORT = Number(process.env.PORT ?? 8930);
const MODE = process.env.MODE ?? 'war_15', MAP = process.env.MAP ?? 'shoro_15', Q = process.env.QUALITY ?? 'high';
const WEBGPU = process.env.WEBGPU === '1';
const OUT = process.env.OUT ?? 'rooms-terrain';
fs.mkdirSync(OUT, { recursive: true });
const base = `http://localhost:${PORT}`;
const browser = await launchBrowser({ gpu: true, webgpu: WEBGPU, args: ['--disable-audio-output'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
await ctx.addInitScript((q) => localStorage.setItem('ryoiki.quality', q), Q);
const A = await ctx.newPage();
const errors = [];
A.on('pageerror', (e) => errors.push(e.message));
A.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errors.push(m.type() + ': ' + m.text()));
const tag = `${MAP}-${Q}-${WEBGPU ? 'webgpu' : 'webgl'}`;
const res = { tag };
try {
  if (WEBGPU) await warmWebGPU(A, base);
  await A.goto(`${base}/?${WEBGPU ? '' : 'webgl&'}debug&title=0`);
  res.renderer = await rendererString(A);
  await A.fill('.rm-name .rm-input', 'テスト');
  await A.click('.rm-name .rm-go');
  await A.waitForFunction(() => window.__rooms?.me, null, { timeout: 30000 });
  await A.evaluate(([mode, map]) => window.__rooms.send({ t: 'create', name: 'terrain', mode, map, fill: true }), [MODE, MAP]);
  await A.waitForFunction(() => window.__rooms?.room?.id > 0, null, { timeout: 30000 });
  await A.waitForTimeout(500);
  await A.evaluate(() => window.__rooms.send({ t: 'start' }));
  await A.waitForFunction(() => window.__rw?.game?.ready, null, { timeout: 120000 });
  await A.waitForTimeout(Number(process.env.WAIT_MS ?? 6000));
  // close the 出撃準備 panel (the default build): the view behind it
  await A.keyboard.press('p');
  await A.waitForTimeout(1500);
  res.info = await A.evaluate(() => {
    const g = window.__rw.game;
    const out = { mode: g.w.mode, map: g.w.mapInfo?.id, phase: g.war?.war?.phase, backend: g.renderer?.backend?.isWebGPUBackend ? 'webgpu' : 'webgl2' };
    const sc = g.scene;
    if (sc) {
      const kids = [];
      sc.traverse((o) => { if (o.isMesh && kids.length < 400) kids.push({ n: o.name || o.constructor.name, v: o.visible, ro: o.renderOrder, mat: o.material?.type, tr: o.material?.transparent, dw: o.material?.depthWrite, y: +o.position.y.toFixed(2), cnt: o.geometry?.index?.count ?? o.geometry?.attributes?.position?.count }); });
      out.meshes = kids;
    }
    return out;
  });
  await A.screenshot({ path: `${OUT}/prep-${tag}.png` });
  res.ok = true;
} catch (e) {
  res.error = String(e);
  await A.screenshot({ path: `${OUT}/fail-${tag}.png` }).catch(() => {});
}
res.nerr = errors.length;
res.errors = [...new Set(errors)].slice(0, 30);
fs.writeFileSync(`${OUT}/prep-${tag}.json`, JSON.stringify(res, null, 1));
console.log(JSON.stringify({ ...res, info: { ...res.info, meshes: res.info?.meshes?.length } }));
await browser.close();
process.exit(0);
