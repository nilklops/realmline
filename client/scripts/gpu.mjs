// Shared browser launch for the end-to-end scripts in this directory.
//   launchBrowser({ gpu, video, webgpu, args })
//     gpu    false: Chromium on SwiftShader (software GL), headless.
//            true:  headful Chromium on the real GPU (ANGLE/EGL) on a private Xvfb display, so no window opens
//                   on your desktop (GPU_WINDOW=1: use your own display instead). Under WSL2 the child gets
//                   GALLIUM_DRIVER=d3d12 (and MESA_D3D12_DEFAULT_ADAPTER_NAME from GPU_ADAPTER, default NVIDIA).
//     webgpu with gpu: also expose WebGPU through Dawn's OpenGL ES backend (WebGPU compatibility mode).
//            Without it a page without ?webgl falls back to WebGL2.
//     args   extra Chromium switches (e.g. ['--disable-audio-output']: a fake audio sink, so Web Audio runs on Xvfb)
//     video  a directory path: every context made with browser.newContext() records a 25 fps webm
//            there (Playwright recordVideo); false/undefined: no video.
//   rendererString(page) -> the WebGL renderer string, to check which GPU renders.
// Chromium: CHROME=<path>, else Playwright's own (npx playwright-core install chromium).
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import { spawn } from 'node:child_process';

const CHROME = process.env.CHROME ?? chromium.executablePath();
const WSL = (() => {
  try {
    return /microsoft/i.test(fs.readFileSync('/proc/version', 'utf8'));
  } catch {
    return false;
  }
})();
const gpuEnv = () => (WSL ? { GALLIUM_DRIVER: 'd3d12', MESA_D3D12_DEFAULT_ADAPTER_NAME: process.env.GPU_ADAPTER ?? 'NVIDIA' } : {});

export async function launchBrowser({ gpu = false, video = false, webgpu = false, args = [] } = {}) {
  const browser = await chromium.launch(
    gpu
      ? {
          executablePath: CHROME,
          headless: false,
          args: ['--enable-quic', '--use-gl=angle', '--use-angle=gl-egl', '--ozone-platform=x11', '--ignore-gpu-blocklist',
            ...(webgpu ? ['--enable-unsafe-webgpu', '--use-webgpu-adapter=opengles'] : []), ...args],
          env: { ...process.env, ...offscreenDisplay(), ...gpuEnv() },
        }
      : {
          executablePath: CHROME,
          args: ['--enable-quic', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
        },
  );
  if (video) {
    const nc = browser.newContext.bind(browser);
    browser.newContext = (opts = {}) => nc({ ...opts, recordVideo: { dir: video, size: opts.viewport ?? { width: 1280, height: 720 } } });
  }
  return browser;
}

/** the unmasked WebGL renderer of the page's GPU process (e.g. "ANGLE (...)") */
export const rendererString = (page) =>
  page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    return gl && ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl ? gl.getParameter(gl.RENDERER) : 'no webgl';
  });

/**
 * With launchBrowser({ gpu: true, webgpu: true }): the first WebGPU adapter request of a browser comes back
 * null while Dawn's GL backend starts, and three then falls back to WebGL2. Call this on `page` before
 * opening the game: it asks for an adapter on a stub page of `origin` (a secure origin, so navigator.gpu
 * exists) until one comes back. Throws if none does.
 */
export async function warmWebGPU(page, origin) {
  const url = new URL('/__warm-webgpu', origin).href;
  await page.route(url, (rt) => rt.fulfill({ contentType: 'text/html', body: '<!doctype html><title>warm</title>' }));
  await page.goto(url);
  const ok = await page.evaluate(async () => {
    for (let i = 0; i < 10; i++) {
      if (await navigator.gpu?.requestAdapter({ featureLevel: 'compatibility' })) return true;
      await new Promise((r) => setTimeout(r, 300));
    }
    return false;
  });
  await page.unroute(url);
  if (!ok) throw new Error('no WebGPU adapter (launch with webgpu: true)');
}

/**
 * GPU runs draw on a private Xvfb display by default, so no browser window pops up on your desktop.
 * Set GPU_WINDOW=1 to use your own display instead. One Xvfb per node process, killed on exit.
 */
let xvfbDisplay = null;
function offscreenDisplay() {
  if (process.env.GPU_WINDOW === '1') return {};
  if (!xvfbDisplay) {
    let n = Number(process.env.XVFB_DISPLAY ?? 90);
    while (fs.existsSync(`/tmp/.X11-unix/X${n}`) || fs.existsSync(`/tmp/.X${n}-lock`)) n++;
    // XVFB_SIZE=WxH: a bigger screen for pages wider than 1920×1080
    const xv = spawn('Xvfb', [`:${n}`, '-screen', '0', `${process.env.XVFB_SIZE ?? '1920x1080'}x24`, '-nolisten', 'tcp'], { stdio: 'ignore' });
    process.on('exit', () => xv.kill());
    for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { xv.kill(); process.exit(130); });
    const wait = new Int32Array(new SharedArrayBuffer(4));
    for (let i = 0; i < 100 && !fs.existsSync(`/tmp/.X11-unix/X${n}`); i++) Atomics.wait(wait, 0, 0, 50);
    xvfbDisplay = `:${n}`;
  }
  return { DISPLAY: xvfbDisplay, WAYLAND_DISPLAY: '' };
}
