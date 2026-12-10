// A lost WebGL context (perf baseline, cause 8): three's renderer stops drawing for good when the browser takes the
// context away (a driver reset, the GPU process restarted, too many contexts), and the canvas stays blank while the
// game runs on. The page cannot rebuild three's GPU state in place, so the way back is to open the page again; the
// session token brings the player back into the same match.
export function watchContextLoss(canvas: HTMLCanvasElement, onLost: (why: string) => void): () => void {
  let fired = false;
  const h = (e: Event): void => {
    // (three's own listener has already kept the default from running)
    if (fired) return;
    fired = true;
    onLost(`${CONTEXT_LOST}: ${(e as WebGLContextEvent).statusMessage || 'unknown reason'}`);
  };
  canvas.addEventListener('webglcontextlost', h, false);
  return () => canvas.removeEventListener('webglcontextlost', h, false);
}

/** the start of the reason watchContextLoss reports (main.ts words its message by it) */
export const CONTEXT_LOST = 'webgl context lost';

/**
 * Whether the page may reopen itself now: at most `max` times within `withinMs` (a context that is lost again and
 * again must not turn into a reload loop). `times`: the earlier reopen times (ms), which this appends `now` to
 * when it allows one.
 */
export function mayReopen(times: number[], now: number, max = 3, withinMs = 120000): boolean {
  const recent = times.filter((t) => now - t < withinMs);
  times.length = 0;
  times.push(...recent);
  if (recent.length >= max) return false;
  times.push(now);
  return true;
}
