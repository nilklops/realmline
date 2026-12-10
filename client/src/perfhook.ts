// ?perf: per-frame cost of the game frame, read by client/scripts/motion-perf.mjs as window.__perf.
// Display-independent numbers (the GPU runs draw on a private Xvfb display that caps wall-clock fps):
//   cpu    [startMs, costMs]: performance.now around the frame body (sim/anim update + renderer.render submission)
//   draws  renderer.info { calls, triangles } of that frame
//   gpu    ms per frame from EXT_disjoint_timer_query_webgl2 around renderer.render (WebGL2 backend only;
//          empty on WebGPU or when the extension is missing; timerAvailable says which)

/** per-frame samples; stops recording at `cap` entries (a ?perf tab left open does not grow without bound) */
export class FramePerf {
  readonly cpu: [number, number][] = [];
  readonly draws: { calls: number; triangles: number }[] = [];
  readonly gpu: number[] = [];
  timerAvailable = false;

  constructor(private readonly cap = 200_000) {}

  frame(start: number, end: number, info: { drawCalls: number; triangles: number }): void {
    if (this.cpu.length >= this.cap) return;
    this.cpu.push([start, end - start]);
    this.draws.push({ calls: info.drawCalls, triangles: info.triangles });
  }

  gpuSample(ms: number): void {
    if (this.gpu.length < this.cap) this.gpu.push(ms);
  }

  reset(): void {
    this.cpu.length = 0;
    this.draws.length = 0;
    this.gpu.length = 0;
  }
}

interface TimerExt { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number }

/** one TIME_ELAPSED query around each render; results are read back (without blocking) on later frames */
export class GlFrameTimer {
  private readonly pending: WebGLQuery[] = [];
  private open: WebGLQuery | null = null;

  private constructor(private readonly gl: WebGL2RenderingContext, private readonly ext: TimerExt) {}

  /** null when the context has no EXT_disjoint_timer_query_webgl2 */
  static create(gl: WebGL2RenderingContext | undefined): GlFrameTimer | null {
    const ext = gl?.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null | undefined;
    return gl && ext ? new GlFrameTimer(gl, ext) : null;
  }

  begin(): void {
    // a backlog means results are not coming back: skip this frame rather than queue without bound
    if (this.open || this.pending.length >= 8) return;
    const q = this.gl.createQuery();
    if (!q) return;
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, q);
    this.open = q;
  }

  end(): void {
    if (!this.open) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.pending.push(this.open);
    this.open = null;
  }

  /** hands each finished query's GPU time (ms) to `out`; a disjoint event drops the pending results */
  poll(out: (ms: number) => void): void {
    const gl = this.gl;
    const disjoint = !!gl.getParameter(this.ext.GPU_DISJOINT_EXT);
    while (this.pending.length) {
      const q = this.pending[0];
      if (!disjoint && !gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
      this.pending.shift();
      if (!disjoint) out(Number(gl.getQueryParameter(q, gl.QUERY_RESULT)) / 1e6);
      gl.deleteQuery(q);
    }
  }
}

/**
 * ?perf: where a frame's CPU time goes, by named section. lap(name) charges the time since the previous lap (or
 * begin) to `name`; add(name, ms) charges time measured elsewhere (e.g. a snapshot decoded between frames, which
 * counts towards the next frame). end() closes the frame: each section's per-frame total is kept (up to `cap`
 * frames), so a script can read medians, p95 and the share of the long frames.
 */
export class SectionPerf {
  /** per frame: section -> ms (a section absent that frame is 0) */
  readonly frames: Record<string, number>[] = [];
  private cur: Record<string, number> = {};
  private t = 0;

  constructor(private readonly cap = 20_000) {}

  begin(): void {
    this.t = performance.now();
  }

  lap(name: string): void {
    const n = performance.now();
    this.cur[name] = (this.cur[name] ?? 0) + (n - this.t);
    this.t = n;
  }

  add(name: string, ms: number): void {
    this.cur[name] = (this.cur[name] ?? 0) + ms;
  }

  end(): void {
    if (this.frames.length < this.cap) this.frames.push(this.cur);
    this.cur = {};
  }

  reset(): void {
    this.frames.length = 0;
  }

  /** per section over the kept frames: mean, median, p95 and max (ms) */
  summary(): Record<string, { mean: number; p50: number; p95: number; max: number }> {
    const names = new Set<string>();
    for (const f of this.frames) for (const k in f) names.add(k);
    const out: Record<string, { mean: number; p50: number; p95: number; max: number }> = {};
    const n = this.frames.length;
    for (const k of names) {
      const v = this.frames.map((f) => f[k] ?? 0).sort((a, b) => a - b);
      const q = (p: number) => v[Math.min(n - 1, Math.floor(p * n))];
      out[k] = { mean: v.reduce((a, b) => a + b, 0) / n, p50: q(0.5), p95: q(0.95), max: v[n - 1] };
    }
    return out;
  }
}
