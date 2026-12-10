// Open world P2 (A4): which clip each gather kind plays and which tool it holds (no pose code: the driver, the
// rig and the world read these; the poses are clips/gather.ts and clips/mine.ts).
import type { ToolId } from './tools';

/** gather kind → its clip (warp: the 駅渡り cast, hands together; ore: the mine clip's pickaxe swing; fish: the cast, then GATHER_HOLD_CLIP) */
export const GATHER_CLIP: Record<string, string> = { ore: 'mine', wood: 'chop', herb: 'sickle', fish: 'fish_cast', forage: 'forage', spring: 'scoop', warp: 'pray' };
/** the loop a one-shot gather clip goes on with */
export const GATHER_HOLD_CLIP: Record<string, string> = { fish_cast: 'fish_hold' };
/** the tool each gather clip holds ('pick': the pickaxe; null: empty hands) */
export const GATHER_TOOL: Record<string, ToolId | 'pick' | null> = { mine: 'pick', chop: 'axe', sickle: 'sickle', fish_cast: 'rod', fish_hold: 'rod', forage: null, scoop: 'ladle', pray: null };
