// Building model Worker: buildingVox + meshing (fine and far) off the main thread.
// Receives ModelJobMsg ({t:'build',id,req} / {t:'cancel',id}); replies {id,res} with the typed
// arrays transferred, or {id,error}. The main thread only wraps the arrays in geometry.
import { type ModelJobMsg, modelJobRunner } from './voxbuildmodel';

// DOM and WebWorker libs clash when read together: type only what is used here (as net.worker.ts)
const ctx = self as unknown as {
  postMessage(m: unknown, transfer: Transferable[]): void;
  onmessage: ((e: MessageEvent) => void) | null;
};

const run = modelJobRunner((msg, transfer) => ctx.postMessage(msg, transfer), (f) => setTimeout(f, 0));
ctx.onmessage = (e: MessageEvent) => run(e.data as ModelJobMsg);
