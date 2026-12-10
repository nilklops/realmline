// The hand-off lobby → match: the battle-room lobby (cmd/rooms) sends `sortie` with a signed ticket and
// the match's address; main.ts runMatch joins it with the ticket and shows the match. When its war is over
// (Resolution, the result screen, has ended), the match refuses the ticket, or the session cannot go on,
// the lobby gets MatchEnd and disposes of the match.
import type * as THREE from 'three/webgpu';
import type { Backend } from './boot';

/** a match to join, as the lobby hands it over: its path on the lobby's origin, its /info, the signed ticket */
export interface SortieMsg { t: 'sortie'; url: string; info: { hash: string; port: string; path: string; host?: string }; ticket: string; mode: string }

/** main.ts runMatch, as the battle-room lobby calls it for a war */
export type RunMatch = (o: {
  info: { hash: string; port: string; path: string; host?: string };
  /** the base of the match's /info and map files (matchTarget) */
  httpBase: string;
  url: string;
  params: URLSearchParams;
  backend: Backend;
  style: string;
  sortie: MatchTicket;
}) => MatchHandle;

/** How a sortie ended (MatchRun.onEnd). */
export type MatchEnd =
  | { kind: 'done' } // the war ended (after Resolution)
  | { kind: 'cancelled' } // the war was called off (too few players)
  | { kind: 'ticket'; msg: string } // the match refused the ticket
  | { kind: 'error'; msg: string } // any other refusal or a session that cannot go on
  | { kind: 'left' }; // the player chose 「戦場を離れる」 (a battle room's war: a bot takes its seat)

/** What main.ts runMatch needs for a ticket join (plus the boot's info / params / backend). */
export interface MatchTicket {
  ticket: string;
  onEnd(e: MatchEnd): void;
  /** where the match's reconnect token is kept (default: memory only); a battle room keeps it per ticket in
   *  sessionStorage so a reloaded page can rejoin its running war */
  tokens?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  /** called once when the match's first frame (its prep screen or scene) is visible: a loading screen goes */
  onReady?: () => void;
  /** a battle room's war: the settings screen offers 「戦場を離れる」, which ends the match with { kind: 'left' } */
  leave?: boolean;
}

export interface MatchHandle {
  /** stops the match: its connection, its loops, its scene's GPU resources and DOM */
  dispose(): void;
}

/**
 * Where a match is: the base of its /info and map files (m.url is the path /m/<port> on the lobby's
 * origin, base = the lobby's httpBase: '' on the published page) and its WebTransport URL (the host
 * from ?wt=, else its /info, else the lobby's host, else the page's).
 */
export function matchTarget(m: SortieMsg, wt: string | null | undefined, base: string, pageHostname: string): { httpBase: string; url: string } {
  const host = wt || m.info.host || (base ? new URL(base).hostname : '') || pageHostname;
  return { httpBase: base + m.url, url: `https://${host}:${m.info.port}${m.info.path}` };
}

/** a join the match refused before its welcome (error{code, msg}) */
export function joinRefused(code: string, msg: string): MatchEnd {
  if (code === 'ticket') return { kind: 'ticket', msg: msg || '入場券が使えませんでした' };
  return { kind: 'error', msg: `参加できません: ${msg || '理由なし'} (${code})` };
}

/** Follows the match's war messages: the sortie is over once Resolution has ended. */
export class MatchWatch {
  private sawResolution = false;
  private over = false;

  /** a match JSON message; the end of the sortie (once), else null */
  onJSON(m: { t: string; [k: string]: unknown }): MatchEnd | null {
    if (this.over || m.t !== 'war') return null;
    const phase = String(m.phase ?? '');
    if (phase === 'resolution') {
      this.sawResolution = true;
      return null;
    }
    if (this.sawResolution) return this.end({ kind: 'done' });
    if (phase === 'queue' && m.notice === 'cancelled_short') return this.end({ kind: 'cancelled' });
    return null;
  }

  /** the match session closed: after Resolution that is the end, before it a reconnect (null) */
  onClosed(): MatchEnd | null {
    return !this.over && this.sawResolution ? this.end({ kind: 'done' }) : null;
  }

  private end(e: MatchEnd): MatchEnd {
    this.over = true;
    return e;
  }
}

/** the lobby's result message (won, draw, kills, deaths) as a line ("前の戦い: 勝利　撃破 3・戦闘不能 1"), null when malformed */
export function resultText(m: { [k: string]: unknown }): string | null {
  if (typeof m.won !== 'boolean') return null;
  const head = `前の戦い: ${m.draw === true ? '引き分け' : m.won ? '勝利' : '敗北'}`;
  return `${head}　撃破 ${Number(m.kills) || 0}・戦闘不能 ${Number(m.deaths) || 0}`;
}

/**
 * Frees the GPU side of every geometry and material (and their textures) left in a scene graph,
 * each once, and empties it. Rigs, the terrain and the grass free themselves (they keep shared
 * cached models), so the caller takes them out first.
 */
export function releaseScene(root: THREE.Object3D): { geometries: number; materials: number } {
  const geos = new Set<THREE.BufferGeometry>(), mats = new Set<THREE.Material>(), texs = new Set<THREE.Texture>();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.geometry && !(o as THREE.Sprite).isSprite) geos.add(m.geometry); // a Sprite's quad is three.js's own, shared
    for (const mt of [m.material].flat()) {
      if (!mt) continue;
      mats.add(mt as THREE.Material);
      for (const v of Object.values(mt)) if ((v as THREE.Texture | null)?.isTexture) texs.add(v as THREE.Texture);
    }
  });
  for (const g of geos) g.dispose();
  for (const m of mats) m.dispose();
  for (const t of texs) t.dispose();
  root.clear();
  return { geometries: geos.size, materials: mats.size };
}
