import { afterEach, describe, expect, it, vi } from 'vitest';
import { Game } from './scene';

/**
 * Game.dispose on a stand-in instance (a real Game needs a WebGPU renderer): every part with its
 * own resources is freed, the building layer (its model workers) and the build preview included.
 */
describe('Game.dispose', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('frees the building layer (its model workers) and the build preview', () => {
    vi.stubGlobal('window', { removeEventListener: vi.fn() });
    const order: string[] = [];
    const part = (name: string) => ({ dispose: vi.fn(() => order.push(name)) });
    const el = () => ({ remove: vi.fn() });
    const g = Object.create(Game.prototype) as Record<string, unknown>;
    Object.assign(g, {
      disposed: false,
      renderer: { setAnimationLoop: vi.fn(), dispose: vi.fn(), backend: {}, domElement: el() },
      summonPrewarm: { cancel: vi.fn() },
      skinPrewarm: { cancel: vi.fn() },
      summonWarmRigs: [],
      skinWarmRigs: [],
      input: part('input'),
      sfx: { close: vi.fn() },
      music: { provider: () => null, setContext: vi.fn() },
      musicPrev: 'lobby',
      remotes: new Map(),
      showcase: [],
      scene: { remove: vi.fn(), traverse: vi.fn(), clear: vi.fn(() => order.push('releaseScene')) },
      me: { ...part('me'), root: {}, shadow: {} },
      terrain: { ...part('terrain'), group: {} },
      grass: { ...part('grass'), group: {} },
      build: part('build'),
      post: part('post'),
      lookSun: part('lookSun'),
      buildings: part('buildings'),
      hud: { root: el() },
    });
    (g as unknown as Game).dispose();
    // the app's music goes back to the lobby's (no feed from the dead scene)
    const music = g.music as { provider: unknown; setContext: ReturnType<typeof vi.fn> };
    expect(music.provider).toBeNull();
    expect(music.setContext).toHaveBeenCalledWith('lobby');
    expect(order).toContain('buildings');
    expect(order).toContain('build');
    // the preview gives its model back to the cache before the cache (and its workers) goes
    expect(order.indexOf('build')).toBeLessThan(order.indexOf('buildings'));
    expect(order.indexOf('buildings')).toBeLessThan(order.indexOf('releaseScene'));
  });
});
