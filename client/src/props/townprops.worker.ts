// Town props Worker: builds the voxel models of a few tiles (nearest first) and meshes them, fine
// and coarse, off the main thread. Receives one TownPropsJob; replies a TownPropsTile per tile with
// its arrays transferred. The main thread only wraps them in geometry (TownPropsLoader).
import { Heightfield } from '../terrain';
import { type TownPropsJob, type TownPropsTile, buildTile } from './props';

// DOM and WebWorker libs clash when read together: type only what is used here (as net.worker.ts)
const ctx = self as unknown as {
  postMessage(m: unknown, transfer: Transferable[]): void;
  onmessage: ((e: MessageEvent) => void) | null;
};

ctx.onmessage = (e: MessageEvent) => {
  const job = e.data as TownPropsJob;
  const hf = job.crops ? null : new Heightfield(job.h, job.n, job.cell, job.size, job.props);
  job.jobs.forEach((t, k) => {
    const c = job.crops?.[k];
    const { fine, far } = buildTile(job.props, c ? new Heightfield(c.h, c.n, c.cell, c.size, job.props, c.ox, c.oz) : hf!, job.toward, t);
    const msg: TownPropsTile = { key: t.key, fine, far };
    ctx.postMessage(msg, [fine.position.buffer, fine.color.buffer, fine.index.buffer, far.position.buffer, far.color.buffer, far.index.buffer]);
  });
};
