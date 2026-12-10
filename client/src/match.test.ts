import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { isCachedSkinGeometry } from './anim/skin';
import { makeRig } from './rigs';
import { Heightfield, type Prop } from './terrain';
import { buildTownProps } from './props/props';
import { type SortieMsg, MatchWatch, matchTarget, releaseScene, resultText } from './match';

const sortieMsg: SortieMsg = {
  t: 'sortie', url: '/m/8211', info: { hash: 'abc', port: '4611', path: '/wt', host: '' }, ticket: 'p.s', mode: 'war_5',
};

describe('matchTarget', () => {
  it('takes /info and the maps from the match path on the lobby origin and WebTransport from its info', () => {
    // the published page: same origin (base ''), the WebTransport host from /info
    expect(matchTarget({ ...sortieMsg, info: { ...sortieMsg.info, host: 'play.example' } }, null, '', 'game.example')).toEqual({
      httpBase: '/m/8211',
      url: 'https://play.example:4611/wt',
    });
    // no host in /info: the page's host
    expect(matchTarget(sortieMsg, null, '', 'game.example')).toEqual({ httpBase: '/m/8211', url: 'https://game.example:4611/wt' });
    // dev with ?server=: the lobby's origin is the base, its host the WebTransport host
    expect(matchTarget(sortieMsg, undefined, 'http://localhost:8166', 'localhost')).toEqual({
      httpBase: 'http://localhost:8166/m/8211',
      url: 'https://localhost:4611/wt',
    });
    expect(matchTarget(sortieMsg, '127.0.0.1', 'http://localhost:8166', 'localhost').url).toBe('https://127.0.0.1:4611/wt'); // ?wt= override
  });
});

describe('MatchWatch', () => {
  const war = (phase: string, extra = {}) => ({ t: 'war', phase, ...extra });
  it('ends the sortie when Resolution (the result screen) is over, not before', () => {
    const w = new MatchWatch();
    expect(w.onJSON(war('preparation'))).toBeNull();
    expect(w.onJSON(war('active'))).toBeNull();
    expect(w.onJSON({ t: 'chat' })).toBeNull();
    expect(w.onJSON(war('resolution'))).toBeNull();
    expect(w.onJSON(war('resolution'))).toBeNull();
    expect(w.onJSON(war('queue'))).toEqual({ kind: 'done' });
    expect(w.onJSON(war('queue'))).toBeNull(); // once
  });
  it('a session closed after Resolution is the end of the sortie; before it, a reconnect', () => {
    const w = new MatchWatch();
    w.onJSON(war('active'));
    expect(w.onClosed()).toBeNull();
    w.onJSON(war('resolution'));
    expect(w.onClosed()).toEqual({ kind: 'done' });
  });
  it('a war called off for too few players sends us back too', () => {
    const w = new MatchWatch();
    w.onJSON(war('preparation'));
    expect(w.onJSON(war('queue', { notice: 'cancelled_short' }))?.kind).toBe('cancelled');
  });
});

describe('resultText', () => {
  it('says how the war went, or nothing for a malformed message', () => {
    expect(resultText({ t: 'result', won: true, kills: 3, deaths: 1 })).toBe('前の戦い: 勝利　撃破 3・戦闘不能 1');
    expect(resultText({ t: 'result', won: false, kills: 0, deaths: 2 })).toBe('前の戦い: 敗北　撃破 0・戦闘不能 2');
    expect(resultText({ t: 'result', won: false, draw: true, kills: 1, deaths: 0 })).toBe('前の戦い: 引き分け　撃破 1・戦闘不能 0');
    expect(resultText({ t: 'result' })).toBeNull();
  });
});

describe('scene teardown', () => {
  it('releases every geometry and material of a scene graph once, empties it, and leaves the shared skin models cached', () => {
    const hf = new Heightfield(new Float32Array(65 * 65).fill(10), 65, 1, 64);
    const P = (kind: string, min: [number, number, number], max: [number, number, number]): Prop => ({ kind, min, max });
    const scene = new THREE.Scene();
    scene.add(buildTownProps([P('house', [20, 10, 20], [34, 16.75, 32]), P('gate', [40, 10, 40], [46, 15, 41]), P('board', [10, 10, 10], [12, 12.5, 10.4])], hf, [30, 30]));
    const sky = new THREE.Mesh(new THREE.SphereGeometry(10, 8, 6), new THREE.MeshBasicMaterial());
    scene.add(sky);
    // our body and a remote: the scene takes them out and lets them free themselves first
    const rigs = [makeRig(-1, 'ranger', false), makeRig(-1, 'guardian', false)];
    for (const r of rigs) scene.add(r.root, r.shadow);
    const skinGeos = new Set<THREE.BufferGeometry>();
    for (const r of rigs) r.root.traverse((o) => (o as THREE.Mesh).geometry && isCachedSkinGeometry((o as THREE.Mesh).geometry) && skinGeos.add((o as THREE.Mesh).geometry));
    for (const r of rigs) {
      scene.remove(r.root, r.shadow);
      r.dispose();
    }

    const geos = new Set<THREE.BufferGeometry>(), mats = new Set<THREE.Material>();
    scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) geos.add(m.geometry);
      for (const mt of [m.material].flat()) if (mt) mats.add(mt as THREE.Material);
    });
    expect(geos.size).toBeGreaterThan(1);
    const gd = new Map<unknown, number>(), md = new Map<unknown, number>();
    for (const g of [...geos, ...skinGeos]) g.addEventListener('dispose', () => gd.set(g, (gd.get(g) ?? 0) + 1));
    for (const m of mats) m.addEventListener('dispose', () => md.set(m, (md.get(m) ?? 0) + 1));

    const n = releaseScene(scene);
    expect(n).toEqual({ geometries: geos.size, materials: mats.size });
    for (const g of geos) expect(gd.get(g)).toBe(1);
    for (const m of mats) expect(md.get(m)).toBe(1);
    for (const g of skinGeos) expect(gd.get(g) ?? 0).toBe(0); // the cached skin models stay for the match
    expect(scene.children).toHaveLength(0);
  });
});
