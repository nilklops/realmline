import { describe, expect, it } from 'vitest';
import { pinNodeStates, pinPipelines } from './pipelinepin';

// a stand-in for three's Pipelines: a cache by key, freed when unused
class FakePipelines {
  caches = new Map<string, { key: string; usedTimes: number }>();
  compiled = 0;
  get(key: string) {
    let p = this.caches.get(key);
    if (!p) {
      p = { key, usedTimes: 0 };
      this.caches.set(key, p);
      this.compiled++;
    }
    p.usedTimes++;
    return p;
  }
  drop(p: { key: string; usedTimes: number }) {
    if (--p.usedTimes === 0) {
      this._releasePipeline(p);
      this._releaseProgram(p);
    }
  }
  _releasePipeline(p: { key: string }) {
    this.caches.delete(p.key);
  }
  _releaseProgram(_p: unknown) {}
}

describe('pinPipelines', () => {
  it('a kind that comes and goes compiles once', () => {
    const unpinned = new FakePipelines();
    for (let i = 0; i < 5; i++) unpinned.drop(unpinned.get('horse'));
    expect(unpinned.compiled).toBe(5);

    const pinned = new FakePipelines();
    const stats = pinPipelines(pinned);
    for (let i = 0; i < 5; i++) pinned.drop(pinned.get('horse'));
    expect(pinned.compiled).toBe(1);
    expect(stats.keptPipelines).toBe(5);
    expect(stats.keptPrograms).toBe(5);
  });

  it('leaves a renderer without the cache alone', () => {
    expect(pinPipelines(null)).toEqual({ keptPipelines: 0, keptPrograms: 0 });
    expect(pinPipelines({} as never)).toEqual({ keptPipelines: 0, keptPrograms: 0 });
  });
});

describe('pinNodeStates', () => {
  it('keeps a shared node-builder state when its last user goes', () => {
    const nodes = { nodeBuilderCache: new Map<string, unknown>([['lambert', { usedTimes: 0 }]]) };
    const stats = pinNodeStates(nodes);
    nodes.nodeBuilderCache.delete('lambert');
    expect(nodes.nodeBuilderCache.has('lambert')).toBe(true);
    expect(stats.kept).toBe(1);
    expect(pinNodeStates(null).kept).toBe(0);
  });
});
