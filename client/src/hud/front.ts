// The front indicator (mass-war spec, round "front indicator"): where the two armies meet, from the positions
// the client knows — every ally (and me), the enemies the server lets us see and the radar's contacts. A grid of
// cell_m cells over the map counts each side; a cell whose circle of r_m holds at least min_each of both sides is a
// clash, scored by the smaller side. The strongest clashes (local maxima, at most `marks`, r_m apart) become pulsing
// marks on the minimap; the largest ally group (most allies within group_r_m, at least group_min) gets a ring with
// its head count and an arrow to the nearest clash. Recomputed at most every update_ms (the minimap redraws faster
// and only draws the last result). Allocation-free after the first update on a map.
import { FXT, type FrontTuning } from '../master';
import type { MarkCtx } from './minimap';

/** a clash mark: centre (world m: the mean of the bodies in its circle) and score (the smaller side's count) */
export interface FrontMark { x: number; z: number; score: number }

export class FrontMap {
  /** the clash marks, strongest first (nMarks of them are valid) */
  readonly marks: FrontMark[];
  nMarks = 0;
  /** the largest ally group: its centre and head count (0: none), and the unit direction to the nearest clash (0, 0: none) */
  group = { x: 0, z: 0, n: 0, dx: 0, dz: 0 };
  private readonly n: number;
  private readonly cell: number;
  /** per cell: allies, enemies, and the sums of x and z over both sides (centroids) and over allies */
  private readonly ally: Int16Array;
  private readonly enemy: Int16Array;
  private readonly sx: Float32Array;
  private readonly sz: Float32Array;
  private readonly ax: Float32Array;
  private readonly az: Float32Array;
  private readonly score: Int16Array;
  /** cell offsets (di, dj pairs) of the clash circle and the group circle */
  private readonly win: Int8Array;
  private readonly gwin: Int8Array;
  /** the cell of each mark taken */
  private readonly markCell: Int32Array;

  constructor(readonly size: number, private readonly cfg: FrontTuning = FXT.front) {
    this.cell = cfg.cell_m;
    this.n = Math.max(1, Math.ceil(size / cfg.cell_m));
    const c = this.n * this.n;
    this.ally = new Int16Array(c);
    this.enemy = new Int16Array(c);
    this.sx = new Float32Array(c);
    this.sz = new Float32Array(c);
    this.ax = new Float32Array(c);
    this.az = new Float32Array(c);
    this.score = new Int16Array(c);
    this.win = FrontMap.window(cfg.r_m / cfg.cell_m);
    this.gwin = FrontMap.window(cfg.group_r_m / cfg.cell_m);
    this.markCell = new Int32Array(cfg.marks);
    this.marks = Array.from({ length: cfg.marks }, () => ({ x: 0, z: 0, score: 0 }));
  }

  /** whether cell (i, j) of score s is a local maximum of its 3×3 (a tie goes to the lower index) */
  private peak(i: number, j: number, s: number): boolean {
    const n = this.n, k = j * n + i;
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        const ii = i + di, jj = j + dj;
        if ((!di && !dj) || ii < 0 || jj < 0 || ii >= n || jj >= n) continue;
        const ko = jj * n + ii, o = this.score[ko];
        if (o > s || (o === s && ko < k)) return false;
      }
    }
    return true;
  }

  /** the cell offsets whose centres lie within r cells of a cell's centre */
  private static window(r: number): Int8Array {
    const k = Math.ceil(r), out: number[] = [];
    for (let dj = -k; dj <= k; dj++) for (let di = -k; di <= k; di++) if (di * di + dj * dj <= r * r + 1e-9) out.push(di, dj);
    return Int8Array.from(out);
  }

  /** starts a new count */
  begin(): void {
    this.ally.fill(0);
    this.enemy.fill(0);
    this.sx.fill(0);
    this.sz.fill(0);
    this.ax.fill(0);
    this.az.fill(0);
  }

  /** one known body (world m); ally = on my side */
  add(x: number, z: number, ally: boolean): void {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    const n = this.n, c = (v: number) => Math.max(0, Math.min(n - 1, Math.floor(v / this.cell)));
    const k = c(z) * n + c(x);
    if (ally) {
      this.ally[k]++;
      this.ax[k] += x;
      this.az[k] += z;
    } else this.enemy[k]++;
    this.sx[k] += x;
    this.sz[k] += z;
  }

  /** scores the cells and picks the clash marks and the largest ally group */
  finish(): void {
    const { n, win, gwin, score, ally, enemy, cfg } = this;
    let gBest = 0, gx = 0, gz = 0;
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        let a = 0, e = 0;
        for (let w = 0; w < win.length; w += 2) {
          const ii = i + win[w], jj = j + win[w + 1];
          if (ii < 0 || jj < 0 || ii >= n || jj >= n) continue;
          a += ally[jj * n + ii];
          e += enemy[jj * n + ii];
        }
        score[j * n + i] = a >= cfg.min_each && e >= cfg.min_each ? Math.min(a, e) : 0;
        let g = 0, sx = 0, sz = 0;
        for (let w = 0; w < gwin.length; w += 2) {
          const ii = i + gwin[w], jj = j + gwin[w + 1];
          if (ii < 0 || jj < 0 || ii >= n || jj >= n) continue;
          const k = jj * n + ii;
          g += ally[k];
          sx += this.ax[k];
          sz += this.az[k];
        }
        if (g > gBest) {
          gBest = g;
          gx = sx / g;
          gz = sz / g;
        }
      }
    }
    // marks: the strongest local maximum (ties go to the lower index) not within r_m of a mark already taken, again
    this.nMarks = 0;
    const marks = this.marks, cells = this.markCell, rc2 = (cfg.r_m / this.cell) ** 2;
    while (this.nMarks < marks.length) {
      let best = -1, bs = 0;
      for (let k = 0; k < n * n; k++) {
        const s = score[k];
        if (s <= bs) continue;
        const i = k % n, j = (k - i) / n;
        if (!this.peak(i, j, s)) continue;
        let near = false;
        for (let q = 0; q < this.nMarks && !near; q++) {
          const c = cells[q], ci = c % n, cj = (c - ci) / n;
          near = (ci - i) ** 2 + (cj - j) ** 2 < rc2;
        }
        if (near) continue;
        best = k;
        bs = s;
      }
      if (best < 0) break;
      // the circle's centroid over both sides
      const i = best % n, j = (best - i) / n;
      let cnt = 0, sx = 0, sz = 0;
      for (let w = 0; w < win.length; w += 2) {
        const ii = i + win[w], jj = j + win[w + 1];
        if (ii < 0 || jj < 0 || ii >= n || jj >= n) continue;
        const q = jj * n + ii;
        cnt += ally[q] + enemy[q];
        sx += this.sx[q];
        sz += this.sz[q];
      }
      const m = marks[this.nMarks];
      cells[this.nMarks++] = best;
      m.x = sx / cnt;
      m.z = sz / cnt;
      m.score = bs;
    }
    const gr = this.group;
    gr.n = gBest >= cfg.group_min ? gBest : 0;
    gr.x = gx;
    gr.z = gz;
    gr.dx = gr.dz = 0;
    if (gr.n) {
      let best = Infinity;
      for (let q = 0; q < this.nMarks; q++) {
        const dx = marks[q].x - gx, dz = marks[q].z - gz, d = Math.hypot(dx, dz);
        if (d < best && d > 1e-3) {
          best = d;
          gr.dx = dx / d;
          gr.dz = dz / d;
        }
      }
    }
  }
}

const CLASH = '#ffb347', CLASH_HOT = '#ff5a3a';

/**
 * Draws the front over the map image (side W px for a map of side S m): each clash a translucent disc of radius
 * r_m with a ring pulsing out of it (pulse_ms period; a clash of 5 a side or more is red) with crossed strokes at its centre; the largest ally group a
 * ring in my team colour with an arrow toward its nearest clash. `colour` my team's colour.
 */
export function drawFront(ctx: MarkCtx, f: FrontMap, W: number, S: number, now: number, colour: string, cfg: FrontTuning = FXT.front): void {
  const k = W / S, ph = (now % cfg.pulse_ms) / cfg.pulse_ms;
  for (let q = 0; q < f.nMarks; q++) {
    const m = f.marks[q], x = m.x * k, y = m.z * k;
    const hot = m.score >= 5, R = Math.max(16, cfg.r_m * k);
    // the clash area: a steady translucent disc, and a ring pulsing outward from it
    ctx.globalAlpha = 0.28;
    ctx.fillStyle = hot ? CLASH_HOT : CLASH;
    ctx.beginPath();
    ctx.arc(x, y, R, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 0.95 * (1 - ph);
    ctx.strokeStyle = hot ? CLASH_HOT : CLASH;
    ctx.lineWidth = hot ? 6 : 5;
    ctx.beginPath();
    ctx.arc(x, y, R * (0.8 + 0.6 * ph), 0, Math.PI * 2);
    ctx.stroke();
    // crossed blades: dark under light
    ctx.globalAlpha = 1;
    const s = 11;
    for (const [lw, c] of [[8, '#141720'], [4, hot ? '#ffe0c8' : '#fff1c4']] as const) {
      ctx.strokeStyle = c;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(x - s, y - s); ctx.lineTo(x + s, y + s);
      ctx.moveTo(x + s, y - s); ctx.lineTo(x - s, y + s);
      ctx.stroke();
    }
  }
  const g = f.group;
  if (g.n) {
    const x = g.x * k, y = g.z * k, r = Math.max(14, cfg.group_r_m * k * 0.6);
    ctx.globalAlpha = 0.85;
    ctx.strokeStyle = '#141720';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = colour;
    ctx.lineWidth = 4;
    ctx.stroke();
    if (g.dx || g.dz) {
      // an arrow from the ring's rim toward the nearest clash
      const ax = x + g.dx * (r + 4), ay = y + g.dz * (r + 4), bx = x + g.dx * (r + 30), by = y + g.dz * (r + 30);
      const px = -g.dz, py = g.dx;
      for (const [lw, c] of [[9, '#141720'], [5, colour]] as const) {
        ctx.strokeStyle = c;
        ctx.fillStyle = c;
        ctx.lineWidth = lw;
        ctx.beginPath();
        ctx.moveTo(ax, ay); ctx.lineTo(bx - g.dx * 6, by - g.dz * 6);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(bx + g.dx * 2, by + g.dz * 2); ctx.lineTo(bx - g.dx * 12 + px * 10, by - g.dz * 12 + py * 10); ctx.lineTo(bx - g.dx * 12 - px * 10, by - g.dz * 12 - py * 10); ctx.closePath();
        ctx.fill();
        if (lw === 9) ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }
  ctx.globalAlpha = 1;
}
