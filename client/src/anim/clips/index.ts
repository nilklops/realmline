// Every authored clip, in bake order (the order of the clips in each baked file).
import type { ClipDef } from '../bake';
import { AXE_ATTACKS } from './attacks-axe';
import { BOW_ATTACKS } from './attacks-bow';
import { DAGGER_ATTACKS } from './attacks-daggers';
import { EMOTE_DEFS } from './emotes';
import { SHIELDSWORD_ATTACKS } from './attacks-shieldsword';
import { STAFF_ATTACKS } from './attacks-staff';
import { LOCOMOTION_DEFS } from './locomotion';
import { MINE_DEFS } from './mine';
import { GATHER_DEFS } from './gather';
import { REACT_DEFS } from './react';
import { RUN_CLIPS, SIGNATURE_CLIPS } from './signature';

export const CLIP_DEFS: readonly ClipDef[] = [...LOCOMOTION_DEFS, ...REACT_DEFS, ...SHIELDSWORD_ATTACKS, ...AXE_ATTACKS, ...STAFF_ATTACKS, ...BOW_ATTACKS, ...DAGGER_ATTACKS, ...SIGNATURE_CLIPS, ...RUN_CLIPS, ...MINE_DEFS, ...GATHER_DEFS, ...EMOTE_DEFS];
