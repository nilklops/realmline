// Client-side movement prediction: the Go sim package compiled to Wasm
// (public/sim.wasm, built by `npm run wasm`). wasm_exec.js must be loaded
// first so globalThis.Go exists.

/** Input button bits; must match sim.Btn* in Go (checked by predict.test.ts). */
export const Btn = {
  Fwd: 1 << 0,
  Back: 1 << 1,
  Left: 1 << 2,
  Right: 1 << 3,
  Jump: 1 << 4,
  StepL: 1 << 5,
  StepR: 1 << 6,
  Crouch: 1 << 7,
  Cast: 1 << 8,
  /** M14: the horse key (on foot: the server starts the mount cast; mounted: get off) */
  Mount: 1 << 9,
  /** held Shift: sprint on foot while stamina lasts (sim/sprint.go) */
  Sprint: 1 << 10,
} as const;

/** state layout: X Y Z VY Yaw OnGround StepMs StepDirX StepDirZ Crouch PrevButtons Mounted RideV RideYaw HopWaitMs
 * StaminaUsed StaminaWaitMs Winded (sprint: StaminaUsed of tuning sprint.stamina_max spent, 0 = full) */
export const STATE_LEN = 18;
export const S = { X: 0, Y: 1, Z: 2, VY: 3, Yaw: 4, OnGround: 5, StepMs: 6, StepDirX: 7, StepDirZ: 8, Crouch: 9, PrevButtons: 10, Mounted: 11, RideV: 12, RideYaw: 13, HopWaitMs: 14,
  StaminaUsed: 15, StaminaWaitMs: 16, Winded: 17 } as const;
/** floats per box in simSetBoxes: minX minY minZ maxX maxY maxZ id */
export const BOX_LEN = 7;
/** Paged world (open world, sim.PageM / sim.PageN): page (i, j) covers x 256i..256i+256, z 256j..256j+256 */
export const PAGE_M = 256;
/** samples per page side; a page is PAGE_N² float32 heights, row-major by z, borders shared */
export const PAGE_N = PAGE_M + 1;

/** The globals wasm/main.go installs. Each returns null or an error string. */
export interface SimApi {
  simInit(height: Float32Array, n: number, size: number, cell: number, tuningJSON: string, configJSON: string): string | null;
  /** a paged world (open world) over the bounds [x0, x1] × [z0, z1] in world metres; no pages yet (they read 0) */
  simInitWorld(x0: number, z0: number, x1: number, z1: number, tuningJSON: string, configJSON: string): string | null;
  /** sets page (i, j) (absolute indices; PAGE_N² heights, copied) or clears it (null) */
  simSetPage(i: number, j: number, height: Float32Array | null): string | null;
  /** every page under the square of half-size r around (x, z) is set (an unpaged world: true); predict only then */
  simHasPages(x: number, z: number, r: number): boolean;
  simSetBoxes(boxes: Float32Array): string | null;
  simStep(state: Float32Array, input: Float32Array, mods: Float32Array): string | null;
}

interface GoRuntime {
  importObject: WebAssembly.Imports;
  run(instance: WebAssembly.Instance): Promise<void>;
}

/** Instantiates sim.wasm and returns its API once the Go main has installed it. */
export async function loadSim(wasm: BufferSource): Promise<SimApi> {
  const G = globalThis as unknown as { Go?: new () => GoRuntime } & Partial<SimApi> & { simReady?: boolean };
  if (!G.Go) throw new Error('wasm_exec.js is not loaded');
  const go = new G.Go();
  const { instance } = await WebAssembly.instantiate(wasm, go.importObject);
  void go.run(instance); // never resolves: main blocks forever serving calls
  if (!G.simReady || !G.simInit || !G.simSetBoxes || !G.simStep || !G.simInitWorld || !G.simSetPage || !G.simHasPages) {
    throw new Error('sim.wasm did not start');
  }
  return {
    simInit: G.simInit, simSetBoxes: G.simSetBoxes, simStep: G.simStep,
    simInitWorld: G.simInitWorld, simSetPage: G.simSetPage, simHasPages: G.simHasPages,
  };
}

/** the horse gear's multipliers (sim.RideMods; the horse message); 1 = the base horse */
export interface RideMods { speed: number; accel: number; turn: number }
export const BASE_RIDE: RideMods = { speed: 1, accel: 1, turn: 1 };

export interface Mods {
  speedMul: number;
  rooted: boolean;
  noStep: boolean;
  /** M14: absent = the base horse */
  ride?: RideMods;
}
export const NORMAL_MODS: Mods = { speedMul: 1, rooted: false, noStep: false };

/** One predicted body; step() runs exactly the server's sim.Step. */
export class Predictor {
  readonly state = new Float32Array(STATE_LEN);
  private readonly input = new Float32Array(3);
  private readonly mods = new Float32Array(6);

  constructor(private readonly api: SimApi) {}

  step(buttons: number, yaw: number, pitch: number, mods: Mods = NORMAL_MODS): void {
    this.input[0] = buttons;
    this.input[1] = yaw;
    this.input[2] = pitch;
    this.mods[0] = mods.speedMul;
    this.mods[1] = mods.rooted ? 1 : 0;
    this.mods[2] = mods.noStep ? 1 : 0;
    const r = mods.ride ?? BASE_RIDE;
    this.mods[3] = r.speed;
    this.mods[4] = r.accel;
    this.mods[5] = r.turn;
    const err = this.api.simStep(this.state, this.input, this.mods);
    if (err) throw new Error(err);
  }
}
