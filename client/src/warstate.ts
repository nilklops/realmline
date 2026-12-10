// The war-layer state the client mirrors from the server's reliable JSON:
// war (phase, gauges, result), territory grid, boxes (exactly World.Boxes,
// passed on to the Wasm sim), buildings, econ, crystal node reserves and pending trade offers. A
// (re)joiner is sent all of them, so applying them restores the scene.
import { decodeRows } from './hud/minimap';
import type { WarMsg } from './hud/war';
import { type BoxJSON, type BoxesMsg, type BuildingJSON, boxesForSim } from './protocol';

export interface SimBoxes {
  simSetBoxes(b: Float32Array): string | null | undefined | void;
}

export interface Offer {
  req: string;
  from: number;
  n: number;
}

type Msg = { t: string; [k: string]: unknown };

export class WarState {
  war: WarMsg | null = null;
  territory: Uint8Array | null = null;
  terrVersion = 0;
  boxes: BoxJSON[] = [];
  buildings: BuildingJSON[] = [];
  econ: { held: number; budget: number; warehouse: number } | null = null;
  offers: Offer[] = [];
  /** crystal node reserves by node ID (nodes{left}); a node missing here still has its map reserve */
  nodeLeft: Record<string, number> = {};
  /** this war's placements we have seen: mine by type, my team's by type (non-rebuildable caps) */
  placedByMe: Record<string, number> = {};
  placedByTeam: Record<string, number> = {};
  private seen = new Set<number>();
  private myId = 0;
  private myTeam = 0;

  constructor(readonly grid: number) {}

  setSelf(id: number, team: number): void {
    this.myId = id;
    this.myTeam = team;
  }

  /** forget everything (a new character: not a rejoin) */
  reset(): void {
    this.war = null;
    this.territory = null;
    this.terrVersion++;
    this.boxes = [];
    this.buildings = [];
    this.econ = null;
    this.offers = [];
    this.nodeLeft = {};
    this.resetPlaced();
  }

  private resetPlaced(): void {
    this.placedByMe = {};
    this.placedByTeam = {};
    this.seen.clear();
  }

  /** applies one message; false if it is not a war-layer message */
  apply(m: Msg, sim: SimBoxes): boolean {
    switch (m.t) {
      case 'war': {
        const w = m as unknown as WarMsg;
        // the site resets with the war: placements count from the next Active
        if (w.phase === 'queue' || w.phase === 'preparation') this.resetPlaced();
        this.war = w;
        return true;
      }
      case 'territory':
        this.territory = decodeRows(m.rows as number[][], (m.grid as number) || this.grid);
        this.terrVersion++;
        return true;
      case 'boxes': {
        const b = m as unknown as BoxesMsg;
        // keep: the map's props stay as they are, the rest (buildings, gates) is replaced
        const all: BoxesMsg = b.keep ? { t: 'boxes', boxes: [...this.boxes.slice(0, b.keep), ...b.boxes] } : b;
        sim.simSetBoxes(boxesForSim(all));
        this.boxes = all.boxes;
        return true;
      }
      case 'buildings':
        this.buildings = (m.list as BuildingJSON[]) ?? [];
        for (const b of this.buildings) {
          if (this.seen.has(b.id)) continue;
          this.seen.add(b.id);
          if (b.owner === this.myId) this.placedByMe[b.type] = (this.placedByMe[b.type] ?? 0) + 1;
          if (b.team === this.myTeam) this.placedByTeam[b.type] = (this.placedByTeam[b.type] ?? 0) + 1;
        }
        return true;
      case 'econ':
        this.econ = { held: m.held as number, budget: m.budget as number, warehouse: m.warehouse as number };
        return true;
      case 'nodes':
        this.nodeLeft = { ...(m.left as Record<string, number>) };
        return true;
      case 'tradeOffer': {
        const o = { req: m.req as string, from: m.from as number, n: m.n as number };
        this.offers = [...this.offers.filter((x) => !(x.req === o.req && x.from === o.from)), o]; // keyed by (from, req): one sender may have several
        return true;
      }
    }
    return false;
  }

  takeOffer(req: string, from: number): Offer | undefined {
    const o = this.offers.find((x) => x.req === req && x.from === from);
    this.offers = this.offers.filter((x) => x !== o);
    return o;
  }

  /** the territory owners of the cell containing (x, z): [A, B] */
  owner(x: number, z: number, size: number): [boolean, boolean] {
    if (!this.territory) return [false, false];
    const cell = size / this.grid;
    const c = (v: number) => Math.max(0, Math.min(this.grid - 1, Math.floor(v / cell)));
    const v = this.territory[c(z) * this.grid + c(x)];
    return [(v & 1) !== 0, (v & 2) !== 0];
  }
}
