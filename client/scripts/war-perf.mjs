// Where a 50 v 50 frame goes, on the real GPU (gpu.mjs: a private Xvfb, never a window). A vanguard fights in a
// dev-bot war_50 with the camera high above. Once it is in the fight:
//   - WINDOWS windows of WIN_SEC each: rAF deltas, the frame body's CPU (Game.enablePerf), per-section CPU
//     (Game.enableSections: perfhook.ts SectionPerf), draw calls / triangles, long frames (> 50 ms) and what the
//     sections and the CPU were in them
//   - a CDP CPU profile of PROFILE_SEC (self time by function, top entries; the raw .cpuprofile kept in OUT)
//   - a baseline: the rAF rate of an empty page in the same browser (is Xvfb capping the frame rate?)
//   - a CLIP_SEC clip of the fight (OUT/<TAG>.webm)
//   server: bin/server -http :8950 -addr :4550 -mode war_50 -map maps/shiramo_50 -dev-bots 99
//   OUT=<dir> TAG=before node client/scripts/war-perf.mjs [http://localhost:8950]
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { launchBrowser, rendererString } from './gpu.mjs';

const base = process.argv[2] ?? 'http://localhost:8950';
const EXTRA = process.env.EXTRA ?? ''; // extra query, e.g. &nopin
const OUT = resolve(process.env.OUT ?? 'war-perf');
const TAG = process.env.TAG ?? 'run';
const WIN_SEC = Number(process.env.WIN_SEC ?? 10);
const WINDOWS = Number(process.env.WINDOWS ?? 6);
const PROFILE_SEC = Number(process.env.PROFILE_SEC ?? 10);
const CLIP_SEC = Number(process.env.CLIP_SEC ?? 15);
const NEAR_M = Number(process.env.NEAR_M ?? 8);
const RAW = join(OUT, `raw-${TAG}`);
mkdirSync(RAW, { recursive: true });
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const q = (a, p) => a[Math.min(a.length - 1, Math.floor(p * a.length))];

const browser = await launchBrowser({ gpu: true, args: ['--disable-audio-output'] });
const out = { tag: TAG, windows: [] };

// the baseline: an empty page's rAF rate on this display
{
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const p = await ctx.newPage();
  await p.goto(`${base}/info`).catch(() => {});
  out.emptyPage = await p.evaluate(() => new Promise((res) => {
    const d = [];
    let last = performance.now();
    const f = (t) => { d.push(t - last); last = t; if (d.length < 300) requestAnimationFrame(f); else { d.sort((a, b) => a - b); res({ frames: d.length, medianMs: d[150], p95Ms: d[285] }); } };
    requestAnimationFrame(f);
  }));
  log('empty page rAF', JSON.stringify(out.emptyPage));
  await ctx.close();
}

const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, recordVideo: { dir: RAW, size: { width: 1280, height: 720 } } });
const page = await ctx.newPage();
const t0 = Date.now();
const ev = (f, a) => page.evaluate(f, a);
const errs = [];
page.on('pageerror', (e) => errs.length < 20 && errs.push(String(e).slice(0, 300)));
page.on('console', (m) => m.type() === 'error' && errs.length < 20 && errs.push(m.text().slice(0, 300)));
try {
  await page.goto(`${base}/?debug&webgl&perf${EXTRA}&style=vanguard&name=${encodeURIComponent('わたし')}`);
  await page.waitForFunction(() => window.__rw?.game?.ready, null, { timeout: 120000 });
  out.renderer = await rendererString(page);
  log('renderer', out.renderer);
  // the loaded game before the war (the bots stand at their bases): a near-empty-of-fighting scene for scale
  const until = Date.now() + 300000;
  while ((await ev(() => window.__rw.game.war.war?.phase ?? null)) !== 'active') {
    if (Date.now() > until) throw new Error('the war did not start');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(1000);
  }
  log('active');
  await ev(() => {
    const g = window.__rw.game, inp = window.__rw.input, team = g.w.team;
    let k = 0, tick = 0, stuckAt = null, stuckT = 0;
    const unstick = (b, me) => {
      if (!(b & 1)) return b;
      const t = performance.now();
      if (!stuckAt) { stuckAt = [me.x, me.z]; stuckT = t; return b; }
      if (t - stuckT < 1500) return b;
      const moved = Math.hypot(me.x - stuckAt[0], me.z - stuckAt[1]);
      stuckAt = [me.x, me.z];
      stuckT = t;
      return moved < 1 ? b | 16 | (Math.random() < 0.5 ? 4 : 8) : b;
    };
    window.__near = 0;
    window.__mt = setInterval(() => {
      const s = g.debugState(), me = s.self;
      const fx = -Math.sin(g.cam.yaw), fz = -Math.cos(g.cam.yaw);
      g.debugCamera = { pos: [me.x - fx * 16, me.y + 22, me.z - fz * 16], look: [me.x + fx * 6, me.y, me.z + fz * 6] };
      if (me.state === 9) { inp.forced = 0; return; }
      const foes = s.remotes.filter((r) => r.team !== team && r.team < 2 && r.state !== 9 && (r.kind === 0 || r.kind === undefined));
      let e = null, d = Infinity;
      for (const f of foes) {
        const fd = Math.hypot(f.x - me.x, f.z - me.z);
        if (fd < d) { d = fd; e = f; }
      }
      window.__near = foes.filter((f) => Math.hypot(f.x - me.x, f.z - me.z) < 40).length;
      if (!e) {
        const eb = (g.w.mapInfo?.bases ?? [[30, 125], [220, 125]])[1 - team];
        g.cam.yaw = Math.atan2(-(eb[0] - me.x), -(eb[1] - me.z));
        inp.forced = unstick(1, me);
        return;
      }
      g.cam.yaw = Math.atan2(-(e.x - me.x), -(e.z - me.z));
      let b = d > 2.2 ? 1 : 0;
      if (d < 4.5 && ++tick % 2 === 0 && me.state === 0) {
        k++;
        inp.slot = k % 8;
        b |= 256;
      }
      inp.forced = d > 4.5 ? unstick(b, me) : b;
    }, 60);
    window.__dts = [];
    let last = performance.now();
    const loop = (t) => { window.__dts.push([t, t - last]); last = t; requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
    window.__rw.game.setFxBudget(true);
    // new render pipelines (shader programs) made while the fight runs, by material / object
    const be = window.__rw.game.renderer.backend;
    window.__pipes = { n: 0, by: {} };
    const orig = be.createRenderPipeline.bind(be);
    be.createRenderPipeline = (ro, promises) => {
      const t = performance.now();
      const r = orig(ro, promises);
      const k = `${ro.material?.type}:${ro.material?.name || '-'}:${ro.object?.type}:${ro.object?.name || ro.object?.parent?.name || '-'}:${ro.context?.depth === false ? 'nodepth' : ''}${ro.camera?.isShadowCamera || ro.material?.isShadowPassMaterial ? 'shadow' : ''}`;
      const e = (window.__pipes.by[k] ??= { n: 0, ms: 0 });
      e.n++;
      e.ms += performance.now() - t;
      window.__pipes.n++;
      return r;
    };
    const op = be.createProgram.bind(be);
    be.createProgram = (prog) => {
      window.__pipes.programs = (window.__pipes.programs ?? 0) + 1;
      return op(prog);
    };
  });
  const reach = Date.now() + Number(process.env.REACH_SEC ?? 240) * 1000;
  while (Date.now() < reach && (await ev(() => window.__near)) < NEAR_M) await page.waitForTimeout(1000);
  log('in the fight', await ev(() => window.__near));
  out.clipFromSec = (Date.now() - t0) / 1000;
  await page.waitForTimeout(CLIP_SEC * 1000);
  await page.screenshot({ path: join(OUT, `${TAG}.png`) });

  // the CPU profile
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
  await cdp.send('Profiler.start');
  await page.waitForTimeout(PROFILE_SEC * 1000);
  const { profile } = await cdp.send('Profiler.stop');
  writeFileSync(join(OUT, `${TAG}.cpuprofile`), JSON.stringify(profile));
  {
    const byId = new Map(profile.nodes.map((n) => [n.id, n]));
    const self = new Map();
    const dt = profile.timeDeltas;
    for (let i = 0; i < profile.samples.length; i++) {
      const n = byId.get(profile.samples[i]);
      const cf = n.callFrame;
      const key = `${cf.functionName || '(anon)'} ${cf.url.split('/').pop()}:${cf.lineNumber + 1}`;
      self.set(key, (self.get(key) ?? 0) + (dt[i + 1] ?? 0) / 1000);
    }
    const total = [...self.values()].reduce((a, b) => a + b, 0);
    out.profileTop = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([k, ms]) => ({ fn: k, ms: +ms.toFixed(1), pct: +((ms / total) * 100).toFixed(1) }));
    out.profileTotalMs = +total.toFixed(0);
  }
  await cdp.detach();
  log('profile top', JSON.stringify(out.profileTop.slice(0, 12)));

  // a census of the scene in the fight: objects, visible meshes by material, transparent ones, shadow casters
  out.census = await ev(() => {
    const g = window.__rw.game, sc = g.scene;
    const c = { objects: 0, visibleMeshes: 0, transparent: 0, casters: 0, skinned: 0, sprites: 0, byKind: {} };
    sc.traverseVisible((o) => {
      c.objects++;
      if (o.isSprite) c.sprites++;
      if (!o.isMesh && !o.isSprite) return;
      c.visibleMeshes++;
      if (o.isSkinnedMesh) c.skinned++;
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      if (m?.transparent) c.transparent++;
      if (o.castShadow) c.casters++;
      const k = `${o.type}/${m?.type}${m?.transparent ? '/t' : ''}${o.castShadow ? '/cast' : ''}:${o.name || o.parent?.name || '-'}`;
      c.byKind[k] = (c.byKind[k] ?? 0) + 1;
    });
    c.byKind = Object.fromEntries(Object.entries(c.byKind).sort((a, b) => b[1] - a[1]).slice(0, 25));
    return c;
  }).catch((e) => String(e));
  log('census', JSON.stringify(out.census));
  // draws per frame by object name and pass (main / shadow), over 60 frames
  out.draws = await ev(() => new Promise((res) => {
    const be = window.__rw.game.renderer.backend, orig = be.draw.bind(be), by = {};
    let frames = 0;
    be.draw = (ro, info) => {
      const shadow = ro.camera?.isOrthographicCamera && ro.camera !== window.__rw.game.camera3;
      const k = `${shadow ? 'shadow' : 'main'}:${ro.object?.name || ro.object?.parent?.name || ro.object?.type}:${ro.material?.type}`;
      by[k] = (by[k] ?? 0) + 1;
      return orig(ro, info);
    };
    const f = () => {
      if (++frames < 60) return requestAnimationFrame(f);
      be.draw = orig;
      res(Object.fromEntries(Object.entries(by).map(([k, v]) => [k, +(v / 60).toFixed(1)]).sort((a, b) => b[1] - a[1]).slice(0, 30)));
    };
    requestAnimationFrame(f);
  })).catch((e) => String(e));
  log('draws', JSON.stringify(out.draws));

  for (let wi = 0; wi < WINDOWS; wi++) {
    await ev(() => { window.__dts.length = 0; window.__perf.reset(); window.__sec?.reset(); window.__pipes = { n: 0, by: {} }; });
    const w = { fromSec: (Date.now() - t0) / 1000, near: [], calls: [], tris: [] };
    const end = Date.now() + WIN_SEC * 1000;
    while (Date.now() < end) {
      await page.waitForTimeout(1000);
      const s = await ev(() => ({ near: window.__near, ...window.__rw.renderStats() }));
      w.near.push(s.near);
      w.calls.push(s.calls);
      w.tris.push(s.triangles);
    }
    const r = await ev(() => ({ gpu: window.__perf.gpu.slice(), timer: window.__perf.timerAvailable, dts: window.__dts.slice(), cpu: window.__perf.cpu.slice(), secs: window.__sec?.frames.slice() ?? [], sum: window.__sec?.summary() ?? {}, pipes: window.__pipes }));
    w.gpu = r.gpu;
    w.timer = r.timer;
    w.pipelines = r.pipes.n;
    w.programs = r.pipes.programs ?? 0;
    w.pipelineTop = Object.entries(r.pipes.by).sort((a, b) => b[1].ms - a[1].ms).slice(0, 8).map(([k, v]) => `${k} n${v.n} ${v.ms.toFixed(0)}ms`);
    w.load = readFileSync('/proc/loadavg', 'utf8').split(' ').slice(0, 3).join(' ');
    w.toSec = (Date.now() - t0) / 1000;
    const dts = r.dts.slice(2).map((d) => d[1]);
    w.frames = dts.length;
    w.dts = dts;
    w.cpu = r.cpu.map((c) => c[1]);
    w.sections = r.sum;
    // long frames: the rAF delta > 50 ms, matched to the frame body that ran in it (the cpu entry starting nearest)
    w.long = [];
    for (const [t, d] of r.dts.slice(2)) {
      if (d <= 50) continue;
      let bi = -1, bd = Infinity;
      for (let i = 0; i < r.cpu.length; i++) {
        const dd = Math.abs(r.cpu[i][0] - t);
        if (dd < bd) { bd = dd; bi = i; }
      }
      const sec = bi >= 0 ? r.secs[bi] : null;
      const top = sec ? Object.entries(sec).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `${k}:${v.toFixed(1)}`) : [];
      w.long.push({ dt: +d.toFixed(1), cpu: bi >= 0 ? +r.cpu[bi][1].toFixed(1) : null, top });
    }
    out.windows.push(w);
    const sd = dts.slice().sort((a, b) => a - b), sc = w.cpu.slice().sort((a, b) => a - b);
    log(`win ${wi}`, JSON.stringify({ frames: w.frames, med: q(sd, 0.5)?.toFixed(1), p95: q(sd, 0.95)?.toFixed(1), cpuMed: q(sc, 0.5)?.toFixed(1), cpuP95: q(sc, 0.95)?.toFixed(1), long: w.long.length, near: w.near, calls: w.calls[0], tris: w.tris[0], pipelines: w.pipelines, programs: w.programs, load: w.load }));
    log('  pipelines', JSON.stringify(w.pipelineTop));
  }
  const gpu = out.windows.flatMap((w) => w.gpu).sort((a, b) => a - b);
  const dts = out.windows.flatMap((w) => w.dts).sort((a, b) => a - b), cpu = out.windows.flatMap((w) => w.cpu).sort((a, b) => a - b);
  const sec = out.windows.reduce((a, w) => a + (w.toSec - w.fromSec), 0);
  const longs = out.windows.flatMap((w) => w.long);
  // the sections, averaged over the windows
  const secNames = new Set(out.windows.flatMap((w) => Object.keys(w.sections)));
  const sections = {};
  for (const k of secNames) {
    const ws = out.windows.map((w) => w.sections[k]).filter(Boolean);
    const m = (f) => +(ws.reduce((a, s) => a + f(s), 0) / ws.length).toFixed(2);
    sections[k] = { mean: m((s) => s.mean), p50: m((s) => s.p50), p95: m((s) => s.p95), max: +Math.max(...ws.map((s) => s.max)).toFixed(1) };
  }
  const allCalls = out.windows.flatMap((w) => w.calls), allTris = out.windows.flatMap((w) => w.tris), allNear = out.windows.flatMap((w) => w.near);
  out.summary = {
    frames: dts.length, seconds: +sec.toFixed(1), fps: +(dts.length / sec).toFixed(1),
    frameMedianMs: +q(dts, 0.5).toFixed(2), frameP95Ms: +q(dts, 0.95).toFixed(2), frameP99Ms: +q(dts, 0.99).toFixed(2),
    cpuMedianMs: +q(cpu, 0.5).toFixed(2), cpuP95Ms: +q(cpu, 0.95).toFixed(2),
    gpuMedianMs: gpu.length ? +q(gpu, 0.5).toFixed(2) : null, gpuP95Ms: gpu.length ? +q(gpu, 0.95).toFixed(2) : null, gpuTimer: out.windows[0]?.timer,
    loadAvg: out.windows.map((w) => w.load),
    longFrames: longs.length, longPerMin: +((longs.length / sec) * 60).toFixed(1),
    drawCalls: Math.round(allCalls.reduce((a, b) => a + b, 0) / allCalls.length), triangles: Math.round(allTris.reduce((a, b) => a + b, 0) / allTris.length),
    pipelinesPerSec: +(out.windows.reduce((a, w) => a + w.pipelines, 0) / sec).toFixed(1),
    foesWithin40m: +(allNear.reduce((a, b) => a + b, 0) / allNear.length).toFixed(1),
  };
  out.sections = Object.fromEntries(Object.entries(sections).sort((a, b) => b[1].mean - a[1].mean));
  out.longFrames = longs;
  log('summary', JSON.stringify(out.summary));
  log('sections', JSON.stringify(out.sections));
} catch (e) {
  out.error = String(e).slice(0, 800);
  log('error', out.error);
} finally {
  await ctx.close();
  await browser.close();
}
const vid = readdirSync(RAW).find((f) => f.endsWith('.webm'));
if (vid && out.clipFromSec && process.env.CLIP !== '0') {
  const ff = `${process.env.HOME}/.cache/ms-playwright/ffmpeg-1011/ffmpeg-linux`;
  execFileSync(ff, ['-y', '-ss', String(out.clipFromSec), '-t', String(CLIP_SEC), '-i', join(RAW, vid), '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '2M', join(OUT, `${TAG}.webm`)], { stdio: 'ignore' });
}
rmSync(RAW, { recursive: true, force: true });
for (const w of out.windows) { delete w.dts; delete w.cpu; delete w.gpu; }
out.errors = errs;
writeFileSync(join(OUT, `${TAG}.json`), JSON.stringify(out, null, 1));
log('done');
process.exit(0); // the private Xvfb child keeps the event loop alive
