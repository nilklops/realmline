import { describe, expect, it } from 'vitest';
import { Game } from './scene';
import { TelegraphLayer, type Shape } from './telegraph';

/**
 * castCancel (S→C `{t:'castCancel', id, skill, atMs}`) on a stand-in Game (a real one needs a WebGPU renderer):
 * the caster's telegraphs and its cast stance go; another caster's stay.
 */
describe('castCancel', () => {
  it('clears everything tied to the cancelled cast, and only that', () => {
    const telegraphs = new TelegraphLayer(() => 0);
    const d: Shape[] = [{ kind: 'disc', x: 0, z: 0, r: 3 }];
    for (const k of ['cast-7', 'cast-7-safe', 'cast-7~q0', 'cast-8']) telegraphs.add(k, d, '#f00', 0, 5000, 'remote');
    const g = Object.create(Game.prototype) as Record<string, unknown>;
    Object.assign(g, {
      w: { id: 1 },
      telegraphs,
      remotes: new Map([[7, { action: { skill: 'fire_bolt', t0: 0 } }]]),
    });
    (g as unknown as { onCastCancel(id: number, skill?: string): void }).onCastCancel(7, 'fire_bolt');
    expect(telegraphs.keys()).toEqual(['cast-8']);
    expect((g.remotes as Map<number, { action: unknown }>).get(7)!.action).toBeNull();
  });
});
