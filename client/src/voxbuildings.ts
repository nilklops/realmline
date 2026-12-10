// Building models on the main thread: the grids and meshes are made in voxbuildmodel.ts, in a Web
// Worker (voxbuildings.worker.ts) when there is one, so a model build never stalls a frame; here
// they are only wrapped in geometry and cached (by type, team, size in grains with the height
// rounded up to 0.25 m, progress step, flag and a cage pillar's crack stage).
import * as THREE from 'three/webgpu';
import { type ModelArrays, type ModelJobMsg, type ModelReplyMsg, type ModelRequest, buildModelArrays, modelGrains, progressStep } from './voxbuildmodel';
import { arraysGeometry } from './voxlook';

export {
  TYPE_COLOUR, buildingVox, crackStage, flagTopM, flagVox, modelGrains, MODEL_HEIGHT_STEP_M, progressStep, roofHeightM, teamRgb,
  type ModelArrays, type ModelRequest,
} from './voxbuildmodel';

export interface BuildingModel {
  key: string;
  fine: THREE.BufferGeometry;
  /** the coarse model (2x2x2), shown beyond VOX.propCoarseM */
  far: THREE.BufferGeometry;
}

/**
 * Builds model meshes. `build` calls `done` once with the result (synchronously, or later from a
 * worker) and returns a cancel function; after cancel, `done` may still be called (a build that
 * had already started), and the caller drops that result.
 */
export interface ModelBuilder {
  build(req: ModelRequest, done: (res: ModelArrays) => void): () => void;
  dispose(): void;
}

/** builds on the calling thread, at once (tests; and the fallback without Worker) */
export const syncBuilder: ModelBuilder = {
  build(req, done) {
    done(buildModelArrays(req));
    return () => {};
  },
  dispose() {},
};

type Job = { req: ModelRequest; done: (r: ModelArrays) => void };

/**
 * A few workers running voxbuildings.worker.ts; each job goes to the one with the fewest jobs
 * waiting. If a worker fails, its jobs (and later ones) are built here instead.
 */
export class WorkerBuilder implements ModelBuilder {
  private readonly workers: { w: Worker; jobs: Map<number, Job> }[] = [];
  private nextId = 1;
  private broken = false;

  constructor(count = Math.max(1, Math.min(3, Math.floor((globalThis.navigator?.hardwareConcurrency ?? 4) / 3)))) {
    for (let i = 0; i < count; i++) {
      const w = new Worker(new URL('./voxbuildings.worker.ts', import.meta.url), { type: 'module' });
      const slot = { w, jobs: new Map<number, Job>() };
      w.onmessage = (e: MessageEvent<ModelReplyMsg>) => {
        const m = e.data;
        const job = slot.jobs.get(m.id);
        if (!job) return; // cancelled meanwhile
        slot.jobs.delete(m.id);
        if ('res' in m) job.done(m.res);
        else {
          console.warn('building model worker:', m.error);
          job.done(buildModelArrays(job.req));
        }
      };
      w.onerror = (e) => {
        console.warn('building model worker failed; building on the main thread', e.message);
        this.broken = true;
        const jobs = [...slot.jobs.values()];
        slot.jobs.clear();
        for (const j of jobs) j.done(buildModelArrays(j.req));
      };
      this.workers.push(slot);
    }
  }

  build(req: ModelRequest, done: (res: ModelArrays) => void): () => void {
    if (this.broken || this.workers.length === 0) return syncBuilder.build(req, done);
    const slot = this.workers.reduce((a, b) => (b.jobs.size < a.jobs.size ? b : a));
    const id = this.nextId++;
    slot.jobs.set(id, { req, done });
    slot.w.postMessage({ t: 'build', id, req } satisfies ModelJobMsg);
    return () => {
      if (!slot.jobs.delete(id)) return;
      slot.w.postMessage({ t: 'cancel', id } satisfies ModelJobMsg);
    };
  }

  dispose(): void {
    for (const s of this.workers) {
      s.w.terminate();
      s.jobs.clear();
    }
    this.workers.length = 0;
  }
}

/** a worker builder where Worker exists (the browser), else syncBuilder (tests under node) */
export function defaultModelBuilder(): ModelBuilder {
  return typeof Worker !== 'undefined' ? new WorkerBuilder() : syncBuilder;
}

const IDLE_KEEP = 24;

interface InFlight {
  waiters: Set<(m: BuildingModel) => void>;
  cancel: () => void;
}

/**
 * Model geometries cached by key (type, team, size in grains, progress step, flag, crack stage). Geometry is
 * local to the bottom centre of the model (modelGrains; the layer puts its top at the box's top).
 * `request` hands over a model with one reference taken, at once when cached, else when its build
 * is done; `release` returns the reference. Unreferenced models stay for reuse (the last
 * IDLE_KEEP) and are then freed. A build nobody waits for any more is cancelled, and its result
 * (if it comes anyway) is dropped without making geometry.
 */
export class BuildingModels {
  private live = new Map<string, { m: BuildingModel; refs: number }>();
  private idle = new Map<string, BuildingModel>();
  private inflight = new Map<string, InFlight>();
  private disposed = false;
  /** models made so far (results turned into geometry; for tests and the debug readout) */
  builds = 0;
  /** main-thread time spent turning results into geometry (ms, total; for the debug readout) */
  applyMs = 0;

  constructor(private readonly builder: ModelBuilder = defaultModelBuilder()) {}

  key(type: string, team: number, size: readonly number[], progress: number, flag = true, crack = 0): string {
    return `${type}|${team}|${modelGrains(size).join('x')}|${progressStep(progress)}|${flag ? 1 : 0}${crack ? `|c${crack}` : ''}`;
  }

  /** the cached model for `key` (one more reference), or null */
  acquire(key: string): BuildingModel | null {
    const e = this.live.get(key);
    if (e) {
      e.refs++;
      return e.m;
    }
    const m = this.idle.get(key);
    if (!m) return null;
    this.idle.delete(key);
    this.live.set(key, { m, refs: 1 });
    return m;
  }

  /**
   * The model, with a reference taken, to `cb`: now if cached (or built synchronously), else once
   * built (requests for one key share the build). Returns a cancel function (no `cb` after it).
   * `crack`: a cage pillar's crack stage (0 for every other kind).
   */
  request(type: string, team: number, size: readonly number[], progress: number, flag: boolean, cb: (m: BuildingModel) => void, crack = 0): () => void {
    const key = this.key(type, team, size, progress, flag, crack);
    const cached = this.acquire(key);
    if (cached) {
      cb(cached);
      return () => {};
    }
    let f = this.inflight.get(key);
    if (!f) {
      const req: ModelRequest = { type, team, n: modelGrains(size), step: progressStep(progress), flag, ...(crack ? { crack } : {}) };
      const nf: InFlight = { waiters: new Set(), cancel: () => {} };
      this.inflight.set(key, nf);
      nf.cancel = this.builder.build(req, (res) => this.arrive(key, nf, res));
      if (this.inflight.get(key) !== nf) {
        // a synchronous builder has delivered already (to no waiter yet): it is idle in the cache
        const now = this.acquire(key);
        if (now) cb(now);
        return () => {};
      }
      f = nf;
    }
    const fl = f;
    fl.waiters.add(cb);
    return () => {
      if (!fl.waiters.delete(cb) || fl.waiters.size > 0 || this.inflight.get(key) !== fl) return;
      this.inflight.delete(key);
      fl.cancel();
    };
  }

  /** request with a synchronous builder: the model now (tests) */
  get(type: string, team: number, size: readonly number[], progress: number, flag = true, crack = 0): BuildingModel {
    let out: BuildingModel | null = null;
    this.request(type, team, size, progress, flag, (m) => (out = m), crack);
    if (!out) throw new Error('BuildingModels.get needs a synchronous builder');
    return out;
  }

  /** builds waiting for a result */
  get pending(): number {
    return this.inflight.size;
  }

  /** models holding geometry (referenced, idle) */
  get counts(): { live: number; idle: number } {
    return { live: this.live.size, idle: this.idle.size };
  }

  private arrive(key: string, done: InFlight, res: ModelArrays): void {
    const f = this.inflight.get(key);
    if (this.disposed || !f) return; // cancelled: nobody wants it
    // a build cancelled and then asked for again: this result is the same model, so use it
    if (f !== done) f.cancel();
    this.inflight.delete(key);
    const t0 = performance.now();
    const m: BuildingModel = { key, fine: arraysGeometry(res.fine), far: arraysGeometry(res.far) };
    this.applyMs += performance.now() - t0;
    this.builds++;
    if (f.waiters.size === 0) {
      // a synchronous build, before its first waiter: kept for the caller to acquire
      this.idle.set(key, m);
      this.trimIdle();
      return;
    }
    this.live.set(key, { m, refs: f.waiters.size });
    for (const cb of [...f.waiters]) cb(m);
  }

  release(m: BuildingModel): void {
    const e = this.live.get(m.key);
    if (!e || e.m !== m || --e.refs > 0) return;
    this.live.delete(m.key);
    this.idle.set(m.key, m);
    this.trimIdle();
  }

  private trimIdle(): void {
    for (const [k, old] of this.idle) {
      if (this.idle.size <= IDLE_KEEP) break;
      this.idle.delete(k);
      this.free(old);
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const f of this.inflight.values()) f.cancel();
    this.inflight.clear();
    for (const { m } of this.live.values()) this.free(m);
    for (const m of this.idle.values()) this.free(m);
    this.live.clear();
    this.idle.clear();
    this.builder.dispose();
  }

  private free(m: BuildingModel): void {
    m.fine.dispose();
    m.far.dispose();
  }
}
