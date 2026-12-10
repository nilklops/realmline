import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three/webgpu';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { BONE_NAMES, INFANTRY_BONES } from './bones';
import { makeSkeleton } from './skin';
import { clipEntry, clearClipOverrides, setClipOverride } from './library';
import { loadGltfOverrides, markersFromExtras, overrideEntry, parseGlbClips } from './gltf';

// node has Blob but no FileReader, which GLTFExporter's binary path uses
beforeAll(() => {
  if (typeof globalThis.FileReader !== 'undefined') return;
  class FR { result: unknown = null; onloadend: (() => void) | null = null;
    readAsArrayBuffer(b: Blob) { void b.arrayBuffer().then((r) => { this.result = r; this.onloadend?.(); }); }
    readAsDataURL(b: Blob) { void b.arrayBuffer().then((r) => { this.result = 'data:application/octet-stream;base64,' + btoa(String.fromCharCode(...new Uint8Array(r))); this.onloadend?.(); }); } }
  (globalThis as { FileReader?: unknown }).FileReader = FR;
});
afterEach(() => clearClipOverrides());

async function exportGlb(clip: THREE.AnimationClip): Promise<ArrayBuffer> {
  const { root } = makeSkeleton(INFANTRY_BONES);
  return new Promise((ok, bad) => new GLTFExporter().parse(root, (r) => ok(r as ArrayBuffer), bad, { binary: true, animations: [clip] }));
}
const code = () => clipEntry('axe', 'axe_chop');

describe('glTF override', () => {
  it('round-trips a code clip with its markers and replaces the entry', async () => {
    const src = code().clip.clone();
    src.userData = { ...code().markers };
    const [clip] = await parseGlbClips(await exportGlb(src));
    const e = overrideEntry(clip, 'axe', 'axe_chop');
    expect(e.markers).toEqual(code().markers);
    for (const t of e.clip.tracks) expect(t.name).toMatch(new RegExp(`^(${BONE_NAMES.join('|')})\\.(quaternion|position|scale)$`));
    const interp = (t: THREE.KeyframeTrack) => (t as unknown as { createInterpolant(): { evaluate(x: number): ArrayLike<number> } }).createInterpolant();
    const want = Array.from(interp(code().clip.tracks.find((t) => t.name === 'chest.quaternion')!).evaluate(0.22));
    const got = interp(e.clip.tracks.find((t) => t.name === 'chest.quaternion')!).evaluate(0.22);
    want.forEach((v: number, i: number) => expect(got[i]).toBeCloseTo(v, 3));
    setClipOverride('axe', 'axe_chop', e);
    expect(clipEntry('axe', 'axe_chop')).toBe(e);
  });
  it('markersFromExtras rejects bad shapes', () => {
    expect(markersFromExtras({ windEnd: 0.1, contact: [0.2], followEnd: 0.3 })).toEqual({ windEnd: 0.1, contact: [0.2], followEnd: 0.3 });
    expect(markersFromExtras({ windEnd: 0.1, contact: 0.2, followEnd: 0.3 })).toBeUndefined();
    expect(markersFromExtras({ windEnd: 0.3, contact: [0.2], followEnd: 0.4 })).toBeUndefined();
    expect(markersFromExtras(null)).toBeUndefined();
  });
  it('rejects an attack clip without markers, and one with only unknown bones', async () => {
    const src = code().clip.clone();
    src.userData = {};
    const [noMarkers] = await parseGlbClips(await exportGlb(src));
    expect(() => overrideEntry(noMarkers, 'axe', 'axe_chop')).toThrow('glTF clip axe/axe_chop');
    const alien = new THREE.AnimationClip('axe_chop', 1, [new THREE.QuaternionKeyframeTrack('Bip01_Spine.quaternion', [0, 1], [0, 0, 0, 1, 0, 0, 0, 1])]);
    alien.userData = { ...code().markers };
    expect(() => overrideEntry(alien, 'axe', 'axe_chop')).toThrow('glTF clip axe/axe_chop');
  });
  it('loadGltfOverrides skips a broken file with a warning and keeps the code clip', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const before = code();
    const applied = await loadGltfOverrides({ './clips/axe/axe_chop.glb': async () => 'x' }, async () => new ArrayBuffer(12));
    expect(applied).toEqual([]);
    expect(code()).toBe(before);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
  it('with no files it applies nothing', async () => {
    expect(await loadGltfOverrides({})).toEqual([]);
  });
});
