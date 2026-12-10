import { describe, expect, it } from 'vitest';
import { FramePerf } from './perfhook';

describe('FramePerf (?perf)', () => {
  it('records CPU cost, start time, draw calls and triangles per frame; reset clears', () => {
    const p = new FramePerf(10);
    p.frame(100, 104.5, { drawCalls: 90, triangles: 8e5 });
    p.frame(116, 122, { drawCalls: 91, triangles: 9e5 });
    expect(p.cpu).toEqual([[100, 4.5], [116, 6]]);
    expect(p.draws).toEqual([{ calls: 90, triangles: 8e5 }, { calls: 91, triangles: 9e5 }]);
    p.gpuSample(2.5);
    expect(p.gpu).toEqual([2.5]);
    p.reset();
    expect(p.cpu).toEqual([]);
    expect(p.draws).toEqual([]);
    expect(p.gpu).toEqual([]);
  });
  it('stops recording at the cap, so a forgotten ?perf tab does not grow without bound', () => {
    const p = new FramePerf(3);
    for (let i = 0; i < 5; i++) {
      p.frame(i, i + 1, { drawCalls: 1, triangles: 1 });
      p.gpuSample(1);
    }
    expect(p.cpu.length).toBe(3);
    expect(p.draws.length).toBe(3);
    expect(p.gpu.length).toBe(3);
  });
});
