// The play scene: renderer (WebGPU, else WebGL2), terrain, actors,
// telegraphs, projectiles, TPS camera, the 30 Hz input/prediction tick, the
// combat HUD and (P1) the war layer: war HUD, minimap, economy, items,
// trade/warehouse, build mode and buildings, preparation and result screens.
import * as THREE from 'three/webgpu';
import { type Action, type ActorSample, Interp, Rig } from './actors';
import { expectedGap } from './interpdelay';
import { type ActorRig, makeRig, refreshRig } from './rigs';
import { gripOf } from './anim/bones';
import { moveTarget } from './anim/dash';
import { stepSideOf } from './anim/motion';
import { bodyDrawn, inCullSphere } from './anim/lod';
import { BlobShadows, CrowdBatch } from './anim/crowd';
import { watchContextLoss } from './look/glrecover';
import { FrameGovernor, GOVERNOR_STEPS } from './look/governor';
import { SkinRig } from './anim/skinrig';
import { WeaponTrails } from './anim/trail';
import { FxPools } from './fxpool';
import { BODY_STATUSES, StatusFx } from './statusfx';
import { HitFx, type HitBody, type HitWorld, PreStopLedger, contactsCrossed, rigClockOf, isMelee, powerTier } from './hitfx';
import { CameraFeel, type FeelOut, loadShake, saveShake } from './camfeel';
import { SprintDust } from './sprintfx';
import { staminaShare } from './hud/stamina';
import { Sfx, type SfxName, browserStore, castSound, impactSound, spatial } from './audio';
import { type MusicSystem, appAudio } from './music';
import type { MusicContext, WarPhase } from './musicdir';
import { DmgMerge, EnemyFocus, FeedbackHud, floatClass, floatRole, groupMine, markerKind, type MineHit, numberText, platePrio, plateShow, ringAlpha, wordFloatShows } from './hud/feedback';
import type { FloatHandle } from './hud/combat';
import { MessageLog, MessageLogView, seatLine } from './hud/msglog';
import { effectiveActive } from './anim/timing';
import { prewarmSkinModels } from './anim/skin';
import { ProjEndLog, hitCueFor, hitSourcePos } from './hitsrc';
import type { Backend } from './boot';
import { type CameraPose, TpsCamera, bodyFraming, cameraLimits, verticalFovDeg, type V3 } from './camera';
import { BuildMode, type BuildCtx, buildErrorText } from './build';
import { BuildingLayer } from './buildings';
import { buildVoxProps } from './voxprops';
import { TownPropsLoader } from './props/props';
import { CrystalNodes, type NodeProp, minerNode, nodeHere, nodeLeftOf, nodePlacements } from './crystalnodes';
import { MINE_FX, mineAudio, mineStrike, spawnArg as mineSpawnArg } from './minefx';
import { FxBudget, type FxBudgetKind, type FxBudgetStats, type FxTier, type FxWho, fxBudgetWanted } from './fxbudget';
import { MINE_KEY, MINE_REFUSE_TEXT, MINE_STOP_TEXT, MINE_STOP_TOAST, type MineCtx, MineToggle } from './hud/minetoggle';
import { RANGE_BLOCKED_KEYS, keyRows } from './hud/keys';
import { CAST_FAIL_TEXT, CombatHud, type SelfView, type SlotOwner, predictsCast } from './hud/combat';
import { castLock } from './hud/castlock';
import { ActionBar, type ActionId, actionStates, buildKeyRefusal } from './hud/actionbar';
import { preloadIcons, screenIcons } from './ui/icons';
import { onDialogs, openDialogs } from './ui/dialog';
import { type Ally, ECON_ERROR_TEXT, EconHud, ITEM_ERROR_TEXT, MiningTracker, interactionHint, itemBlock, regenMs } from './hud/econ';
import { cellLabel, cellOf8, Minimap, type MiniEntity } from './hud/minimap';
import { SUMMON_ERROR_TEXT, SummonMenu, type SummonView, formChange, summonAllows, summonOptions } from './hud/summon';
import { ResultScreen, type WarResult, resultLogLine } from './hud/result';
import { TEAM_COLOUR, WarHud, type WarMsg, warRoster } from './hud/war';
import { RadioController } from './radio/controller';
import { RADIO_KEY, saveRadioPrefs, saveVoice } from './radio/radio';
import { RadioVoice } from './radio/voice';
import type { TransportPref } from './transport';
import { Input } from './input';
import { castButtons, holdRepeat, saveHoldRepeat } from './holdrepeat';
import { TouchHud } from './touch/hud';
import { applyInputMode, pageTouchEnv, touchMode } from './touch/mode';
import { ANIM, BUILD_TYPES, FXT, MASTER, building, SUMMON_TYPES, type SkillDef, TUNING, anySkill, buildingStats, item, itemBudget, mapDef, modeDef, statusLabel, styleLabel, summonLoadout, walkSpeedMps } from './master';
import { columnTop, visualSurfaceAt } from './voxlook';
import { STYLES, charModel } from './voxchars';
import { PrepScreen } from './prep';
import { type CompEntry, composition } from './ui/teamcomp';
import { Btn, S, type SimApi } from './predict';
import { EntMounted, HorseCasting, HorseDown, type ClientCommand, Kind, type PlayerMeta, isPlayerKind, newReq, readPlayerMeta, summonCmd, unsummonCmd, type Snapshot, St, SnapDecoder, encodeInputs, ModPrimed, modsFromSnapshot } from './protocol';
import { SERVER_ERROR_TEXT } from './reconnect';
import { WarState } from './warstate';
import { RadarDots, mergeRadar, radarAlpha, radarCircles, structureCircles } from './radar';
import type { RadarMsg } from './protocol';
import { hasStatus, lookFor, stealthNoticeHides } from './visibility';
import { ProjectileLayer } from './projectiles';
import { CAGE } from './crafting';
import { ElementFx, SKILL_FX } from './elemfx';
import { Reconciler, advanceTicks } from './reconcile';
import { FxLayer, channelPulse, channelPulseDue, summonFlash } from './fx';
import { type Shape, TELEGRAPH_COLOURS, TelegraphLayer, castTgStyle, groundInRange, shapeForCast, tgEndMs } from './telegraph';
import { type MapData, buildSurroundings, buildWater, paletteOf, sunOf } from './terrain';
import { SCENERY_QUALITY, hexRGB } from './biome';
import { buildSky, type SkyClouds } from './sky';
import { buildBackdrop } from './backdrop';
import { Scenery, fieldScenery, placeScenery } from './scenery';
import { Ambient } from './ambient';
import { VoxTerrain } from './voxterrain';
import { VoxGrass } from './voxgrass';
import { FramePerf, GlFrameTimer, SectionPerf } from './perfhook';
import { pinNodeStates, pinPipelines, rendererNodes, rendererPipelines, type PinStats } from './pipelinepin';
import { LookPost } from './look/post';
import { LookSun } from './look/sun';
import { setRimQuality } from './look/chars';
import { installFog, setFogQuality } from './look/atmos';
import { HudPerf } from './ui/hudperf';
import { PerfOverlay, PingMeter, perfWanted, savePerf } from './hud/perf';
import { QUALITY, type Quality, farRigDue, loadQuality, pixelRatioFor, saveQuality, shadowShown, warPlateCap } from './quality';
import { type SummonPrewarm, prewarmSummonModels } from './voxsummons';
import { releaseScene } from './match';
import { Horses } from './horses';
import { type HorseLook, finishHorseModels, requestHorseModel, starterLook } from './horse/model';
import { HorseRig } from './horse/rig';
import { HORSE_FAIL_SHORT, HORSE_FAIL_TEXT } from './hud/horse';
import { horseAction } from './hud/actionbar';
import { TutorialHud, type TutMsg } from './hud/tutorial';
import { markTutorial } from './tutorial/flag';
import { RangeHud, type RangeMsg } from './hud/range';
import { CAMP_HINT_TEXT, CAMP_MENU_LIFT_M, type CampInfo, CampMenu, inReach, restyleBlock, takeCampHint, warehouseOf } from './basecamp';

export interface Welcome {
  id: number;
  team: number;
  style: string;
  loadout: string[];
  statuses: string[];
  tickHz: number;
  token?: string;
  rejoin?: boolean;
  /** master mode id (war_5) */
  mode?: string;
  /** M6b: the territory this war is fought for (a territory war's ticket; absent = none) */
  territory?: string;
  /** crafted weapons we own (the ticket's, sorted; absent = none): unlocks their skills on the P screen */
  weapons?: string[];
  mapInfo: { id: string; size: number; grid: number; url: string; bases: [number, number][] } & CampInfo;
  /** M14: our horse (absent: no horses here, PvE) */
  horse?: HorseInfo;
}

/** M14: the welcome's horse: the gear set and its numbers (server/horse.go horseInfo) */
export interface HorseInfo { set: Record<string, string>; rideSpeed: number; rideAccel: number; rideTurn: number; maxHp: number; castMs: number; cooldownMs: number; combatLockMs: number }

/**
 * A model stood on the map by debugShowcase. flags: the sample flags (default 2, on the ground);
 * action: a skill cast again every `period` ms (default its whole length + 400); hitFrom: where a
 * Hitstun comes from and a Down or Dead falls away from; vel: walks it (m/s along x, z).
 */
export interface ShowcaseSpec { summon?: string; style?: string; team: number; x: number; z: number; yaw: number; state?: number;
  flags?: number; action?: string; period?: number; hitFrom?: [number, number]; vel?: [number, number];
  /** status ids set in the sample's statusBits (the rig and the status looks read them); src: the skill that caused them */
  statuses?: string[]; statusSrc?: string;
  /** Task 39: the live crystal node it mines (with flags 3: crouched on the ground) */
  mineAt?: { x: number; y: number; z: number };
  /** the practice dummy's body (style 'dummy_shield': the shield board) */
  dummy?: boolean;
  /** its feet height (default the ground under it: a body on a bridge deck needs the deck's) */
  y?: number;
  /** ms into its first action (the diorama staggers a crowd's swings) */
  phase?: number }

/** a showcase model and what its last frame saw */
interface ShowcaseEntry { spec: ShowcaseSpec; rig: ActorRig; lastX: number; lastZ: number; lastState: number; action: Action | null }

interface Remote {
  id: number;
  rig: ActorRig;
  interp: Interp;
  lastSeen: number;
  action: Action | null;
  last: ActorSample | null;
  prevX: number;
  prevZ: number;
  /** a 'status stealth on' notice hid this rig; the next snapshot that carries it shows it again */
  stealthHidden?: boolean;
  /** animation time not yet given to the rig (a far rig skipped by the quality's farRigEvery) */
  skipDt: number;
}


const RAD = Math.PI / 180;
/** the own sprint widens the view this much (deg, × the 揺れ setting) */
const SPRINT_FOV_DEG = 5;
/** the key prefix of a caster's barrage landing marks (showCastTelegraph) */
const landKey = (id: number): string => `land-${id}-`;
/** a status notice names the skill of a hit on the same body at most this long before it (ms) */
const STATUS_SRC_MS = 300;
/** the skill id of a 痺れ (static) arc's hit (combat.StaticArcSkill): a fixed hit with no SkillDef */
export const STATIC_ARC = 'static_arc';
/** after a status notice, the body's statusBits leave that look alone this long (ms): interp delay + snapshot gaps */
const STATUS_NOTICE_HOLD_MS = 500;
/** the fog's start and end (m) at quality 高; the presets scale both by distScale */
const FOG_NEAR_M = 110, FOG_FAR_M = 420;
/** nothing that casts a sun shadow stands taller than this (m) above the map's highest ground */
const SUN_CASTER_TOP_M = 45;

/** Server time estimate from snapshot ticks: the least-delayed sample wins, drifting slowly. */
export class ServerClock {
  private offset = NaN;
  constructor(private readonly hz: number) {}
  observe(tick: number, localNow: number): void {
    const s = Math.floor((tick * 1000) / this.hz) - localNow;
    if (Number.isNaN(this.offset) || s > this.offset) this.offset = s;
    else this.offset += (s - this.offset) * 0.01;
  }
  now(localNow: number): number {
    return Number.isNaN(this.offset) ? 0 : localNow + this.offset;
  }
}

export interface GameIO {
  sendInput(buf: ArrayBuffer): void;
  /** a reliable C->S command (dropped while disconnected) */
  sendJSON(m: ClientCommand): void;
}

export class Game {
  readonly renderer: THREE.WebGPURenderer;
  readonly scene = new THREE.Scene();
  readonly camera3 = new THREE.PerspectiveCamera(70, 1, 0.1, 2000);
  readonly cam = new TpsCamera(cameraLimits());
  readonly input: Input;
  readonly hud: CombatHud;
  rec: Reconciler;
  readonly war = new WarState(256);
  readonly radar = new RadarDots();
  readonly warHud: WarHud;
  readonly minimap: Minimap;
  readonly econ: EconHud;
  readonly prep: PrepScreen;
  readonly build: BuildMode;
  readonly result: ResultScreen;
  readonly buildings: BuildingLayer;
  private mining: MiningTracker;
  /** the X mining toggle (Task 39): keeps crouch held at a node */
  private mineToggle = new MineToggle();
  /** pick strikes (Task 39 addition): the point scratch, the reused spawn argument, the seed */
  private readonly strikeP = new THREE.Vector3();
  private readonly strikeArg = mineSpawnArg();
  private strikeSeed = 1;
  /** crystal node props and the mining range ring */
  readonly crystals: CrystalNodes;
  private itemSeq = 0;
  private itemLock = 0;
  private regenUntil = { HP: 0, PW: 0 };
  private whReqs = new Map<string, boolean>();
  private prevPhase = '';
  private hadWar = false;
  /** summon models built ahead in idle time (Queue, Preparation, practice), so a summon's first appearance does not stall */
  private readonly summonPrewarm: SummonPrewarm;
  /** hidden rigs of every summon model whose GPU pipelines and buffers were compiled ahead (kept so they stay cached) */
  private summonWarmRigs: Rig[] = [];
  /** infantry and dummy skinned models built ahead in idle time, as the summons' are */
  private readonly skinPrewarm: SummonPrewarm;
  /** hidden skinned rigs of every style and the dummy whose GPU pipelines and buffers were compiled ahead */
  private skinWarmRigs: ActorRig[] = [];
  /** recent projectile ends, which give a projectile hit its direction */
  private readonly projEnds = new ProjEndLog();
  /** the camera frustum of this frame (cull test for the animation LOD) and its scratch matrix */
  private readonly frustum = new THREE.Frustum();
  private readonly viewProj = new THREE.Matrix4();
  /** disconnected: no input ticks until rebind */
  paused = false;
  private readonly mode: string;
  private readonly nodes: NodeProp[];
  readonly clock: ServerClock;
  readonly telegraphs: TelegraphLayer;
  /** the team radio (radio/controller.ts): Tab wheel, cut-ins, markers, pings, voices */
  radio!: RadioController;
  /** the tutorial's panel and marker (hud/tutorial.ts); idle until a tut message comes */
  private tutHud!: TutorialHud;
  /** the practice range (its map's master entry says range): no war HUD, no economy, styles at any time */
  private readonly range: boolean;
  private rangeHud!: RangeHud;
  /** the tutorial target's light pillar (a guide only: drawn through nothing, no shadow) */
  private tutPillar: THREE.Mesh | null = null;
  private readonly tutV = new THREE.Vector3();
  /** the remote draw time (server ms − interp delay) of the last frame */
  private drawT = 0;
  readonly usingWebGPU: boolean;
  /** look-hq: the post chain (HDR, AO, bloom, tone curve and grade by preset) */
  readonly post: LookPost;
  /** look-hq: the sun's shadow map (中, 高) */
  readonly lookSun: LookSun;

  private me: ActorRig;
  /** our infantry body's height (camera framing reference) */
  private footHeight = 1.9;
  /** the summon we are (from our own player message), or undefined on foot */
  private mySummon: string | undefined;
  readonly summonMenu: SummonMenu;
  /** bottom right: mine, build, summon and the F/G items as buttons (a click runs the key's code) */
  readonly actionBar: ActionBar;
  /** the touch controls (stick, slots grid, action buttons, ≡ menu, build confirm), on touch pages only */
  touchHud: TouchHud | null = null;
  private bannerEl: HTMLElement;
  private bannerUntil = 0;
  /** running channels (dark aura): actor id → next ring pulse (local ms) */
  private channels = new Map<number, { skill: SkillDef; next: number }>();
  /** actors between their death (respawn message) and their spawn: a summon ending then is a death, not an unsummon */
  private downed = new Set<number>();
  private meView: SelfView = { hp: 0, maxHp: 1, pw: 0, maxPw: 1, state: St.Idle, statuses: new Set() };
  // M14 horses: every drawn horse; the own horse's snapshot fields; a mount key press for the next input tick;
  // when I last took a direct hit or cast (the combat lock the HUD shows)
  private horses!: Horses;
  private meHorse = { hp: 0, maxHp: 0, flags: 0, wait: 0 };
  private mountPress = false;
  private horseCombatAt = -Infinity;
  /** base-camp: the menu over my warehouse, my last enemy damage dealt or taken (local ms), my next allowed style change,
   *  when the once-per-session warehouse hint is due (0: not) */
  private campMenu!: CampMenu;
  private campCombatAt = 0;
  private restyleReadyAt = 0;
  private campHintAt = 0;
  /** how far the drawn self is lifted by its horse (m): the camera rises with it */
  private rideLift = 0;
  /** hit feedback (Task 40): marker, kill feed, red edge, arcs, target ring; sounds; the enemies I hit */
  private fb!: FeedbackHud;
  /** the match's one event buffer: kill lines (also the kill feed) and system messages (bottom left) */
  private readonly log = new MessageLog();
  private logView!: MessageLogView;
  private sfx!: Sfx;
  private readonly focus = new EnemyFocus();
  /** the enemy under my aim (or the one I hit last, while focused); -1 none */
  private targetId = -1;
  private lastHitId = -1;
  private stepX = NaN;
  private stepZ = NaN;
  private stepDist = 0;
  private readonly spat = { pan: 0, gain: 0 };
  private readonly scr: [number, number] = [0, 0];
  private readonly scr2: [number, number] = [0, 0];
  private readonly projV = new THREE.Vector3();
  private meAction: Action | null = null;
  private meActionSeq = 0;
  private lockUntil = 0;
  private remotes = new Map<number, Remote>();
  private meta = new Map<number, PlayerMeta>();
  private fx = new FxLayer();
  /** the pooled effects: lit and additive cubes, the ribbons (every weapon trail), arrows; 4 draws (spec 6.12) */
  private pools = new FxPools();
  /** the shots: heads per element look, tails into the pools (spec 6.12) */
  private projs = new ProjectileLayer(this.pools);
  /** the element effects (spec 6.12): impacts at every shot's end and every hit */
  private readonly elem = new ElementFx(this.pools, this.fx, (x, z) => this.map.hf.heightAt(x, z));
  /** the fx distance budget (mass-war spec 7.2; ?fxbudget=0 turns it off to measure) */
  private readonly fxBudget = new FxBudget();
  /** the fx budget's who of each live shot (projEnd names no source) */
  private readonly projWho = new Map<number, FxWho>();
  private trails = new WeaponTrails(this.pools.ribbons);
  /** the status looks on the bodies (spec 6.12), in the pools */
  private status = new StatusFx(this.pools);
  /** the local player's statusBits from the last snapshot */
  private meBits = 0;
  /** per body: the skill of the last hit on it (a status notice within STATUS_SRC_MS names it as the cause) */
  private lastHitSkill = new Map<number, { skill: string; at: number; src: number }>();
  /** per body and BODY_STATUSES index (key id·8 + k): when the last status notice came (local ms) */
  private statusNoticeAt = new Map<number, number>();
  /** the hit feel (spec 6.11): the camera shake, the self pre-stop ledger, and flash/stop/debris/sparks/dust */
  private readonly shake = new CameraFeel();
  private readonly feelOut: FeelOut = { shift: [0, 0, 0], yaw: 0, pitch: 0, roll: 0, fovDeg: 0 };
  /** sprint: the dust behind sprinting bodies, and the own sprint's eased FOV widening (deg) */
  private readonly sprintDust = new SprintDust(this.pools);
  private sprintFov = 0;
  /** the vertical FOV without the hit feel's punch (resize sets it), and the one drawn last */
  private baseFov = 60;
  private drawnFov = 0;
  private readonly ledger = new PreStopLedger();
  private readonly hitFx = new HitFx(this.pools, this.shake, { shake: (id, at) => this.buildings.shake(id, at) }, this.ledger, this.elem);
  /** my own action's e at the last frame (−1: a new action), for its contacts; the t0 it belongs to */
  private mePrevE = -1;
  private mePrevT0 = NaN;
  /** the scene as the hit feel sees it: one object, its clocks set by hitWorld(now) */
  private readonly hw: HitWorld = {
    now: 0, serverNow: 0, drawT: 0, camPos: [0, 0, 0], meId: 0,
    body: (id) => this.hitBody(id),
    building: (id) => this.buildingPos(id),
    impact: (dst) => {
      const at = this.posOf(dst);
      return at ? this.projEnds.near(dst, at, this.hw.now) : null;
    },
    groundAt: (x, z) => this.map.hf.heightAt(x, z),
  };
  private prevPos: V3 = [0, 0, 0];
  private curPos: V3 = [0, 0, 0];
  private visOff: V3 = [0, 0, 0];
  private acc = 0;
  private lastFrame = 0;
  private tickMs: number;
  private prevCast = false;
  private castSuppressed = false;
  private respawnAt = 0;
  private pose: CameraPose | null = null;
  private aim: { point: V3; yaw: number; pitch: number } = { point: [0, 0, 0], yaw: 0, pitch: 0 };
  /** test hooks: forced aim point; a free camera (screenshots of the terrain) */
  debugAim: V3 | null = null;
  debugCamera: { pos: V3; look: V3 } | null = null;
  readonly events: { t: string; [k: string]: unknown }[] = [];
  /** reconciliation statistics (test hook): snapshots, ones that moved the prediction > 1 cm, largest move */
  readonly corrections = { n: 0, over1cm: 0, max: 0 };
  ready = false;

  /**
   * debug enables the test hooks (debugAim, debugCamera). onGpuLost is called
   * when a WebGPU device is lost or reports an uncaptured error.
   */
  static async create(parent: HTMLElement, backend: Backend, w: Welcome, map: MapData, api: SimApi, io: GameIO, debug = false, onGpuLost?: (why: string) => void): Promise<Game> {
    const renderer = new THREE.WebGPURenderer({ antialias: true, forceWebGL: backend === 'webgl2' });
    await renderer.init();
    // shader variants are compiled once for the match (pipelinepin.ts); ?nopin measures without
    let pinStats: PinStats | null = null;
    if (!new URLSearchParams(location.search).has('nopin')) {
      pinStats = pinPipelines(rendererPipelines(renderer));
      pinNodeStates(rendererNodes(renderer));
    }
    // a lost WebGL context leaves a blank canvas for good: open the page again (look/glrecover.ts)
    // (dispose() stops watching first: disposing the renderer loses the context on purpose)
    const glLostOff = onGpuLost && backend === 'webgl2' ? watchContextLoss(renderer.domElement, onGpuLost) : null;
    const dev = (renderer.backend as unknown as { isWebGPUBackend?: boolean; device?: GPUDevice }).device;
    if (dev && onGpuLost) {
      let fired = false;
      const fire = (why: string) => {
        if (!fired) {
          fired = true;
          onGpuLost(why);
        }
      };
      dev.lost.then((i) => i.reason !== 'destroyed' && fire(`device lost: ${i.message}`));
      dev.addEventListener('uncapturederror', (e) => {
        const err = (e as GPUUncapturedErrorEvent).error;
        // a validation error is a bug in one draw, not a dead device: log it and keep WebGPU
        if (typeof GPUValidationError !== 'undefined' && err instanceof GPUValidationError) console.warn('WebGPU validation error:', err.message);
        else fire(`uncaptured: ${err.message}`);
      });
    }
    const g = new Game(parent, renderer, w, map, api, io);
    g.glLostOff = glLostOff;
    g.pinStats = pinStats;
    g.debug = debug;
    g.onGpuLost = onGpuLost;
    return g;
  }

  private debug = false;
  /** the pipeline pin's counts (pipelinepin.ts): releases it kept back, each a recompile saved */
  pinStats: PinStats | null = null;
  private readonly terrain: VoxTerrain;
  private readonly grass: VoxGrass;
  private onGpuLost?: (why: string) => void;

  private constructor(
    parent: HTMLElement,
    renderer: THREE.WebGPURenderer,
    readonly w: Welcome,
    readonly map: MapData,
    private readonly api: SimApi,
    private readonly io: GameIO,
  ) {
    this.renderer = renderer;
    this.usingWebGPU = (renderer.backend as unknown as { isWebGPUBackend?: boolean }).isWebGPUBackend === true;
    this.post = new LookPost(renderer, this.scene, this.camera3);
    parent.appendChild(renderer.domElement);
    renderer.domElement.tabIndex = 0;
    this.tickMs = 1000 / w.tickHz;
    this.clock = new ServerClock(w.tickHz);
    this.rec = new Reconciler(api, TUNING.input_pending_max);

    // sky, fog, lights
    const pal = paletteOf(map);
    this.fogScale = map.fogScale ?? 1;
    const fog = new THREE.Color(...(pal.fog as [number, number, number]));
    this.scene.background = fog.clone().convertSRGBToLinear();
    this.scene.fog = new THREE.Fog(this.scene.background as THREE.Color, FOG_NEAR_M * this.fogScale, FOG_FAR_M * this.fogScale);
    const th = map.theme;
    this.sky = th ? buildSky(th.sky) : this.skyDome(map.palette ? pal : undefined);
    this.scene.add(this.sky);
    const hemi = new THREE.HemisphereLight('#d6e6ff', '#8a8460', 2.2);
    const sun = new THREE.DirectionalLight('#fff1d6', 2.2);
    const SUN = sunOf(map);
    sun.position.set(SUN[0] * 100, SUN[1] * 100, SUN[2] * 100);
    if (th) {
      // the bodies' light follows the theme: its sun's colour, a sky-tinted fill, dimmer at dusk
      const L = th.sky.light;
      sun.color.setRGB(...hexRGB(th.sky.sun)).convertSRGBToLinear();
      sun.intensity = 2.2 * L;
      hemi.color.setRGB(...hexRGB(th.sky.zenith)).convertSRGBToLinear().lerp(new THREE.Color('#ffffff'), 0.55);
      hemi.groundColor.setRGB(...hexRGB(th.backdrop.low)).convertSRGBToLinear();
      hemi.intensity = 2.2 * L;
    }
    this.scene.add(hemi, sun, sun.target);
    this.lookSun = new LookSun(renderer, sun, new THREE.Vector3(...SUN).normalize());
    {
      // the sun's box only spans the map's heights (and the tallest things on it: towers, trees, a fort's keep)
      let lo = Infinity, hi = -Infinity;
      const h = map.hf.h;
      for (let i = 0; i < h.length; i++) {
        if (h[i] < lo) lo = h[i];
        if (h[i] > hi) hi = h[i];
      }
      if (hi >= lo) this.lookSun.setHeights(lo - 3, hi + SUN_CASTER_TOP_M);
    }
    installFog(this.scene, sun);

    // world
    const propsGroup = buildVoxProps(map.hf.props, map.hf);
    this.terrain = new VoxTerrain(map);
    this.grass = new VoxGrass(map);
    // trees, walls, towers, the bell tower, windmills (M7 war maps): the town's models, built in workers
    const mid: [number, number] = [map.hf.size / 2, map.hf.size / 2];
    const home = w.mapInfo.bases?.[w.team] ?? mid;
    this.mapModels = new TownPropsLoader(map.hf.props.slice(), map.hf, mid, [home[0], home[1]]); // a copy: BuildingLayer rewrites hf.props
    // M10: a themed map gets the land past its edge, its set dressing and its ambient motion
    let around: THREE.Object3D = buildSurroundings(map);
    if (th) {
      const bd = buildBackdrop(map, th);
      around = bd.group;
      this.scenery = new Scenery([...placeScenery(map, th, bd.apron), ...fieldScenery(map, th)], th);
      this.scene.add(this.scenery.group);
      // the unlit voxel props take the theme's light too
      const tint = new THREE.Color().setRGB(...hexRGB(th.sky.sun)).convertSRGBToLinear().multiplyScalar(th.sky.light);
      tint.b = Math.min(tint.b, th.sky.light);
      this.mapModels.material.color.copy(tint);
      propsGroup.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.MeshBasicMaterial | undefined;
        if (m?.color) m.color.copy(tint);
      });
    }
    this.lookSun.casters.push(this.terrain.group, propsGroup, this.mapModels.group);
    if (this.scenery) this.lookSun.casters.push(this.scenery.group);
    this.scene.add(this.terrain.group, this.grass.group, around, buildWater(map), propsGroup, this.mapModels.group);
    this.buildings = new BuildingLayer(this.scene, map.hf.props.slice(), map.hf.props, propsGroup, map.hf, {
      onRemoved: (_type, centre, size) => this.hitFx.shatter(centre, size),
    });
    this.buildings.prewarmPillars();
    this.telegraphs = new TelegraphLayer((x, z) => visualSurfaceAt(map.hf, x, z));
    this.scene.add(this.telegraphs.group, this.projs.group, this.fx.group, this.pools.group);
    // the fire blade's embers (additive) and the poison blade's drops (lit) at the swing's tip
    this.trails.setSparkPool(this.pools.add, this.pools.lit);

    this.me = makeRig(w.team, w.style, false);
    this.summonPrewarm = prewarmSummonModels(undefined, () => this.compileSummons());
    this.skinPrewarm = prewarmSkinModels(undefined, () => this.compileSkinRigs());
    this.footHeight = this.me.height;
    this.scene.add(this.me.root, this.me.shadow);
    this.scene.add(this.crowd.group);
    this.blobs.attach(this.scene);

    this.input = new Input(renderer.domElement, {
      onAimMode: (m) => this.hud.setAimMode(m === 'lock', m === 'lock' ? '照準: 画面中央（Alt で切替）' : '照準: カーソル（右ドラッグで回転）'),
      onItem: (k, shift) => this.useItem(k, shift),
      onKey: (code, e) => this.onKey(code, e),
      onClick: () => this.onClick(),
      onKeyUp: (code) => {
        if (code === RADIO_KEY.code) this.radio?.release();
      },
    });
    this.mode = w.mode || 'war_5';
    this.hud = new CombatHud(parent, w.loadout, MASTER.config.skill_slots, { family: 'styles', id: w.style, label: styleLabel(w.style) }, (i) => (this.input.slot = i), this.mode);
    void preloadIcons(screenIcons('match', { style: w.style, loadout: w.loadout }));
    this.hud.setAimMode(true, '照準: 画面中央（Alt で切替）');
    this.hud.log = this.log;
    this.fb = new FeedbackHud(this.hud.root, this.hud.crosshair, this.hud.regions.tr, this.log, w.team);
    this.logView = new MessageLogView(this.hud.regions.bl, this.log);
    // the app's audio (music.ts): the SFX on its sfx bus; the music and ambience follow this battle
    const audio = appAudio();
    this.music = audio.music;
    this.sfx = new Sfx(() => new AudioContext(), browserStore, audio.mgr);
    this.sfxOff = this.sfx.listen(document);
    const showVolumes = () => {
      this.hud.setVolume(audio.mgr.sfxVolume, audio.mgr.muted);
      this.hud.setMusicVolume(audio.mgr.musicVolume, audio.mgr.muted);
      this.hud.settings.setVoiceVolume(audio.mgr.voiceVolume, audio.mgr.muted);
    };
    audio.mgr.listeners.add(showVolumes);
    this.volumesOff = () => {
      audio.mgr.listeners.delete(showVolumes);
      this.hud.settings.dispose(); // also unhooks its 全体 / 環境音 from the manager
    };
    showVolumes();
    this.hud.settings.bindMix(audio.mgr);
    this.hud.onVolume = (v) => audio.mgr.setSfxVolume(v);
    // the settings screen (H / Esc / ⚙): a dialog like the others (the pointer is released, keys do not move us)
    this.hud.onSettings = () => this.syncModal();
    this.dialogsOff = onDialogs(() => this.syncModal()); // a kit confirm (ui/dialog.ts) is a dialog too
    this.hud.settings.setHoldRepeat(holdRepeat());
    this.hud.onHoldRepeat = (on) => saveHoldRepeat(on);
    this.hud.onMusicVolume = (v) => audio.mgr.setMusicVolume(v);
    this.musicPrev = this.music.context;
    this.range = !!mapDef(w.mapInfo.id)?.range;
    this.music.setContext(this.range ? 'tutorial' : 'battle'); // the range: the calm bed, never the combat track
    this.music.provider = () => this.musicFeed();
    // a pick strike near the camera (minefx.ts)
    mineAudio.tink = (x, y, z) => this.sfxAt('mine', [x, y, z], 0.7);
    this.shake.strength = loadShake();
    this.hud.setShake(this.shake.strength);
    this.hud.onShake = (v) => {
      this.shake.strength = v;
      this.hud.setShake(v);
      saveShake(v);
    };

    // war layer
    this.mining = new MiningTracker(this.mode);
    const md = mapDef(w.mapInfo.id);
    this.nodes = nodePlacements(md?.crystals ?? [], (x, z) => map.hf.heightAt(x, z));
    this.crystals = new CrystalNodes(this.nodes, (x, z) => map.hf.heightAt(x, z), MASTER.config.mining_range_m);
    this.horses = new Horses(this.scene, () => walkSpeedMps() * TUNING.horse.speed_mul * (this.w.horse?.rideSpeed ?? 1));
    this.horses.onSound = (name, x, y, z, gain) => this.sfxAt(name, [x, y, z], gain);
    if (w.horse) {
      this.horses.setLook(w.id, w.horse.set, w.team);
      // the starter horses of both teams, built while idle before the first call (a model takes about a second)
      requestHorseModel(starterLook(0));
      requestHorseModel(starterLook(1));
      requestHorseModel({ ...starterLook(w.team), ...w.horse.set, team: w.team });
    }
    this.scene.add(this.crystals.group);
    this.war.setSelf(w.id, w.team);
    this.warHud = new WarHud(this.hud.regions.tc, w.team);
    this.warHud.root.style.display = 'none';
    this.radio = new RadioController(this.hud.root, TEAM_COLOUR[w.team] ?? '#fff', {
      myId: () => this.w.id,
      send: (line, voice) => this.io.sendJSON({ t: 'radio', line, voice }),
      toast: (t) => this.hud.toast(t, performance.now(), 1400),
      sender: (id) => {
        const m = this.meta.get(id), style = m?.style ?? (id === this.w.id ? this.w.style : undefined);
        return { name: m?.name ?? `#${id}`, style, styleLabel: style ? styleLabel(style) : '?', bot: !!m?.bot };
      },
      posOf: (id) => this.posOf(id),
      groundY: (x, z) => this.map.hf.heightAt(x, z),
      self: () => this.posOf(this.w.id) ?? [0, 0, 0],
      ndc: (x, y, z) => {
        const v = this.projV.set(x, y, z).project(this.camera3);
        return { x: v.x, y: v.y, behind: v.z > 1 };
      },
      view: () => this.viewSize(),
    }, this.input, new RadioVoice(audio.mgr));
    this.hud.onVoiceVolume = (v) => audio.mgr.setVoiceVolume(v);
    this.hud.onVoice = (v) => saveVoice(browserStore, v);
    this.hud.settings.setVoice(this.radio.myVoice());
    this.hud.settings.setRadio(this.radio.prefs);
    this.hud.onRadioPrefs = (p) => {
      saveRadioPrefs(browserStore, p);
      this.radio.setPrefs({ ...this.radio.prefs, ...p });
    };
    this.tutHud = new TutorialHud(this.hud.regions.tl, this.hud.root, (o) => this.io.sendJSON({ t: 'tut', ...o }), (how) => markTutorial(how));
    this.minimap = new Minimap(this.hud.regions.tr, map, w.team, w.mapInfo.bases, this.nodes, this.hud.root);
    this.actionBar = new ActionBar(this.hud.regions.br, (id) => this.pressAction(id));
    this.econ = new EconHud(this.hud.regions, w.team, itemBudget(this.mode), {
      trade: (to, n) => this.io.sendJSON({ t: 'trade', req: newReq('t'), to, n }),
      answer: (req, from, ok) => this.answerOffer(req, from, ok),
      warehouse: (n, deposit) => {
        const req = newReq('w');
        this.whReqs.set(req, deposit);
        this.io.sendJSON({ t: 'warehouse', req, n, deposit });
      },
      onModal: () => this.syncModal(),
    }, this.actionBar);
    this.prep = new PrepScreen(this.hud.root, w.style, w.loadout, {
      submit: (style, skills) => this.io.sendJSON({ t: 'loadout', style, skills }),
      onToggle: () => this.syncModal(),
      onRadio: () => this.radio.toggleTouch(),
    });
    this.prep.setOwned(w.weapons ?? []);
    this.minimap.setWarehouse(warehouseOf(w.mapInfo, w.team));
    this.campMenu = new CampMenu(this.hud.root, {
      warehouse: () => this.openWarehouse(performance.now()),
      restyle: () => this.openRestyle(performance.now()),
      settings: () => this.hud.settings.toggle(true),
    }, () => !!this.touchHud);
    this.rangeHud = new RangeHud(this.hud.regions.tl, (o) => this.io.sendJSON({ t: 'range', ...o }), () => this.prep.toggle());
    if (this.range) {
      // the practice range: no economy, no build / mine / summon; every skill in the style screen
      this.econ.showEconomy(false);
      this.actionBar.hide(['mine', 'build', 'summon']);
      this.prep.setRange();
      this.hud.settings.setKeys(keyRows({ range: true }));
    }
    this.build = new BuildMode(this.hud.regions.br, this.mode, this.buildings.modelCache);
    this.scene.add(this.build.group);
    this.result = new ResultScreen(this.hud.root);
    this.result.who = (id) => this.meta.get(id);
    this.summonMenu = new SummonMenu(this.hud.regions.br, (i) => this.pickSummon(i));
    this.bannerEl = document.createElement('div');
    this.bannerEl.className = 'summon-banner';
    this.hud.root.appendChild(this.bannerEl);
    this.perfOverlay = new PerfOverlay(this.hud.root, {
      ping: this.ping, transport: () => this.transport, quality: () => this.quality,
      // stay under the top-left region (buff chips + economy line) and the top-centre war panels (the A side's
      // score panel reaches left over the overlay's width): both can grow past the CSS top
      under: () => {
        let b = -Infinity;
        for (const e of [this.hud.regions.tl, this.hud.regions.tc]) {
          const r = e.getBoundingClientRect();
          if (r.height > 0) b = Math.max(b, r.bottom);
        }
        return b === -Infinity ? null : b - this.hud.root.getBoundingClientRect().top;
      },
    });
    if (perfWanted(location.search)) this.perfOverlay.toggle(true);
    this.fxBudget.enabled = fxBudgetWanted(location.search);
    this.elem.budget = this.fxBudget;
    this.setQuality(loadQuality(touchMode(pageTouchEnv())));
    this.setupTouch();

    // face the map centre from the base
    const base = w.mapInfo.bases[w.team] ?? [map.hf.size / 2, map.hf.size / 2];
    this.cam.yaw = Math.atan2(-(map.hf.size / 2 - base[0]), -(map.hf.size / 2 - base[1]));
    this.cam.pitch = 0.32;

    window.addEventListener('resize', this.onResize);
    this.resize();
    renderer.setAnimationLoop((t: number) => this.frame(t));
  }

  private readonly onResize = () => this.resize();

  /** the graphics preset (quality.ts) in use */
  quality: Quality = 'high';
  private knobs = QUALITY.high;
  /** frames drawn (far rigs update on every farRigEvery-th, spread by id) */
  private frameNo = 0;
  /** the war's plate cap (warPlateCap) and last frame's cut: plates further than it (from me) are hidden */
  private plateCap = Infinity;
  private plateCut = Infinity;
  private readonly plateDists: number[] = [];
  readonly ping = new PingMeter();
  /** the map's tree, wall, tower, belfry and windmill models (town/props; M7) */
  private mapModels!: TownPropsLoader;
  /** the map's fog distance factor (its look; a misty map draws the fog nearer) */
  private fogScale = 1;
  /** the sky dome (follows the camera) */
  private sky!: THREE.Mesh;
  /** the cloud detail the themed sky was built with */
  private skyClouds: SkyClouds = 'full';
  /** M10 themed maps: the set dressing and the ambient motion */
  private scenery: Scenery | null = null;
  private ambient: Ambient | null = null;
  /** the transport of the game session, shown by the performance overlay */
  transport: 'WT' | 'WS' = 'WT';
  readonly perfOverlay: PerfOverlay;

  /** applies a graphics preset now; save: remember it (ryoiki.quality) */
  setQuality(q: Quality, save = false): void {
    const k = (this.knobs = QUALITY[q]);
    this.quality = q;
    this.plateCap = warPlateCap(q);
    this.post.setQuality(q);
    this.lookSun.setQuality(q);
    setFogQuality(q);
    setRimQuality(q);
    this.renderer.setPixelRatio(pixelRatioFor(k, window.devicePixelRatio));
    // a new preset starts the governor over (its steps are relative to the preset)
    this.governor?.reset();
    this.applyGovernor();
    const fog = this.scene.fog as THREE.Fog;
    fog.near = FOG_NEAR_M * k.distScale * this.fogScale;
    fog.far = FOG_FAR_M * k.distScale * this.fogScale;
    this.terrain.distScale = k.distScale;
    this.grass.density = k.grassScale;
    const th = this.map.theme;
    if (th) {
      const sq = SCENERY_QUALITY[q];
      if (this.scenery) {
        this.scenery.shadowM = this.lookSun.castM;
        this.scenery.shadowReach = Math.min(4, Math.hypot(this.lookSun.dir.x, this.lookSun.dir.z) / Math.max(0.05, this.lookSun.dir.y));
        this.scenery.density = sq.dress;
        this.scenery.fineM = 70 * k.distScale;
        this.scenery.farM = fog.far * 1.05;
      }
      if (!this.ambient) {
        this.ambient = new Ambient(this.map, th, 1);
        this.scene.add(this.ambient.group);
      }
      this.ambient.setScale(sq.particles, sq.mist);
      if (this.skyClouds !== sq.clouds) {
        // the sky is rebuilt with the preset's cloud detail (none on low, two octaves on mid)
        this.skyClouds = sq.clouds;
        const pos = this.sky.position.clone();
        this.scene.remove(this.sky);
        this.sky.geometry.dispose();
        (this.sky.material as THREE.Material).dispose();
        this.sky = buildSky(th.sky, sq.clouds);
        this.sky.position.copy(pos);
        this.scene.add(this.sky);
      }
    }
    if (save) saveQuality(q);
    this.touchHud?.setQuality(q);
    this.resize();
  }

  /** shows / hides the performance overlay and remembers it (ryoiki.perf) */
  togglePerf(): void {
    this.perfOverlay.toggle();
    savePerf(this.perfOverlay.on);
  }

  /** touch page: the touch HUD now; auto setting on a device without a fine pointer: on its first touch */
  private setupTouch(): void {
    const touch = touchMode(pageTouchEnv());
    applyInputMode(document, touch);
    if (touch) this.mountTouch();
    else if (pageTouchEnv().setting === 'auto') window.addEventListener('pointerdown', this.onFirstTouch);
  }

  private readonly onFirstTouch = (e: PointerEvent): void => {
    if (e.pointerType !== 'touch' || this.touchHud || this.disposed || !touchMode(pageTouchEnv(true))) return;
    window.removeEventListener('pointerdown', this.onFirstTouch);
    applyInputMode(document, true);
    this.setQuality(loadQuality(true));
    this.mountTouch();
  };

  private mountTouch(): void {
    this.touchHud = new TouchHud(this.hud.root, this.input, {
      // a ≡ entry is its key, through the same path as the keyboard (onKey)
      onMenu: (code) => {
        this.input.press(code, true);
        this.input.press(code, false);
      },
      slots: this.hud.slotsEl,
      actionBar: this.actionBar.root,
      quality: { current: this.quality, onPick: (q) => this.setQuality(q, true) },
      onPerf: () => this.togglePerf(),
    });
    this.hud.setAimMode(true, '');
    this.resize();
  }
  private sfxOff: (() => void) | null = null;
  /** stops the lost-context watch (look/glrecover.ts) */
  glLostOff: (() => void) | null = null;
  private volumesOff: (() => void) | null = null;
  private dialogsOff: (() => void) | null = null;
  private music!: MusicSystem;
  /** the music's context before this scene (the lobby's), restored by dispose */
  private musicPrev: MusicContext = 'off';
  /** the war's result for the music: did my side win (null: none yet, or a draw) */
  private musicWon: boolean | null = null;
  private disposed = false;

  /** the war state the music reads each tick (music.ts) */
  private musicFeed() {
    const ph = this.phase();
    const tut = this.tutHud?.msg;
    return {
      phase: (ph || null) as WarPhase | null,
      remainingS: this.warHud.remainingMs(performance.now()) / 1000,
      won: ph === 'resolution' ? this.musicWon : null,
      alive: this.meView.state !== St.Dead,
      tutFight: !!tut && tut.ch === tut.chs.length,
    };
  }

  /**
   * Stops the game and frees it: the loop, the listeners and the input, every rig, the terrain and
   * buildings (their model workers) and the build preview, the rest of the scene's GPU resources,
   * the DOM and the renderer (a town sortie goes back to the town). The shared model caches stay for
   * the next scene.
   */
  /**
   * 設定 「通信方式」 in the war: the page's one choice (main.ts TransportPicker, saved in localStorage; the battle
   * rooms' lobby shows the same), used from the next connection — the session this war runs on stays
   */
  bindTransport(t: { readonly pref: TransportPref; setPref(v: TransportPref): void }): void {
    this.hud.onTransport = (v) => t.setPref(v);
    this.hud.settings.setTransport(t.pref);
    this.hud.settings.setTransportNote('次の接続から有効');
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.glLostOff?.();
    this.renderer.setAnimationLoop(null);
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('pointerdown', this.onFirstTouch);
    this.stopBackgroundWork();
    this.input.dispose();
    this.sfxOff?.();
    this.volumesOff?.();
    this.dialogsOff?.();
    this.sfx.close();
    this.music.provider = null;
    this.music.setContext(this.musicPrev);
    mineAudio.tink = null;
    for (const id of [...this.remotes.keys()]) this.dropRemote(id);
    for (const { rig } of this.showcase) {
      this.scene.remove(rig.root, rig.shadow);
      rig.dispose();
    }
    this.showcase = [];
    this.scene.remove(this.me.root, this.me.shadow);
    this.me.dispose();
    // (a stand-in Game of the tests has no batch)
    if (this.crowd) this.scene.remove(this.crowd.group);
    this.crowd?.dispose();
    this.blobs?.dispose();
    this.scene.remove(this.terrain.group, this.grass.group);
    this.mapModels?.stop(); // a stand-in Game (tests) has none
    this.terrain.dispose();
    this.grass.dispose();
    // the build preview gives its model back first, then the building layer frees its models and
    // terminates its model workers (each its own JS heap: one sortie after another leaked them)
    this.build.dispose();
    this.buildings.dispose();
    this.tutHud?.dispose();
    this.radio?.dispose();
    this.rangeHud?.dispose();
    releaseScene(this.scene);
    this.touchHud?.dispose();
    this.touchHud = null;
    this.hud.root.remove();
    this.renderer.domElement.remove();
    const dev = (this.renderer.backend as unknown as { device?: GPUDevice }).device;
    this.post.dispose();
    this.lookSun.dispose();
    this.renderer.dispose();
    dev?.destroy();
  }

  /** the sky: a gradient dome; a map with its own palette tints it (its sky at the top, its fog at the horizon) */
  private skyDome(pal?: ReturnType<typeof paletteOf>): THREE.Mesh {
    const g = new THREE.SphereGeometry(1500, 24, 16);
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    const col = new Float32Array(pos.count * 3);
    const top = new THREE.Color('#6fa3d8'), hor = new THREE.Color('#d8e6ee'), low = new THREE.Color('#c3d3c9');
    if (pal) {
      top.setRGB(...(pal.sky as [number, number, number])).multiplyScalar(0.82);
      hor.setRGB(...(pal.fog as [number, number, number]));
      low.copy(hor).multiplyScalar(0.93);
    }
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i) / 1500;
      if (y >= 0) c.copy(hor).lerp(top, Math.pow(y, 0.6));
      else c.copy(hor).lerp(low, Math.min(1, -y * 4));
      col.set([c.r, c.g, c.b], i * 3);
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false }));
    m.renderOrder = -1;
    m.name = 'sky';
    return m;
  }

  private resize(): void {
    const el = this.renderer.domElement.parentElement!;
    const wpx = el.clientWidth || window.innerWidth, hpx = el.clientHeight || window.innerHeight;
    this.renderer.setSize(wpx, hpx, false);
    this.camera3.aspect = wpx / hpx;
    this.camera3.fov = this.baseFov = verticalFovDeg(MASTER.config.camera_horizontal_fov_deg, wpx / hpx);
    this.drawnFov = this.camera3.fov;
    this.camera3.updateProjectionMatrix();
    this.hud.resize(wpx, hpx, !!this.touchHud);
  }

  // ------------------------------------------------------------ network in

  onDatagram(buf: ArrayBuffer): void {
    const t0 = this.sec ? performance.now() : 0;
    this.onDatagramBody(buf);
    if (this.sec) this.sec.add('snapshot', performance.now() - t0);
  }

  /** the session's snapshot decoder: MsgSnapD on the WebSocket is a delta against what came before */
  private readonly snapDec = new SnapDecoder();

  private onDatagramBody(buf: ArrayBuffer): void {
    const s = this.snapDec.decode(buf, this.w.mapInfo.size);
    if (!s) return;
    const now = performance.now();
    this.clock.observe(s.tick, now);
    if (!s.noSelf) this.applySelf(s, now);
    const t = Math.floor((s.tick * 1000) / this.w.tickHz);
    for (const e of s.entities) {
      let r = this.remotes.get(e.id);
      if (!r) r = this.addRemote(e.id, e.team, e.kind);
      r.lastSeen = now;
      r.stealthHidden = false;
      r.interp.push(t, { x: e.x, y: e.y, z: e.z, yaw: e.yaw, state: e.state, flags: e.flags, hp: e.hp, maxHp: e.maxHp, statusBits: e.statusBits });
    }
  }

  private applySelf(s: Snapshot, now: number): void {
    const me = s.self;
    const hi = this.w.horse;
    const mods = modsFromSnapshot(me, hi ? { speed: hi.rideSpeed, accel: hi.rideAccel, turn: hi.rideTurn } : undefined);
    this.meHorse.hp = me.horseHp;
    this.meHorse.maxHp = me.horseMaxHp;
    this.meHorse.flags = me.horseFlags;
    this.meHorse.wait = me.horseWait;
    const before: V3 = [this.rec.pred.state[S.X], this.rec.pred.state[S.Y], this.rec.pred.state[S.Z]];
    const wasReady = this.rec.ready;
    if (!this.rec.onSnapshot(s.tick, s.ackSeq, me.body, mods, me.state === St.Dead)) return;
    this.ping.acked(s.ackSeq, now);
    const st = this.rec.pred.state;
    const after: V3 = [st[S.X], st[S.Y], st[S.Z]];
    if (!wasReady) {
      this.prevPos = after.slice() as V3;
      this.curPos = after.slice() as V3;
    } else {
      const d: V3 = [before[0] - after[0], before[1] - after[1], before[2] - after[2]];
      const err = Math.hypot(...d);
      this.corrections.n++;
      if (err > 0.01) this.corrections.over1cm++;
      this.corrections.max = Math.max(this.corrections.max, err);
      if (err < TUNING.reconcile_snap_m) {
        // keep the drawn body where it was and let the error fade (see frame)
        for (let k = 0; k < 3; k++) this.visOff[k] += d[k];
      } else this.visOff = [0, 0, 0];
      this.curPos = after;
    }
    const statuses = new Set<string>();
    this.w.statuses.forEach((id, k) => {
      if (me.statusBits & (1 << k)) statuses.add(id);
    });
    if (me.state === St.Unsummon && this.meView.state !== St.Unsummon) this.flashAt(this.w.id, this.w.team, 'unsummon', now);
    this.meView = { hp: me.hp, maxHp: me.maxHp, pw: me.pw, maxPw: me.maxPw, state: me.state, statuses, primed: (me.modFlags & ModPrimed) !== 0 };
    this.meBits = me.statusBits;
    if (me.state === St.Dead && this.respawnAt) {
      this.hud.center(`撃破されました　復帰まで ${Math.max(0, Math.ceil((this.respawnAt - now) / 1000))} 秒`);
    }
    this.ready = true;
  }

  private addRemote(id: number, team: number, kind: number): Remote {
    const m = this.meta.get(id);
    const rig = makeRig(team, m?.style, kind === Kind.Dummy, m?.summon);
    this.scene.add(rig.root, rig.shadow);
    const r: Remote = { id, rig, interp: new Interp(), lastSeen: 0, action: null, last: null, prevX: NaN, prevZ: NaN, skipDt: 0 };
    this.remotes.set(id, r);
    return r;
  }

  private dropRemote(id: number): void {
    this.forgetStatus(id);
    const r = this.remotes.get(id);
    if (!r) return;
    this.scene.remove(r.rig.root, r.rig.shadow);
    r.rig.dispose();
    this.horses.drop(id);
    this.remotes.delete(id);
    this.sprintDust.drop(id);
    this.channels.delete(id);
    this.hud.removePlate(id);
    this.focus.forget(id);
  }

  /**
   * The status looks follow statusBits, which stay true when notices are culled (spec 6.12): each look is
   * set on or off from the body's bits, except for STATUS_NOTICE_HOLD_MS after a notice about it (the
   * drawn bits lag the notice by the interpolation delay; they must not undo it).
   */
  private statusFromBits(id: number, bits: number, now: number): void {
    for (let k = 0; k < BODY_STATUSES.length; k++) {
      const at = this.statusNoticeAt.get(id * 8 + k);
      if (at !== undefined && now - at < STATUS_NOTICE_HOLD_MS) continue;
      const st = BODY_STATUSES[k];
      this.status.set(id, st, hasStatus(bits, this.w.statuses, st), now);
    }
  }

  /** the status looks, hit causes and notice times of a body that is gone */
  private forgetStatus(id: number): void {
    this.status.drop(id);
    this.lastHitSkill.delete(id);
    for (let k = 0; k < BODY_STATUSES.length; k++) this.statusNoticeAt.delete(id * 8 + k);
  }

  /** where a body's status looks go: its feet while it is drawn (self, a shown remote, a showcase model), else null */
  /** the fx budget's tier of a body's status looks this frame */
  private readonly statusTier = (id: number, p: readonly [number, number, number]): FxTier => this.fxBudget.statusTier(this.whoOf(id), p[0], p[2]);
  private readonly statusPos = (id: number): V3 | null => {
    const rig = id < 0 ? this.showcase[-1 - id]?.rig : id === this.w.id ? this.me : this.remotes.get(id)?.rig;
    if (!rig || !rig.root.visible) return null;
    if (id >= 0 && id !== this.w.id && !this.remotes.get(id)?.last) return null;
    return id === this.w.id || id < 0 ? [rig.root.position.x, rig.root.position.y, rig.root.position.z] : this.posOf(id);
  };

  /** the drawn position of an actor (self: predicted; others: interpolated) */
  private posOf(id: number): V3 | null {
    if (id === this.w.id) return [this.me.root.position.x, this.me.root.position.y, this.me.root.position.z];
    const r = this.remotes.get(id);
    return r?.last ? [r.last.x, r.last.y, r.last.z] : null;
  }

  private colourFor(id: number): string {
    if (id === this.w.id) return TELEGRAPH_COLOURS.self;
    const team = this.meta.get(id)?.team;
    return team === this.w.team ? TELEGRAPH_COLOURS.ally : TELEGRAPH_COLOURS.enemy;
  }

  /** my team's composition for the 出撃準備 screen: every player of my team (bots too; no dummies) */
  teamComposition(): CompEntry[] {
    const styles: (string | undefined)[] = [];
    for (const [id, p] of this.meta) {
      if (p.team !== this.w.team || p.kind === Kind.Dummy) continue;
      styles.push(id === this.w.id ? this.w.style : p.style);
    }
    return composition(styles);
  }

  onJSON(m: { t: string; [k: string]: unknown }): void {
    this.events.push(m);
    if (this.events.length > 500) this.events.splice(0, 100);
    const now = performance.now();
    switch (m.t) {
      case 'player': {
        const id = m.id as number;
        const meta = readPlayerMeta(m);
        this.meta.set(id, meta);
        if (m.horse) this.horses.setLook(id, m.horse as Record<string, string>, meta.team);
        this.warHud.setRoster(warRoster(this.meta.values()));
        this.prep.setTeam(this.teamComposition());
        if (id === this.w.id) {
          this.onSelfMeta(meta, now);
          break;
        }
        const r = this.remotes.get(id);
        // the first snapshot may have made a rig before this message, or the player summoned or
        // unsummoned: rebuild it as the summon, or as the infantry style (never style-less)
        if (r) {
          const was = r.rig;
          r.rig = refreshRig(this.scene, r.rig, meta, Kind.Dummy);
          if (r.rig !== was) this.channels.delete(id); // a new body: any channel of the old one is over
          const flash = formChange(meta.summon, this.isDead(id)).flash;
          if (r.rig !== was && (meta.summon || was.summon) && r.last && flash) this.flashAt(id, meta.team, flash, now);
        }
        break;
      }
      case 'seat': {
        // a seat of my team changed hands (battle rooms): the left player's bot, or the player back
        const line = seatLine(m.ev, m.name);
        if (line) this.hud.toast(line, now, 3000);
        break;
      }
      case 'left':
        this.downed.delete(m.id as number);
        this.dropRemote(m.id as number);
        this.meta.delete(m.id as number);
        this.warHud.setRoster(warRoster(this.meta.values()));
        this.prep.setTeam(this.teamComposition());
        break;
      case 'cast':
        this.onCast(m.id as number, m.skill as string, m.aim as { yaw: number; pitch: number; gx: number; gz: number }, m.atMs as number, now);
        break;
      case 'castCancel':
        // a cast cancelled (stun, death): its telegraphs go now
        this.onCastCancel(m.id as number, m.skill as string | undefined);
        break;
      case 'horse': {
        // M14: a horse called, mounted, got off, cut off, fallen; a refused call (to me alone)
        const id = m.id as number, ev = m.ev as string, why = (m.why as string) ?? '';
        if (ev === 'fail') {
          const left = (m.untilMs as number) ? Math.max(0, ((m.untilMs as number) - this.clock.now(now)) / 1000) : 0;
          this.hud.toast(`${HORSE_FAIL_TEXT[why] ?? '今は馬を呼べません'}${left >= 1 ? `（あと ${Math.ceil(left)} 秒）` : ''}`, now);
          break;
        }
        const p = this.posOf(id);
        const yaw = id === this.w.id ? this.me.root.rotation.y : this.remotes.get(id)?.last?.yaw ?? 0;
        const dur = (m.untilMs as number) ? Math.max(200, (m.untilMs as number) - this.clock.now(now)) : this.w.horse?.castMs ?? 1500;
        this.horses.event(id, ev, why, now, dur, p ? { x: p[0], y: p[1], z: p[2], yaw, mounted: false, onGround: true } : null);
        if (id === this.w.id && ev === 'down') {
          this.hud.toast('馬が倒れた！', now, 2500);
          this.shake.add(now, 0.35);
        }
        if (id === this.w.id && ev === 'cancel' && why === 'hit') this.hud.toast('攻撃を受けて呼び出しが止まりました', now);
        break;
      }
      case 'radio':
        // our team's line (the server never relays the enemy's): a cut-in, a marker, a ping, a voice
        this.radio.onMsg(m, now);
        break;
      case 'castFail': {
        const sk = m.skill ? anySkill(m.skill as string, this.mode) : undefined;
        this.hud.toast(`${sk ? sk.name + ': ' : ''}${CAST_FAIL_TEXT[m.reason as string] ?? '技を出せませんでした'}`, now);
        if (this.meActionSeq && (m.seq as number) >= this.meActionSeq) {
          this.meAction = null;
          this.lockUntil = 0;
          this.telegraphs.remove('self-local');
          this.telegraphs.removeUnstarted(landKey(this.w.id), performance.now(), this.drawT);
        }
        break;
      }
      case 'hit': {
        const dst = m.dst as number;
        if (m.skill) this.lastHitSkill.set(dst, { skill: m.skill as string, at: now, src: m.src as number });
        // an accepted direct hit interrupts mining on the server; a DoT tick (status set) does not
        if (dst === this.w.id && !m.blocked && !m.status) this.horseCombatAt = now;
        // base-camp: enemy damage dealt or taken (DoT ticks too) holds a style change off (server restyle_peace_ms)
        if (!m.blocked && ((m.amount as number) || 0) > 0 && m.src !== dst && (dst === this.w.id || m.src === this.w.id)) this.campCombatAt = now;
        if (m.horse && !m.blocked) {
          this.horses.flash(dst, 0.6);
          if ((m.amount as number) >= 120) this.horses.stumble(dst, now);
        }
        if (dst === this.w.id && !m.blocked && !m.status) {
          this.mining.interrupt(now);
          this.mineStopped(this.mineToggle.hit(), now);
        }
        if (!m.blocked) this.buildings.hit(dst, (m.amount as number) || 0);
        const p = this.posOf(dst) ?? this.buildingPos(dst);
        if (!p) break;
        const sk = m.skill ? anySkill(m.skill as string, this.mode) : undefined;
        // a visual dash shows the number and the reaction at its drawn contact (Task 34)
        const dash = this.hitFx.dashMoment(m.src as number, dst, sk, this.hitWorld(now));
        // mass war: words over bodies (無効, 痺れ, 盾) only where I am involved, as the numbers (wordFloatShows)
        const words = wordFloatShows(this.w.id, this.targetId, dst, m.src as number);
        if (m.blocked && words) this.hud.float('無効', p[0], p[1], p[2], 'blocked', dash?.wall ?? now);
        // 痺れ went off on a neighbour: the arc (skill 'static_arc', no SkillDef) is called out over its target
        if (m.skill === STATIC_ARC && !m.blocked && words) this.hud.float('痺れ', p[0], p[1] + 0.6, p[2], 'status', now);
        // M3: a hit on a 盾持ち's front shield (reduced): 「盾」 over it, besides the number
        if (m.guard && !m.blocked && words) this.hud.float('盾', p[0], p[1] + 0.9, p[2], 'guard', dash?.wall ?? now);
        // the healer's 加護 took part of it
        if (m.absorb && !m.blocked && words) this.hud.float(`加護 ${m.absorb as number}`, p[0], p[1] + 1.0, p[2], 'guard aegis', dash?.wall ?? now);
        if ((m.amount as number) > 0 || !m.status) {
          // numbers: only mine (grouped per frame: an area skill's targets make one total) and the ones I take (merged)
          const role = floatRole(m.src as number, dst, this.w.id), tier = powerTier(sk?.power ?? 0);
          const amount = (m.amount as number) || 0, wall = dash?.wall ?? now;
          if (role === 'mine') this.mineHits.push({ dst, amount, skill: m.status ? `dot:${dst}` : ((m.skill as string) ?? `x:${dst}`), tier, p: [p[0], p[1], p[2]], wall });
          else if (role === 'me') this.showNumber('me', amount, 1, p, floatClass(role, tier)!, wall, now);
        }
        // a blocked or shield-guarded hit clanks: mine or on me in the middle, others' near me by position
        if (m.blocked || m.guard) {
          if (m.src === this.w.id || dst === this.w.id) this.sfx.play('block', 0.8, 0, Math.max(0, (dash?.wall ?? now) - now) / 1000);
          else if (Math.hypot(p[0] - this.me.root.position.x, p[2] - this.me.root.position.z) <= FXT.audio.hit_other_max_m) this.sfxAt('block', p, 0.45);
        }
        if (!m.blocked) this.hitFeedback(m.src as number, dst, (m.amount as number) || 0, !!m.status, sk, p, dash?.wall ?? now, now);
        if (!m.blocked && !m.status) this.hitReaction(dst, m.src as number, m.skill as string | undefined, now, dash);
        this.hitFx.hit(m as unknown as { src: number; dst: number; blocked?: boolean; status?: string; skill?: string }, sk, this.hitWorld(now),
          this.fxBudget.tier(this.hitWho(m.src as number, dst), p[0], p[2], 'hit'));
        break;
      }
      case 'heal': {
        // the healer's ally skill restored HP (server healMsg): motes rising on the healed; a green +N where I am
        // involved (my heal, or healed myself), merged per target like my numbers
        const dst = m.dst as number, src = m.src as number;
        const p = this.posOf(dst);
        if (!p) break;
        const sk = anySkill(m.skill as string, this.mode);
        this.elem.impact(sk, [p[0], p[1], p[2]], now, this.fxBudget.tier(this.hitWho(src, dst), p[0], p[2], 'impact'));
        if ((src === this.w.id || dst === this.w.id) && (m.amount as number) > 0) {
          const key = `heal:${dst}`, r = this.numbers.add(key, (m.amount as number) || 0, 1, now);
          this.numbers.attach(key, this.hud.float(`+${r.total.toLocaleString('ja-JP')}`, p[0], p[1] + 0.3, p[2], 'heal', now, r.h));
        }
        break;
      }
      case 'status': {
        {
          const id = m.id as number, st = m.status as string;
          const hit = this.lastHitSkill.get(id);
          const src = hit && now - hit.at < STATUS_SRC_MS ? hit.skill : undefined;
          this.status.set(id, st, !!m.on, now, src);
          const k = (BODY_STATUSES as readonly string[]).indexOf(st);
          if (k >= 0) this.statusNoticeAt.set(id * 8 + k, now);
        }
        if (!m.on) break;
        {
          // an enemy slipped into stealth: hide its rig now instead of waiting remote_hide_after_ms
          const r = this.remotes.get(m.id as number);
          if (r && stealthNoticeHides({ status: m.status as string, on: true }, r.rig.team, this.w.team)) r.stealthHidden = true;
        }
        const p = this.posOf(m.id as number);
        const by = this.lastHitSkill.get(m.id as number);
        const src = by && now - by.at < STATUS_SRC_MS ? by.src : -1;
        if (p && wordFloatShows(this.w.id, this.targetId, m.id as number, src)) this.hud.float(statusLabel(m.status as string), p[0], p[1] + 0.5, p[2], 'status', now);
        break;
      }
      case 'kill': {
        const p = this.posOf(m.dst as number);
        const mine = m.src === this.w.id;
        if (p) this.hud.float('撃破', p[0], p[1] + (mine ? 1.5 : 0.8), p[2], mine ? 'kill mine' : 'kill', now);
        // my assist (server assist.go: my damage or control on it in the last 10 s): a smaller gold word above the kill
        if (p && !mine && Array.isArray(m.ast) && (m.ast as unknown[]).includes(this.w.id)) this.hud.float('アシスト', p[0], p[1] + 1.6, p[2], 'kill assist', now);
        this.killFeedback(m.src as number, m.dst as number, p, now);
        const from = this.posOf(m.src as number);
        if (from) this.rigOf(m.dst as number)?.setFallFrom(from[0], from[2]);
        break;
      }
      case 'respawn':
        this.downed.add(m.id as number);
        if (m.id === this.w.id) {
          this.respawnAt = now + (m.inSec as number) * 1000;
          this.regenUntil = { HP: 0, PW: 0 }; // a dead player's item regens end (server ItemTick)
        }
        break;
      case 'spawn':
        this.downed.delete(m.id as number);
        if (m.id === this.w.id) {
          this.respawnAt = 0;
          this.hud.center('');
        }
        break;
      case 'move': {
        // a dash: the server moved the body at once; its end point aims the visual arc (spec 6.9)
        const t = moveTarget({ id: m.id, skill: m.skill, pos: m.pos });
        if (t) (t.id === this.w.id ? this.me : this.remotes.get(t.id)?.rig)?.setDashTarget(...t.pos);
        break;
      }
      case 'proj': {
        // the caster's style colours basic_magic's orb as its staff glow
        const src = m.src as number;
        const style = this.meta.get(src)?.style ?? (src === this.w.id ? this.w.style : undefined);
        const pw = this.whoOf(src), pp = m.pos as V3;
        this.projWho.set(m.proj as number, pw);
        this.projs.add(m.proj as number, anySkill(m.skill as string, this.mode), pp, m.vel as V3, now, m.to as V3 | undefined, m.flightMs as number | undefined, style,
          this.fxBudget.tier(pw, pp[0], pp[2], 'proj'));
        break;
      }
      case 'projEnd': {
        // every shot ends in its element's impact at its last position
        const end = this.projs.info(m.proj as number);
        if (end) {
          const who = m.dst === this.w.id ? 'self' : (this.projWho.get(m.proj as number) ?? 'other');
          this.elem.impact(end.sk, end.pos, now, this.fxBudget.tier(who, end.pos[0], end.pos[2], 'impact'));
          const me = this.me.root.position;
          if (Math.hypot(end.pos[0] - me.x, end.pos[2] - me.z) <= FXT.audio.impact_near_m) this.sfxAt(impactSound(end.sk && SKILL_FX[end.sk.id]?.element), end.pos, 0.75);
        }
        if (Array.isArray(m.pos)) this.projEnds.add(m.dst as number, m.pos as V3, now);
        this.projs.remove(m.proj as number);
        this.projWho.delete(m.proj as number);
        break;
      }
      case 'channel': {
        const id = m.id as number, sk = anySkill(m.skill as string, this.mode);
        if (m.on && sk) this.channels.set(id, { skill: sk, next: now + (sk.channel_tick_ms || 3000) });
        else this.channels.delete(id);
        if (id === this.w.id) this.hud.toast(m.on ? `${sk?.name ?? m.skill}: 発動中（もう一度押すと止めます）` : `${sk?.name ?? m.skill}が止まりました`, now, 2200);
        break;
      }
      case 'radar':
        this.radar.apply(m as unknown as RadarMsg, now, structureCircles(this.war.buildings, this.w.team, this.radarBase(), this.map.hf.size));
        break;
      default:
        this.onWarJSON(m, now);
    }
  }

  /** the rig of an actor (self or a remote); a building has none */
  private rigOf(id: number): ActorRig | null {
    return id === this.w.id ? this.me : (this.remotes.get(id)?.rig ?? null);
  }

  /**
   * The feedback of a landed hit (not blocked): my hit → marker (by power tier) and sound, and the target's
   * HP bar is focused; a hit on me → red edge, arc to the attacker, HP flash and sound; others' hits near me →
   * a quieter positional sound. DoT ticks (status) show no marker and no arc. `wall`: when the hit is shown.
   */
  private hitFeedback(src: number, dst: number, amount: number, tick: boolean, sk: SkillDef | undefined, p: V3, wall: number, now: number): void {
    const me = this.w.id, tier = powerTier(sk?.power ?? 0), delay = Math.max(0, wall - now) / 1000;
    // the music's combat meter: every landed hit by its distance from me; mine and those on me involve me
    const at0 = this.me.root.position;
    this.music.noteHit(Math.hypot(p[0] - at0.x, p[2] - at0.z), !tick && (src === me || dst === me));
    if (src === me && dst !== me) {
      this.focus.mark(dst, now);
      this.lastHitId = dst;
      if (tick) return;
      this.fb.hit(wall, markerKind(tier, false));
      this.sfx.play(`hit${tier}` as SfxName, 0.9, 0, delay);
    } else if (dst === me) {
      if (amount > 0) this.hurtFeedback(amount, tick, tick ? null : (this.posOf(src) ?? this.buildingPos(src)), wall, now);
    } else if (!tick) {
      const at = this.me.root.position;
      if (Math.hypot(p[0] - at.x, p[2] - at.z) <= FXT.audio.hit_other_max_m) this.sfxAt(`hit${tier}` as SfxName, p, 0.45, delay);
    }
  }

  /** I was hit for amount (from: the attacker's position for the arc, null for none) */
  private hurtFeedback(amount: number, tick: boolean, from: V3 | null, wall: number, now: number): void {
    this.fb.hurt(wall, amount, this.meView.maxHp, from);
    this.hud.hpFlash(now);
    this.sfx.play('hurt', tick ? 0.4 : 0.9, 0, Math.max(0, wall - now) / 1000);
  }

  /** this frame's own hits, waiting for flushNumbers */
  private readonly mineHits: MineHit[] = [];
  private readonly numbers = new DmgMerge<FloatHandle>();

  /** my hits of this frame as numbers: an area skill's total once over its targets, the rest merged per target */
  private flushNumbers(now: number): void {
    if (this.mineHits.length) {
      for (const o of groupMine(this.mineHits)) {
        const cls = `${floatClass('mine', o.tier)}${o.area ? ' area' : ''}`;
        this.showNumber(o.key, o.amount, o.n, [o.x, o.y, o.z], cls, o.wall, now);
      }
      this.mineHits.length = 0;
    }
    this.numbers.prune(now);
  }

  /** adds amount under key and shows (or grows) its number */
  private showNumber(key: string, amount: number, n: number, p: readonly number[], cls: string, wall: number, now: number): void {
    const r = this.numbers.add(key, amount, n, now);
    this.numbers.attach(key, this.hud.float(numberText(r.total, r.n), p[0], p[1], p[2], cls, wall, r.h));
  }

  /** a kill: the feed line (my kills and deaths stand out), my red marker and sounds */
  private killFeedback(src: number, dst: number, p: V3 | null, now: number): void {
    const me = this.w.id;
    const b = this.buildings.list.find((x) => x.id === src);
    const killer = b ? (building(b.type)?.name ?? b.type) : this.nameOf(src);
    const teamOf = (id: number) => (id === me ? this.w.team : (this.meta.get(id)?.team ?? b?.team ?? -1));
    const cell = p ? cellLabel(...cellOf8(p[0], p[2], this.map.hf.size)) : '';
    this.log.kill(now, killer, dst === me ? (this.meta.get(me)?.name ?? this.nameOf(dst)) : this.nameOf(dst), src === me ? 'kill' : dst === me ? 'death' : null, teamOf(src), teamOf(dst), cell);
    if (src === me) {
      this.fb.kill(now);
      this.shake.add(now, FXT.feel.kill_trauma);
      this.shake.fov(now, FXT.feel.kill_fov_deg);
      this.sfx.play('kill', 1);
    }
    if (dst === me) this.sfx.play('death', 1);
    else if (src !== me) this.sfxAt('death', p, 0.5);
  }

  /** a sound at a world point, panned and attenuated by where it is from me (the camera's view sets left/right) */
  private sfxAt(name: SfxName, p: readonly number[] | null, gain: number, delayS = 0): void {
    if (!p || !this.sfx.ready || !this.pose) return;
    const me = this.me.root.position, d = this.pose.dir;
    spatial(p[0] - me.x, p[2] - me.z, d[0], d[2], this.spat);
    this.sfx.play(name, gain * this.spat.gain, this.spat.pan, delayS);
  }

  /** a step sound each audio.step_m walked on the ground */
  private stepSound(self: V3, grounded: boolean): void {
    if (grounded && Number.isFinite(this.stepX)) {
      this.stepDist = Math.min(2 * FXT.audio.step_m, this.stepDist + Math.hypot(self[0] - this.stepX, self[2] - this.stepZ));
      if (this.stepDist >= FXT.audio.step_m) {
        this.stepDist -= FXT.audio.step_m;
        this.sfx.play('step', 0.3);
      }
    }
    this.stepX = self[0];
    this.stepZ = self[2];
  }

  /** projects a world point to screen pixels into out; false when behind the camera (no allocation) */
  private projectTo(x: number, y: number, z: number, out: [number, number]): boolean {
    const v = this.projV.set(x, y, z).project(this.camera3);
    if (v.z > 1 || v.z < -1) return false;
    const [w, h] = this.viewSize();
    out[0] = ((v.x + 1) / 2) * w;
    out[1] = ((1 - v.y) / 2) * h;
    return true;
  }

  /** the ground ring under the target (Task 40): its centre and radii from the feet and camera-flat axes */
  private targetRing(x: number, y: number, z: number, dir: V3, enemy: boolean, alpha: number): void {
    if (alpha <= 0) return this.fb.hideRing();
    const R = FXT.feedback.ring_r_m, l = Math.hypot(dir[0], dir[2]) || 1;
    const fx = dir[0] / l, fz = dir[2] / l;
    const a = this.scr, b = this.scr2;
    if (!this.projectTo(x - fz * R, y, z + fx * R, a) || !this.projectTo(x + fz * R, y, z - fx * R, b)) return this.fb.hideRing();
    const cx = (a[0] + b[0]) / 2, rx = Math.hypot(a[0] - b[0], a[1] - b[1]) / 2;
    if (!this.projectTo(x + fx * R, y, z + fz * R, a) || !this.projectTo(x - fx * R, y, z - fz * R, b)) return this.fb.hideRing();
    const cy = (a[1] + b[1]) / 2, ry = Math.max(3, Math.abs(a[1] - b[1]) / 2);
    this.fb.ring(cx, cy, rx, ry, enemy, alpha);
  }

  /** a hit that lands (not blocked, not a DoT tick): the target leans away from where the blow came from */
  private hitReaction(dst: number, src: number, skillId: string | undefined, now: number, dash: { wall: number; held: boolean } | null = null): void {
    const rig = this.rigOf(dst);
    if (!rig) return;
    const at = this.posOf(dst);
    const end = at ? this.projEnds.near(dst, at, now) : null;
    const from = hitSourcePos(skillId ? anySkill(skillId, this.mode) : undefined, this.posOf(src), end);
    if (!from) return;
    const self = dst === this.w.id, cue = hitCueFor(self, now, this.clock.now(now), from, 1);
    if (dash) {
      cue.due = rigClockOf(self, dash.wall, this.hitWorld(now));
      cue.hold = dash.held;
    }
    rig.queueHit(cue);
  }

  /** the hit world at `now` (performance.now): the clocks and the camera; the closures are made once */
  private hitWorld(now: number): HitWorld {
    const w = this.hw, c = this.camera3.position;
    w.now = now;
    w.serverNow = this.clock.now(now);
    w.drawT = w.serverNow - TUNING.interp_delay_ms;
    w.camPos[0] = c.x; w.camPos[1] = c.y; w.camPos[2] = c.z;
    w.meId = this.w.id;
    return w;
  }

  /** an actor as the hit feel sees it: its rig, kind, team, drawn feet and action */
  private hitBody(id: number): HitBody | null {
    const rig = this.rigOf(id);
    if (!rig) return null;
    const self = id === this.w.id;
    const r = self ? null : this.remotes.get(id)!;
    if (r && !r.last) return null;
    const p = rig.root.position;
    const kind = rig.summon ? 'summon' : this.meta.get(id)?.kind === Kind.Dummy || rig.dummy ? 'dummy' : 'player';
    return { rig, kind, self, team: rig.team, pos: [p.x, p.y, p.z], action: self ? this.meAction : r!.action };
  }

  private buildingPos(id: number): V3 | null {
    const b = this.buildings.list.find((x) => x.id === id);
    // a cage pillar is hit at its middle (it is only 3 m tall)
    return b ? [b.x, b.y + (b.type === CAGE.pillar_type ? CAGE.pillar_height_m / 2 : 3), b.z] : null;
  }

  private nameOf(id: number): string {
    return this.meta.get(id)?.name ?? `#${id}`;
  }

  /** the war layer's messages (Task 12 list, sim/protocol.go) */
  private onWarJSON(m: { t: string; [k: string]: unknown }, now: number): void {
    const toast = (t: string) => this.hud.toast(t, now, 2600);
    if (this.war.apply(m, this.api)) {
      switch (m.t) {
        case 'war':
          this.onWar(m as unknown as WarMsg, now);
          break;
        case 'territory':
          this.minimap.setTerritory(this.war.territory!, this.war.terrVersion);
          break;
        case 'boxes':
          this.buildings.setBoxes(this.war.boxes);
          // the ground under the telegraphs changed (a pillar came or went): drape them again
          this.telegraphs.redrape();
          break;
        case 'buildings':
          this.buildings.setBuildings(this.war.buildings);
          this.builtSounds();
          break;
        case 'nodes':
          this.crystals.setLeft(this.war.nodeLeft);
          break;
        case 'econ':
          this.econ.set(this.war.econ!);
          this.econ.refreshWarehouse();
          break;
        case 'tradeOffer':
          toast(`${this.nameOf(m.from as number)} から結晶 ${m.n} 個の申し出があります（Y 受け取る／N 断る）`);
          break;
      }
      return;
    }
    switch (m.t) {
      case 'range': // the practice range's state (server/practicerange.go)
        this.rangeHud.set(m as unknown as RangeMsg);
        break;
      case 'tut': // the tutorial director's step (server/tutorial.go)
        this.music.setContext('tutorial'); // calm music (the final fight may use the combat track)
        this.tutHud.set(m as unknown as TutMsg, now);
        break;
      case 'reqResult': {
        const code = (m.code as string) || '';
        if (m.op === 'summon') {
          if (!m.ok) toast(`召喚できません: ${SUMMON_ERROR_TEXT[code] ?? code}`);
        } else if (m.op === 'unsummon') {
          toast(m.ok ? '召喚を解いています…' : `解除できません: ${code === 'busy' ? '解除の動作中か、技の動作中です' : SUMMON_ERROR_TEXT[code] ?? code}`);
        } else if (code === 'summoned') {
          toast(SUMMON_ERROR_TEXT.summoned);
        } else if (m.op === 'build') {
          toast(m.ok ? '建築を始めました' : `建てられません: ${buildErrorText(code)}`);
        } else if (m.op === 'trade') {
          toast(m.ok ? '申し出を送りました。相手の承認を待っています' : `渡せません: ${ECON_ERROR_TEXT[code] ?? code}`);
        } else if (m.op === 'tradeAccept') {
          toast(m.ok ? '結晶を受け取りました' : `受け取れません: ${ECON_ERROR_TEXT[code] ?? code}`);
        } else if (m.op === 'warehouse') {
          const dep = this.whReqs.get(m.req as string);
          this.whReqs.delete(m.req as string);
          toast(m.ok ? (dep ? '倉庫に預けました' : '倉庫から引き出しました') : `倉庫: ${ECON_ERROR_TEXT[code] ?? code}`);
        } else if (!m.ok) toast(ECON_ERROR_TEXT[code] ?? code);
        break;
      }
      case 'tradeAnswer':
        toast(m.ok ? `${this.nameOf(m.to as number)} が結晶を受け取りました` : `${this.nameOf(m.to as number)}: ${ECON_ERROR_TEXT[(m.code as string) || 'declined'] ?? m.code}`);
        break;
      case 'itemResult': {
        const it = item(m.id as string);
        if (m.ok) {
          const lock = (m.lockUntilMs as number) || 0;
          this.itemLock = lock ? now + Math.max(0, lock - this.serverNow(now)) : now + MASTER.config.item_use_recovery_ms;
          if (it && it.tick_interval_ms > 0) this.regenUntil[it.resource] = now + regenMs(it.id);
          toast(`${it?.name ?? m.id} を使いました`);
        } else toast(`${it?.name ?? '回復品'}: ${ITEM_ERROR_TEXT[m.code as string] ?? m.code}`);
        break;
      }
      case 'towerShot': {
        const p = this.posOf(m.dst as number);
        if (p && m.hit) this.hud.float(String(m.amount), p[0], p[1], p[2], m.dst === this.w.id ? 'dmg-me' : 'dmg-out', now);
        if (m.hit) {
          const q = this.posOf(m.dst as number);
          this.hitFx.towerShot(m.id as number, m.dst as number, this.hitWorld(now), q ? this.fxBudget.tier(this.hitWho(m.id as number, m.dst as number), q[0], q[2], 'hit') : 'full');
        }
        if (m.hit && m.dst === this.w.id) this.hurtFeedback((m.amount as number) || 0, false, this.buildingPos(m.id as number), now, now);
        break;
      }
      case 'loadout': {
        // the server accepted a loadout change
        this.setLoadout(m.style as string, m.skills as string[]);
        // in a war before the start the screen stays open, decided (✓ 決定済み, the countdown); practice closes it
        const ph = this.phase();
        if (!this.prep.accepted(m.style as string, m.skills as string[], this.hadWar && (ph === 'queue' || ph === 'preparation'))) {
          this.prep.toggle(false);
          // a war's change is a restyle at the home base (server restyle.go): the next one waits for the cooldown
          if (this.hadWar && ph === 'active') {
            this.restyleReadyAt = now + TUNING.restyle_cooldown_ms;
            toast(`職業を「${styleLabel(m.style as string)}」に変えました`);
          } else toast('編成を更新しました');
        }
        break;
      }
      case 'error': {
        // after the welcome every error is a toast; the session stays open
        const code = m.code as string;
        toast(`${SERVER_ERROR_TEXT[code] ?? 'サーバーが要求を断りました'}${m.msg && code !== 'phase' ? `（${String(m.msg).slice(0, 80)}）` : ''}`);
        if (code === 'loadout' || code === 'phase' || code === 'restyle') this.prep.refused();
        break;
      }
    }
  }

  private onWar(w: WarMsg, now: number): void {
    if (!this.hadWar) {
      this.hadWar = true;
      // joined during a war: summons may show up at once, so build their models now, while still loading
      if (w.phase === 'active') {
        this.summonPrewarm.finishNow();
        this.skinPrewarm.finishNow();
      }
      if (!this.range) this.warHud.root.style.display = '';
    }
    this.warHud.set(w, now);
    const phase = w.phase;
    if (phase !== this.prevPhase) {
      if (phase === 'preparation') {
        this.prep.toggle(true);
        this.hud.toast('開戦準備に入りました。編成を確かめてください', now, 3000);
      }
      if (phase !== 'queue' && phase !== 'preparation') this.prep.release(); // the decided state is this war's
      if (phase !== 'active') this.prep.setRestyle(false);
      if (phase === 'active') {
        this.prep.toggle(false);
        // base-camp: the first war of the session points at the warehouse once (after 開戦！)
        if (!this.range && warehouseOf(this.w.mapInfo, this.w.team) && takeCampHint()) this.campHintAt = now + 2800;
        this.regenUntil = { HP: 0, PW: 0 };
        if (!this.range) this.hud.toast('開戦！', now, 2500);
      }
      if (phase !== 'resolution') this.result.reset(); // a new war: the last one's result and rewards go
      if (phase === 'queue' && w.notice === 'cancelled_short') this.hud.toast('人数がそろわなかったため、開戦を取りやめました', now, 4000);
      this.prevPhase = phase;
    }
    if (phase === 'resolution' && w.result && !this.range) { // leaving the range shows no result: the lobby is back at once
      const winner = (w.result as WarResult).winner;
      this.musicWon = winner === this.w.team ? true : winner === 0 || winner === 1 ? false : null;
      this.build.toggle(false);
      if (this.result.show(w.result as WarResult, this.w.team, this.w.id)) this.log.add(now, 'system', resultLogLine(w.result as WarResult, this.w.team));
    }
  }

  /** a new style/skills (server's loadout answer, or a rejoin) */
  private setLoadout(style: string, skills: string[]): void {
    const restyle = style !== this.w.style;
    this.w.style = style;
    this.w.loadout = [...skills];
    this.showSlots();
    if (restyle) this.rebuildSelf();
  }

  /** our rig for what we are now: the summon's while summoned, else the style's */
  private rebuildSelf(): void {
    this.footHeight = charModel(this.w.style, this.w.team, false, false).height;
    this.me = refreshRig(this.scene, this.me, { team: this.w.team, kind: this.mySummon ? Kind.Summon : Kind.Infantry, style: this.mySummon ? undefined : this.w.style, summon: this.mySummon }, Kind.Dummy);
  }

  /** the skills in the 8 slots now: the summon's while summoned, else our loadout */
  private activeLoadout(): string[] {
    return this.mySummon ? summonLoadout(this.mySummon) : this.w.loadout;
  }

  private showSlots(): void {
    const who: SlotOwner = this.mySummon
      ? { family: 'summons', id: this.mySummon, label: MASTER.summons.find((x) => x.id === this.mySummon)?.name ?? this.mySummon }
      : { family: 'styles', id: this.w.style, label: styleLabel(this.w.style) };
    const loadout = this.activeLoadout();
    this.hud.setLoadout(loadout, MASTER.config.skill_slots, who, !!this.mySummon);
    void preloadIcons(screenIcons('match', { style: this.w.style, loadout }));
  }

  /** our own player message: a summon or its end rebuilds our rig and swaps the skill slots */
  private onSelfMeta(meta: PlayerMeta, now: number): void {
    if (meta.summon === this.mySummon) return;
    const was = this.mySummon;
    this.mySummon = meta.summon;
    this.rebuildSelf();
    this.showSlots();
    this.hud.clearToast(); // 「召喚を解いています…」 must not sit over the banner
    this.channels.delete(this.w.id);
    this.input.slot = 0;
    this.meAction = null;
    this.lockUntil = 0;
    this.telegraphs.remove('self-local');
    this.summonMenu.hide();
    const fc = formChange(meta.summon, this.isDead(this.w.id));
    if (fc.clearRegens) this.regenUntil = { HP: 0, PW: 0 }; // the server ended them (StopRegens)
    if (fc.flash) this.flashAt(this.w.id, this.w.team, fc.flash, now);
    const name = (id: string | undefined) => MASTER.summons.find((x) => x.id === id)?.name ?? id ?? '';
    if (meta.summon) this.banner(name(meta.summon), '召喚しました ─ 技が変わりました（T で解除）', now);
    else if (fc.banner) this.banner('歩兵に戻りました', `${name(was)}の召喚を解きました`, now);
  }

  /** whether actor id is dead now (its respawn message came, or its last state says so) */
  private isDead(id: number): boolean {
    if (this.downed.has(id)) return true;
    if (id === this.w.id) return this.meView.state === St.Dead;
    return this.remotes.get(id)?.last?.state === St.Dead;
  }

  /** the column of light on actor id where it summons, starts its unsummon wind-up or comes back on foot */
  private flashAt(id: number, team: number, moment: 'summon' | 'unsummon' | 'back', now: number): void {
    const p = this.posOf(id);
    if (!p) return;
    for (const s of summonFlash(p[0], p[1], p[2], team, moment, now, () => this.posOf(id))) this.fx.add(s);
  }

  private banner(title: string, sub: string, now: number): void {
    this.bannerEl.replaceChildren(document.createTextNode(title));
    const sm = document.createElement('small');
    sm.textContent = sub;
    this.bannerEl.appendChild(sm);
    this.bannerEl.classList.add('on');
    this.bannerUntil = now + 2600;
  }

  // ------------------------------------------------------------ summons

  /** what the summon menu needs (public for the screen mock and tests) */
  summonView(now: number): SummonView {
    const teamSummons: string[] = [];
    for (const m of this.meta.values()) if (m.team === this.w.team && m.summon && !m.offline) teamSummons.push(m.summon);
    const st = this.meView.state;
    return {
      phase: this.hadWar ? this.phase() : 'practice',
      alive: st !== St.Dead,
      summoned: !!this.mySummon,
      stealth: this.meView.statuses.has('stealth'),
      busy: (st !== St.Idle && st !== St.Jump) || now < this.itemLock,
      team: this.w.team,
      mode: this.mode,
      held: this.econ.held,
      feet: this.curPos,
      base: this.w.mapInfo.bases[this.w.team] ?? [0, 0],
      buildings: this.war.buildings,
      teamSummons,
    };
  }

  private refreshSummonMenu(now: number): void {
    const v = this.summonView(now);
    this.summonMenu.show(summonOptions(v), v.teamSummons.length, modeDef(this.mode)?.summon_total_cap ?? 0, v.held);
  }

  /** menu row i (key 1..3): asks the server, or says why not */
  private pickSummon(i: number): void {
    const now = performance.now();
    const o = summonOptions(this.summonView(now))[i];
    if (!o) return;
    if (o.why) {
      this.hud.toast(`${o.name}: ${SUMMON_ERROR_TEXT[o.why] ?? o.why}`, now);
      return;
    }
    this.sendSummon(o.id);
    this.summonMenu.hide();
  }

  // ------------------------------------------------------------ war keys

  private phase(): string {
    return this.war.war?.phase ?? '';
  }

  /** a dialog (the economy's, the style screen, the settings) is open: the input waits (hud: suspend) */
  private syncModal(): void {
    this.input.suspend(!!this.econ?.modalOpen || !!this.prep?.open || this.hud.settings.open || openDialogs() > 0);
  }

  private onKey(code: string, e: KeyboardEvent): boolean {
    const now = performance.now();
    if (code === 'Escape' && this.radio.open) {
      this.radio.close();
      return true;
    }
    if (code === 'Escape') {
      if (this.summonMenu.open) this.summonMenu.hide();
      else if (this.econ.modalOpen) this.econ.closeModal();
      else if (this.prep.open) this.prep.toggle(false);
      else if (this.build.active) this.build.toggle(false);
      else if (this.result.open) this.result.hide();
      else this.hud.settings.toggle(); // nothing else to close: the settings screen opens (or closes)
      return true;
    }
    if (this.hud.settings.open) {
      // the settings screen takes the keys: H closes it, nothing else reaches the game
      if (code === 'KeyH') this.hud.settings.toggle(false);
      return code === 'KeyH';
    }
    // the team radio over the 出撃準備 screen too: Tab held opens the wheel (and never moves the screen's focus)
    if (code === RADIO_KEY.code && this.prep.open && !this.econ.modalOpen) {
      if (!this.radio.open) this.radio.show(false);
      return true;
    }
    if (this.econ.modalOpen || this.prep.open) {
      if (code === 'KeyP' && this.prep.open) {
        this.prep.toggle(false);
        return true;
      }
      return false;
    }
    // the practice range: no economy, so mine, build, summon, warehouse and trade do nothing but say so
    if (this.range && RANGE_BLOCKED_KEYS.includes(code)) {
      this.hud.toast('練習場では使えません', now);
      return true;
    }
    // the summon menu and build mode never share the number keys: each closes the other on opening
    if (this.summonMenu.open && !this.build.active) {
      const d = /^Digit([1-9])$/.exec(code);
      if (d) {
        this.pickSummon(Number(d[1]) - 1);
        return true;
      }
    }
    if (this.build.active) {
      const d = /^Digit([1-9])$/.exec(code);
      if (d && Number(d[1]) <= BUILD_TYPES.length) {
        this.build.select(Number(d[1]) - 1);
        return true;
      }
      if (code === 'KeyR') {
        this.build.rotate();
        return true;
      }
    }
    switch (code) {
      case 'KeyR':
        this.callHorse(now);
        return true;
      case 'KeyT':
        this.toggleSummon(now);
        return true;
      case 'KeyB':
        this.toggleBuild(now);
        return true;
      case 'KeyP': {
        const ph = this.phase();
        if (this.range) {
          this.prep.toggle();
          return true;
        }
        if (this.hadWar && ph === 'active' && !mapDef(this.w.mapInfo.id)?.tutorial) {
          this.openRestyle(now);
          return true;
        }
        if (this.hadWar && ph !== 'queue' && ph !== 'preparation') {
          this.hud.toast('編成は開戦前（待機中・準備中）にだけ変えられます', now);
          return true;
        }
        this.prep.toggle();
        return true;
      }
      case 'KeyM':
        this.minimap.toggleBig();
        return true;
      case RADIO_KEY.code:
        if (!this.radio.open) this.radio.show(false);
        return true;
      case 'KeyH':
        this.hud.toggleHelp();
        return true;
      case 'KeyJ':
        if (!this.tutHud.on) return false;
        this.tutHud.skip();
        return true;
      case MINE_KEY.code:
        this.toggleMine(now);
        return true;
      case 'KeyK': {
        this.sfx.unlock();
        const muted = this.sfx.toggleMute(); // the app's mute: SFX, music and ambience (the sliders follow)
        this.hud.toast(muted ? '音: ミュート（K で戻す）' : '音: オン', now);
        return true;
      }
      case 'KeyZ':
        if (!summonAllows(this.mySummon, 'trade')) {
          this.hud.toast(`受け渡し: ${SUMMON_ERROR_TEXT.summoned}`, now);
          return true;
        }
        this.econ.openTrade(this.allies());
        return true;
      case 'KeyV':
        this.openWarehouse(now);
        return true;
      case 'KeyY':
      case 'KeyN': {
        const o = this.war.offers[this.war.offers.length - 1];
        if (!o) return false;
        this.answerOffer(o.req, o.from, code === 'KeyY');
        return true;
      }
    }
    void e;
    return false;
  }

  /**
   * M14, R: call the horse (the mount cast), cut a call off, or get off. The server decides (the mount button
   * of the next input tick); a refusal comes back as a horse fail message. No horses here: a toast.
   */
  private callHorse(now: number): void {
    if (!this.w.horse) {
      this.hud.toast('ここでは馬を使えません', now);
      return;
    }
    if (this.mySummon) {
      this.hud.toast(HORSE_FAIL_TEXT.summoned, now);
      return;
    }
    if (this.build.active && this.rec.pred.state[S.Mounted] === 0 && (this.meHorse.flags & HorseCasting) === 0) {
      // build mode keeps R for rotating; the 馬 button says so instead of calling
      this.hud.toast(HORSE_FAIL_TEXT.building, now);
      return;
    }
    this.mountPress = true;
  }

  /** T: the summon menu, or (summoned) the unsummon wind-up */
  private toggleSummon(now: number): void {
    if (this.mySummon) {
      // summoned: T starts the unsummon wind-up (no menu)
      this.summonMenu.hide();
      this.sendUnsummon();
    } else if (this.summonMenu.open) this.summonMenu.hide();
    else {
      this.build.toggle(false);
      this.refreshSummonMenu(now);
    }
  }

  /** B: build mode on/off (refused while summoned unless the summon may build) */
  private toggleBuild(now: number): void {
    // refused exactly when the build button is greyed, with its text (summoned, or a war outside its active phase)
    const refused = buildKeyRefusal({
      buildOpen: this.build.active,
      summoned: !!this.mySummon,
      buildWhileSummoned: summonAllows(this.mySummon, 'build'),
      hadWar: this.hadWar,
      warActive: this.phase() === 'active',
    });
    if (refused) {
      this.hud.toast(refused, now);
      return;
    }
    this.summonMenu.hide();
    this.build.toggle();
  }

  /** X: the mining toggle (only in a war) */
  private toggleMine(now: number): void {
    if (!this.hadWar) {
      this.hud.toast('採掘は戦争中だけです（練習場には鉱脈の結晶がありません）', now);
      return;
    }
    const r = this.mineToggle.press(this.mineCtx());
    if (r.refused) this.hud.toast(MINE_REFUSE_TEXT[r.refused], now);
  }

  /** an action button was clicked: the same code as its key (none while a dialog or the loadout screen is up, as for the keys) */
  pressAction(id: ActionId): void {
    if (this.econ.modalOpen || this.prep.open) return;
    const now = performance.now();
    if (id === 'horse') this.callHorse(now);
    else if (id === 'mine') this.toggleMine(now);
    else if (id === 'build') this.toggleBuild(now);
    else if (id === 'summon') this.toggleSummon(now);
    else this.useItem(id, false);
  }

  /** left click: places the building in build mode (consumed), else a cast */
  private onClick(): boolean {
    if (!this.build.active) return false;
    const now = performance.now();
    const l = this.build.last;
    if (!l) return true;
    if (l.code) {
      this.hud.toast(`置けません: ${buildErrorText(l.code)}`, now);
      return true;
    }
    this.io.sendJSON({ t: 'build', req: newReq('b'), ...l.req });
    return true;
  }

  private answerOffer(req: string, from: number, accept: boolean): void {
    this.war.takeOffer(req, from);
    this.io.sendJSON({ t: accept ? 'tradeAccept' : 'tradeDecline', req, from });
  }

  private useItem(k: 'F' | 'G', shift: boolean): void {
    const now = performance.now();
    if (shift) {
      this.econ.cycle(k);
      this.hud.toast(`${k}: ${item(this.econ.pick[k])?.name}`, now);
      return;
    }
    const id = this.econ.pick[k];
    const block = itemBlock(id, this.itemView(now));
    if (block) {
      this.hud.toast(`${item(id)?.name ?? id}: ${ITEM_ERROR_TEXT[block]}`, now);
      return;
    }
    this.io.sendJSON({ t: 'item', seq: ++this.itemSeq, id });
    // until the answer comes, a second press is refused locally (the server would answer stiff)
    this.itemLock = Math.max(this.itemLock, now + 250);
  }

  private itemView(now: number) {
    return { budget: this.econ.budget, lockUntil: this.itemLock, now, state: this.meView.state, regenUntil: this.regenUntil, summoned: !!this.mySummon };
  }

  /** asks the server to summon `id`; returns the new request id */
  sendSummon(id: string): string {
    const c = summonCmd(id);
    this.io.sendJSON(c);
    return c.req;
  }

  /** asks the server to end the summon; returns the new request id */
  sendUnsummon(): string {
    const c = unsummonCmd();
    this.io.sendJSON(c);
    return c.req;
  }

  private allies(): Ally[] {
    const me = this.curPos;
    const out: Ally[] = [];
    for (const r of this.remotes.values()) {
      const m = this.meta.get(r.id);
      if (!r.last || !m || m.team !== this.w.team || !isPlayerKind(m.kind) || m.offline) continue;
      const d = Math.hypot(r.last.x - me[0], r.last.y - me[1], r.last.z - me[2]);
      if (d <= 15) out.push({ id: r.id, name: m.name, dist: d });
    }
    return out.sort((a, b) => a.dist - b.dist);
  }

  /** my team's warehouse is in reach (econ.Ledger.AtWarehouse: near the base point or the warehouse building) */
  private nearBase(): boolean {
    const b = this.w.mapInfo.bases[this.w.team];
    const y = b ? this.map.hf.heightAt(b[0], b[1]) : 0;
    return inReach(this.curPos, b, y, warehouseOf(this.w.mapInfo, this.w.team), MASTER.config.warehouse_range_m);
  }

  /** V (or the camp menu): the warehouse screen, or why not */
  private openWarehouse(now: number): void {
    if (this.range) return;
    if (!summonAllows(this.mySummon, 'trade')) {
      this.hud.toast(`倉庫: ${SUMMON_ERROR_TEXT.summoned}`, now);
      return;
    }
    if (!this.nearBase()) {
      this.hud.toast(`倉庫は自軍の本拠地の倉庫から ${MASTER.config.warehouse_range_m} m 以内で使えます`, now);
      return;
    }
    this.econ.openWarehouse();
  }

  /** why a style change would be refused now (server restyle.go), or null */
  private restyleWhy(now: number): string | null {
    return restyleBlock({
      active: this.hadWar && this.phase() === 'active',
      dead: this.meView.state === St.Dead,
      summoned: !!this.mySummon,
      mounted: this.rec.pred.state[S.Mounted] !== 0,
      atCamp: this.nearBase(),
      combatAt: this.campCombatAt,
      readyAt: this.restyleReadyAt,
      now,
      peaceMs: TUNING.restyle_peace_ms,
    });
  }

  /** P during a war (or the camp menu): the style screen in its 職業を変える form at the home base, or why not */
  private openRestyle(now: number): void {
    const why = this.restyleWhy(now);
    if (why) {
      this.hud.toast(`職業を変える: ${why}`, now, 2200);
      return;
    }
    this.prep.setRestyle(true, Math.round(TUNING.restyle_cooldown_ms / 1000), Math.round(TUNING.restyle_peace_ms / 1000));
    this.prep.toggle(true);
  }

  /** the camp menu over my warehouse while it is in reach (a war under way, alive, no screen open); the hint once */
  private campFrame(now: number, ph: string): void {
    if (this.campHintAt && now >= this.campHintAt) {
      this.campHintAt = 0;
      this.hud.toast(CAMP_HINT_TEXT, now, 4500);
    }
    const wh = warehouseOf(this.w.mapInfo, this.w.team);
    const show = !!wh && this.hadWar && !this.range && ph === 'active' && this.meView.state !== St.Dead &&
      !this.prep.open && !this.econ.modalOpen && !this.hud.settings.open && !this.build.active && this.nearBase();
    const sp = show && wh ? this.project(wh.x, wh.y + CAMP_MENU_LIFT_M, wh.z) : null;
    this.campMenu.frame(sp, sp ? this.restyleWhy(now) : null, !!this.touchHud);
  }

  /** the node a miner here would use (the server's nearest in range) */
  private nodeHere(): ReturnType<typeof nodeHere> {
    return nodeHere(this.nodes, this.war.nodeLeft, this.curPos, MASTER.config.mining_range_m);
  }

  private mineCtx(): MineCtx {
    return { alive: this.meView.state !== St.Dead, summoned: !!this.mySummon, onGround: !!this.rec.pred.state[S.OnGround], node: this.nodeHere()?.state ?? null };
  }

  /**
   * The node a body mines (Task 39 addition), for its pickaxe and swing: only in a war (practice has no
   * mining), alive, crouched on the ground at a live node in range (minerNode, the server's rule).
   */
  private mineNodeOf(flags: number, pos: readonly number[], state: number): NodeProp | null {
    if (!this.hadWar || state === St.Dead) return null;
    return minerNode(flags, this.nodes, this.war.nodeLeft, pos, MASTER.config.mining_range_m);
  }

  /** a pick strike of `rig` since the last frame: chips and a spark at the point (near the camera only) */
  private pickStrike(rig: ActorRig, x: number, z: number): void {
    if (!rig.takeMineStrike?.(this.strikeP)) return;
    if (this.strikeP.distanceTo(this.camera3.position) > MINE_FX.maxM) return;
    mineStrike(this.pools, this.strikeP, [x, z], this.strikeSeed++, this.strikeArg);
  }

  /** a mining toggle stop: a toast for the ones the player did not ask for */
  private mineStopped(stop: ReturnType<MineToggle['hit']>, now: number): void {
    if (stop && MINE_STOP_TOAST.has(stop)) this.hud.toast(MINE_STOP_TEXT[stop], now);
  }

  /** server game time (ms): from snapshots, else from the last war message */
  serverNow(now: number): number {
    const t = this.clock.now(now);
    if (t) return t;
    const w = this.war.war;
    return w ? w.nowMs : 0;
  }

  /** what the build prediction knows now (public for the screen mock) */
  buildCtx(): BuildCtx {
    const hf = this.map.hf, g = this.map.grid;
    return {
      mode: this.mode,
      phase: this.hadWar ? this.phase() : 'practice',
      team: this.w.team,
      myId: this.w.id,
      alive: this.meView.state !== St.Dead,
      feet: this.curPos,
      held: this.econ.held,
      size: hf.size,
      cell: hf.size / g,
      grid: g,
      heightAt: (x, z) => hf.heightAt(x, z),
      buildable: (i, j) => i >= 0 && j >= 0 && i < g && j < g && this.map.buildable[j * g + i] === 1,
      owner: (x, z) => this.war.owner(x, z, hf.size),
      bases: this.w.mapInfo.bases,
      baseRadius: modeDef(this.mode)?.base_radius_m ?? 0,
      buildings: this.war.buildings,
      placedByMe: this.war.placedByMe,
      placedByTeam: this.war.placedByTeam,
    };
  }

  /** the own base for the base radar circle: only in a war (the server has no base radar in practice) and when the map names it */
  private radarBase(): [number, number] | null {
    if (!this.hadWar) return null;
    return this.w.mapInfo.bases[this.w.team] ?? null;
  }

  /** per-frame war layer: clocks, minimap, items, mining, hints, ghost, building plates */
  private warFrame(now: number, self: V3): void {
    let h = this.hudT0();
    this.warHud.frame(now);
    this.hudT1(h);
    const ph = this.phase();
    if (this.prep.open) {
      const w = this.war.war;
      const left = `開戦まで ${Math.max(0, Math.ceil(this.warHud.remainingMs(now) / 1000))} 秒`;
      const heads = w ? `A ${w.players[0]}/${w.need}・B ${w.players[1]}/${w.need}` : '';
      if (!w) this.prep.setClock('練習場（いつでも変更できます）');
      else if (ph === 'preparation') this.prep.setClock(left);
      else if (ph === 'queue') this.prep.setClock(`待機中 ${heads}`, `人数がそろうと開戦準備に入ります（${heads}）`);
      else this.prep.setClock('');
    }
    const ents: MiniEntity[] = [];
    // radar: our living, online players (self included) carry the infantry circle
    const allies: { x: number; z: number }[] = [];
    if (this.meView.state !== St.Dead) allies.push({ x: self[0], z: self[2] });
    // drawn remotes: id -> receipt time of their last snapshot
    const shown = new Map<number, number>();
    const marks: { id: number; e: MiniEntity }[] = [];
    for (const r of this.remotes.values()) {
      if (!r.last || !r.rig.root.visible) continue;
      shown.set(r.id, r.lastSeen);
      const meta = this.meta.get(r.id);
      const dead = r.last.state === St.Dead;
      marks.push({ id: r.id, e: { x: r.last.x, z: r.last.z, team: r.rig.team, dead, dummy: meta?.kind === Kind.Dummy, summon: !!r.rig.summon } });
      if (r.rig.team === this.w.team && !dead && meta && meta.kind !== Kind.Dummy && !meta.offline) allies.push({ x: r.last.x, z: r.last.z });
    }
    const hf = this.map.hf;
    const enemy = 1 - this.w.team;
    const dots = mergeRadar(this.radar.list(now), shown, now);
    // a remote that left the snapshot (frozen until it hides) gives way to its newer radar dot
    const dotIds = new Set(dots.map((d) => d.id));
    for (const m of marks) if (!dotIds.has(m.id)) ents.push(m.e);
    const mini = {
      self: { x: self[0], z: self[2], yaw: this.cam.yaw, summon: !!this.mySummon },
      entities: ents,
      buildings: this.war.buildings,
      radar: radarCircles(allies, this.war.buildings, this.w.team, this.radarBase(), hf.size),
      radarDots: dots.map((d) => ({ x: d.x, z: d.z, team: enemy, summon: d.summon, alpha: radarAlpha(d, now) })),
      serverNow: this.serverNow(now),
      pings: this.radio.pings(now),
    };
    this.sec?.lap('war.radar');
    h = this.hudT0();
    this.minimap.update(now, mini);
    this.hudT1(h);
    this.sec?.lap('minimap');
    if (this.summonMenu.open) this.refreshSummonMenu(now);
    if (this.bannerUntil && now > this.bannerUntil) {
      this.bannerEl.classList.remove('on');
      this.bannerUntil = 0;
    }
    for (const [id, c] of this.channels) {
      const r = id === this.w.id ? null : this.remotes.get(id);
      const caster = id === this.w.id ? { visible: true, dead: this.meView.state === St.Dead } : r?.last ? { visible: r.rig.root.visible, dead: r.last.state === St.Dead } : null;
      const due = channelPulseDue(c.next, now, caster);
      if (due === 'drop') this.channels.delete(id);
      if (due !== 'pulse') continue;
      c.next = Math.max(c.next + (c.skill.channel_tick_ms || 3000), now);
      const p = this.posOf(id);
      if (p) this.fx.add(channelPulse(c.skill, p, now, () => this.posOf(id)));
    }
    const items = this.itemView(now);
    h = this.hudT0();
    this.econ.items(items);
    this.hudT1(h);
    const st = this.rec.pred.state;
    const moving = Math.hypot(this.curPos[0] - this.prevPos[0], this.curPos[1] - this.prevPos[1], this.curPos[2] - this.prevPos[2]) > 1e-4 || !st[S.OnGround];
    const here = this.nodeHere();
    const near = here !== null;
    const acts = actionStates({
      mineOn: this.mineToggle.on,
      // practice: X has its own toast (no mining there), the button does not dim for it
      mineRefusal: this.hadWar ? MineToggle.refusal({ alive: this.meView.state !== St.Dead, summoned: !!this.mySummon, onGround: !!st[S.OnGround], node: here?.state ?? null }) : null,
      warActive: ph === 'active',
      hadWar: this.hadWar,
      buildOpen: this.build.active,
      summonOpen: this.summonMenu.open,
      summoned: !!this.mySummon,
      buildWhileSummoned: summonAllows(this.mySummon, 'build'),
    });
    h = this.hudT0();
    this.actionBar.set('mine', acts.mine);
    this.actionBar.set('build', acts.build);
    this.actionBar.set('summon', acts.summon);
    this.actionBar.set('horse', horseAction({ mounted: st[S.Mounted] !== 0, casting: (this.meHorse.flags & HorseCasting) !== 0,
      why: !this.w.horse ? 'ここでは使えません' : this.mySummon ? HORSE_FAIL_TEXT.summoned : this.build.active ? HORSE_FAIL_SHORT.building : this.meHorse.flags & HorseDown ? `${HORSE_FAIL_TEXT.down}（${Math.ceil(this.meHorse.wait)}秒）`
        : now - this.horseCombatAt < this.w.horse.combatLockMs ? HORSE_FAIL_TEXT.combat : null }));
    this.touchHud?.update({ placing: this.build.active });
    this.hudT1(h);
    const mine = this.hadWar ? this.mining.update(now, { crouch: !!st[S.Crouch] && !this.mySummon, moving, alive: this.meView.state !== St.Dead, nearNode: here?.state === 'live', held: this.econ.held }) : null;
    this.econ.mining(mine, { toggled: this.mineToggle.on, left: here ? nodeLeftOf(here.node, this.war.nodeLeft) : null });
    const hint = interactionHint({
      dead: this.meView.state === St.Dead,
      building: this.build.active,
      crouch: !!st[S.Crouch],
      nearNode: near && this.hadWar,
      nodeDry: here?.state === 'dry',
      warehouse: this.nearBase() && ph === 'active',
      trade: this.econ.held > 0 && this.allies().some((a) => a.dist <= MASTER.config.trade_range_m),
      summonCanTrade: this.mySummon ? !!MASTER.summons.find((x) => x.id === this.mySummon)?.can_trade : undefined,
    });
    this.econ.hint(hint);
    this.campFrame(now, ph);
    const o = this.war.offers[this.war.offers.length - 1];
    this.econ.offer(o ? { ...o, name: this.nameOf(o.from) } : null);
    if (this.build.active && this.territoryMask) this.build.update(this.aim.point, this.buildCtx(), this.war.territory, this.territoryMask);
    // buildings: construction progress and name plates (type, HP, team letter)
    const sn = this.serverNow(now);
    for (const a of this.buildings.frame(sn, (t) => buildingStats(t, this.mode)?.buildMs ?? 1)) {
      const b = a.b;
      // neutral cage pillars (team 2) carry no plate: eight short-lived plates on one ring only clutter the view
      if (!b || b.team === 2) continue;
      const hp = this.buildings.hp.get(a.id) ?? { hp: b.hp, maxHp: b.maxHp };
      const sp = this.project(a.x, a.y, a.z);
      const dist = Math.hypot(a.x - self[0], a.z - self[2]);
      const nm = `${b.team === 0 ? 'A' : 'B'} ${this.buildingName(b.type)}${b.done ? '' : ` 建築中 ${Math.max(0, Math.ceil((b.doneAtMs - sn) / 1000))}秒`}`;
      // kept below the war HUD strip at the top of the screen
      this.hud.plate(a.id, nm, b.team, hp.hp, hp.maxHp, sp?.[0] ?? 0, Math.max(100, sp?.[1] ?? 0), !!sp && dist < TUNING.nameplate_max_m, 'bplate');
    }
    for (const id of this.platedBuildings) if (!this.buildings.list.some((b) => b.id === id)) this.hud.removePlate(id);
    this.platedBuildings = this.buildings.list.map((b) => b.id);
  }

  private platedBuildings: number[] = [];
  private get territoryMask(): Uint8Array {
    return this.map.territory;
  }

  private buildingName(t: string): string {
    return MASTER.buildings.find((b) => b.id === t)?.name ?? t;
  }

  /**
   * After a reconnect (welcome on a new session): a rejoin keeps the
   * character (same id); prediction restarts from seq 1 and the server
   * re-sends roster, war, territory, boxes, buildings and econ. An ordinary
   * join (the reserve had expired) is a new character: everything is reset.
   */
  rebind(w: Welcome): void {
    const same = !!w.rejoin && w.id === this.w.id;
    this.rec = new Reconciler(this.api, TUNING.input_pending_max);
    this.ping.reset(); // seq restarts at 1: old acks would drop every new sample
    this.itemSeq = 0;
    this.meAction = null;
    this.lockUntil = 0;
    this.telegraphs.remove('self-local');
    if (!same) {
      for (const id of [...this.remotes.keys()]) this.dropRemote(id);
      this.forgetStatus(this.w.id);
      this.meta.clear();
      this.war.reset();
      this.crystals.setLeft(this.war.nodeLeft);
      this.mineToggle.on = false;
      this.radar.reset();
      this.hadWar = false;
      this.prevPhase = '';
      this.warHud.root.style.display = 'none';
      this.result.reset();
      this.buildings.setBuildings([]);
    }
    const teamChanged = w.team !== this.w.team;
    Object.assign(this.w, { id: w.id, team: w.team, token: w.token, rejoin: w.rejoin, horse: w.horse });
    if (!same) this.horses.clear();
    if (w.horse) this.horses.setLook(w.id, w.horse.set, w.team);
    this.war.setSelf(w.id, w.team);
    if (teamChanged) {
      this.warHud.setTeam(w.team);
      this.minimap.setTeam(w.team);
      this.econ.setTeam(w.team);
    }
    const restyle = teamChanged || w.style !== this.w.style;
    this.w.style = w.style;
    this.w.loadout = [...w.loadout];
    // a rejoin is always on foot (the server ends a summon on a disconnect or a session takeover)
    const wasSummoned = !!this.mySummon;
    this.mySummon = undefined;
    this.channels.clear();
    this.downed.clear(); // spawns may have been missed while away
    this.summonMenu.hide();
    this.showSlots();
    if (restyle || wasSummoned) this.rebuildSelf();
    this.prep.setOwned(w.weapons ?? []);
    this.prep.accepted(w.style, w.loadout);
    this.ready = false;
    this.paused = false;
  }

  /**
   * castCancel (S→C `{t:'castCancel', id, skill, atMs}`): the caster's cast is off. Its telegraphs and its cast
   * stance go. skill: only if the cast is still that skill.
   */
  private onCastCancel(id: number, skillId: string | undefined): void {
    const keys = id === this.w.id ? ['self-local', `cast-${id}`] : [`cast-${id}`];
    this.telegraphs.removeUnstarted(landKey(id), performance.now(), this.drawT);
    for (const key of keys) {
      this.telegraphs.removeCast(key);
    }
    if (id === this.w.id) {
      if (this.meAction && (!skillId || this.meAction.skill === skillId)) {
        this.meAction = null;
        this.lockUntil = 0;
      }
      return;
    }
    const r = this.remotes.get(id);
    if (!r) return;
    if (r.action && (!skillId || r.action.skill === skillId)) r.action = null;
  }

  private onCast(id: number, skillId: string, aim: { yaw: number; pitch: number; gx: number; gz: number }, atMs: number, now: number): void {
    const sk = anySkill(skillId, this.mode);
    if (!sk) return;
    if (id === this.w.id) {
      // our own cast: keep the predicted stance if it is this skill, else start one now
      const late = Math.min(sk.startup_ms, Math.max(0, this.clock.now(now) - atMs));
      if (!this.meAction || this.meAction.skill !== skillId || now - this.meAction.t0 > sk.startup_ms) {
        this.meAction = { skill: sk.id, geometry: sk.geometry, t0: now - late, startup: sk.startup_ms, active: sk.active_ms, recovery: sk.recovery_ms, yaw: aim.yaw };
        // a held button's repeat (server/holdcast.go) is not predicted: no step until it is over, as for a press
        this.lockUntil = Math.max(this.lockUntil, now - late + sk.startup_ms + sk.active_ms + sk.recovery_ms);
        this.showCastTelegraph('self-local', id, sk, aim, now - late, 'self');
        this.castSfx(sk.id, null);
      }
      this.meActionSeq = 0;
      this.spawnFx(id, sk, aim, this.meAction.t0, 'self');
      this.hitFx.cast(sk, id, this.meAction.t0, 'self', this.hitWorld(now));
      return;
    }
    const castTier = this.spawnFx(id, sk, aim, atMs, 'remote');
    this.castSfx(sk.id, this.posOf(id));
    const r = this.remotes.get(id);
    if (!r) return;
    // others are drawn interp_delay behind: their stance starts when the drawn time reaches atMs
    r.action = { skill: sk.id, geometry: sk.geometry, t0: atMs, startup: sk.startup_ms, active: sk.active_ms, recovery: sk.recovery_ms, yaw: aim.yaw };
    this.showCastTelegraph(`cast-${id}`, id, sk, aim, atMs, 'remote');
    this.hitFx.cast(sk, id, atMs, 'remote', this.hitWorld(now), castTier);
  }

  /** the cast-start sound of a skill's element: mine (at = null) at full pan centre, others' by position */
  private castSfx(skillId: string, at: V3 | null): void {
    const fx = SKILL_FX[skillId];
    if (!fx) return; // summon skills: no element sound
    if (at) this.sfxAt(castSound(fx.element), at, 0.6);
    else this.sfx.play(castSound(fx.element), 0.75);
  }

  /**
   * The cast and area effects of a cast (ElementFx, which also owns the legacy layer effects, ruling T30):
   * at the aimed point for ground/arc skills, else at the caster; scheduled from t0 on the caster's clock
   * (self: performance.now, remote: drawT), as HitFx.cast.
   */
  private spawnFx(id: number, sk: SkillDef, aim: { yaw: number; gx: number; gz: number }, t0: number, clock: 'self' | 'remote'): FxTier {
    const p = this.posOf(id);
    const atPoint = sk.geometry === 'ground' || sk.geometry === 'arc';
    if (!atPoint && !p) return 'none';
    const x = atPoint ? aim.gx : p![0], z = atPoint ? aim.gz : p![2];
    const y = visualSurfaceAt(this.map.hf, x, z, (p?.[1] ?? 0) + 0.5);
    // the fx budget: a barrage's landing keeps its mark farther (gameplay information)
    const kind: FxBudgetKind = (sk.land_ms ?? 0) > 0 ? 'barrage' : 'cast';
    const tier = this.fxBudget.tier(this.whoOf(id), x, z, kind);
    this.elem.cast(sk, { x, y, z, yaw: aim.yaw }, t0, clock, () => this.castPoint(id), tier);
    // a barrage lands land_ms after the cast: its element's landing sound then
    if ((sk.land_ms ?? 0) > 0 && tier !== 'none') this.landSounds.push({ at: this.localAt(t0 + sk.land_ms!, clock), p: [x, y, z], name: impactSound(SKILL_FX[sk.id]?.element) });
    return tier;
  }

  /** barrage landings waiting for their sound (local performance.now ms) */
  private landSounds: { at: number; p: V3; name: SfxName }[] = [];

  /** the landing sounds whose time came (late by more than a second: dropped) */
  private playLandSounds(now: number): void {
    if (!this.landSounds.length) return;
    this.landSounds = this.landSounds.filter((l) => {
      if (now < l.at) return true;
      if (now - l.at < 1000) this.sfxAt(l.name, l.p, 0.8);
      return false;
    });
  }

  /** the buildings' done state last seen: a site that completes plays the build sound (not the ones done at join) */
  private builtSeen = new Map<number, boolean>();
  private builtSounds(): void {
    const seen = new Map<number, boolean>();
    for (const b of this.war.buildings) {
      if (b.done && this.builtSeen.get(b.id) === false) this.sfxAt('build', [b.x, b.y, b.z], 0.9);
      seen.set(b.id, b.done);
    }
    this.builtSeen = seen;
  }

  /** the fx budget's who of an actor's effect: mine, my target's, an ally's, an enemy's  */
  private whoOf(id: number): FxWho {
    if (id === this.w.id) return 'self';
    if (id === this.targetId) return 'target';
    const team = this.meta.get(id)?.team;
    return team === this.w.team ? 'ally' : 'enemy';
  }

  /** the fx budget's who of a hit: mine or on me, on or by my target, else someone else's on someone else */
  private hitWho(src: number, dst: number): FxWho {
    if (src === this.w.id || dst === this.w.id) return 'self';
    if (src === this.targetId || dst === this.targetId) return 'target';
    return 'other';
  }

  private readonly castPts: THREE.Vector3[] = [];
  /** where a caster's cast glint shows: its bow hand, else its weapon's tip (staff glow, blade tip); null when not drawn */
  private castPoint(id: number): V3 | null {
    const rig = id === this.w.id ? this.me : this.remotes.get(id)?.rig;
    if (!rig || !rig.root.visible) return null;
    const n = rig.weaponPoints(this.castPts);
    if (n < 2) return null;
    const q = this.castPts[gripOf(rig.style) === 'bow' ? 0 : 1];
    return [q.x, q.y, q.z];
  }

  /** a time on a telegraph clock (self: performance.now, remote: drawT) as local performance.now ms */
  private localAt(t: number, clock: 'self' | 'remote'): number {
    return clock === 'self' ? t : performance.now() + (t - this.drawT);
  }




  private showCastTelegraph(key: string, id: number, sk: SkillDef, aim: { yaw: number; pitch: number; gx: number; gz: number }, t0: number, clock: 'self' | 'remote'): void {
    const p = this.posOf(id) ?? [aim.gx, 0, aim.gz];
    const shapes = shapeForCast(sk, { x: p[0], z: p[2], yaw: aim.yaw }, aim);
    const follows = sk.geometry !== 'ground' && sk.geometry !== 'arc';
    const follow = follows
      ? () => {
          const q = this.posOf(id);
          return q ? { x: q[0], z: q[2] } : null;
        }
      : undefined;
    // a crowd: whose and how far decide whether it is drawn and how strongly
    const who = id === this.w.id ? 'self' : this.meta.get(id)?.team === this.w.team ? 'ally' : 'enemy';
    // the healer's ally skills hurt nobody: an enemy's is no warning, a teammate's no mark (its spring shows itself)
    if (sk.ally && who !== 'self') return;
    const at = sk.geometry === 'ground' || sk.geometry === 'arc' ? [aim.gx, aim.gz] : [p[0], p[2]];
    const me = this.me.root.position;
    const style = castTgStyle(who, sk.geometry, Math.hypot(at[0] - me.x, at[1] - me.z));
    if (!style) return;
    const fire = t0 + sk.startup_ms;
    this.telegraphs.add(key, shapes, this.colourFor(id), t0, fire, clock, follow, style);
    // a barrage: its mark stays from the moment it fires until the last landing, under its own key, so the
    // caster's next cast neither replaces nor cancels it (a cast cut off before it fires drops it: landKey)
    if ((sk.land_ms ?? 0) > 0) this.telegraphs.add(`${landKey(id)}${Math.round(fire)}`, shapes, this.colourFor(id), fire, t0 + tgEndMs(sk), clock, undefined, style);
  }






  // ------------------------------------------------------------ input tick

  private tick(now: number): void {
    const inp = this.input;
    // camera from the mouse
    this.cam.rotate(-inp.dx * 0.0025, inp.dy * 0.0025);
    inp.dx = inp.dy = 0;
    if (inp.wheel) {
      this.cam.zoom(inp.wheel * 1.0);
      inp.wheel = 0;
    }
    let buttons = inp.buttons();
    const slot = inp.slot;
    const sk = anySkill(this.activeLoadout()[slot] ?? '', this.mode);
    const cast = (buttons & Btn.Cast) !== 0;
    const rising = cast && !this.prevCast;
    this.prevCast = cast;
    // the aim of this tick: yaw toward the aimed point when casting (cursor aim may differ from the camera)
    let yaw = this.cam.yaw;
    if (rising && Math.hypot(this.aim.point[0] - this.curPos[0], this.aim.point[2] - this.curPos[2]) > 0.5) yaw = this.aim.yaw;
    const pitch = this.aim.pitch;
    const [gx, gz] = [this.aim.point[0], this.aim.point[2]];

    if (!cast) this.castSuppressed = false;
    // an empty slot (a summon's 4th..8th): nothing to send; the slot is already dark
    if (rising && !sk) this.castSuppressed = true;
    const mounted = this.rec.pred.state[S.Mounted] !== 0;
    if (rising && sk) this.horseCombatAt = now;
    // riding: the press gets off (the sim); the server refuses the cast (castFail mounted), so nothing is predicted
    if (rising && sk && this.rec.ready && this.meView.state !== St.Dead && !mounted) {
      const ground = sk.geometry === 'ground' || sk.geometry === 'arc';
      if (ground && !groundInRange(sk, this.curPos[0], this.curPos[2], gx, gz)) {
        // the server would refuse it (no clamping): do not send this press at all
        this.hud.toast(`${sk.name}: ${CAST_FAIL_TEXT.range}`, now);
        this.castSuppressed = true;
      } else {
        // predict the stance only when the server should start a cast (re-pressing the channel stops it)
        const starts = predictsCast(sk, this.meView, this.channels.get(this.w.id)?.skill.id);
        const idle = this.meView.state === St.Idle || this.meView.state === St.Jump;
        if (starts && idle && !(this.meAction && now - this.meAction.t0 < this.meAction.startup + this.meAction.active + this.meAction.recovery)) {
          this.meAction = { skill: sk.id, geometry: sk.geometry, t0: now, startup: sk.startup_ms, active: sk.active_ms, recovery: sk.recovery_ms, yaw };
          this.meActionSeq = this.rec.nextSeq;
          this.lockUntil = now + sk.startup_ms + sk.active_ms + sk.recovery_ms;
          this.showCastTelegraph('self-local', this.w.id, sk, { yaw, pitch, gx, gz }, now, 'self');
          this.castSfx(sk.id, null);
        }
      }
    }
    // a suppressed press stays unsent while the button is held, so no later tick makes a rising edge
    if (this.castSuppressed) buttons &= ~Btn.Cast;
    // 押しっぱなしで連続攻撃 off (rw.holdRepeat): the server sees one tick of a held button
    buttons = castButtons(buttons, Btn.Cast, rising, holdRepeat());
    // the X toggle: stops on the player's own move/jump/step/cast or when the node is gone, else holds crouch
    if (this.mineToggle.on) this.mineStopped(this.mineToggle.tick(buttons, rising, this.mineCtx()), now);
    buttons = this.mineToggle.buttons(buttons);
    if (this.mountPress) {
      buttons |= Btn.Mount; // one tick down: the press edge
      this.mountPress = false;
    }
    if (this.meView.state === St.Dead) buttons = 0;
    this.prevPos = this.curPos.slice() as V3;
    this.rec.push(buttons, yaw, pitch, slot, gx, gz, now < this.lockUntil);
    const st = this.rec.pred.state;
    this.curPos = [st[S.X], st[S.Y], st[S.Z]];
    if (this.rec.ready) {
      this.io.sendInput(encodeInputs(this.rec.latest(4)));
      this.ping.sent(this.rec.nextSeq - 1, now);
    }
  }

  // ------------------------------------------------------------ frame

  /**
   * My own melee contacts this frame (spec 6.11 先出し): each contact crossed since the last frame stops my
   * body and the drawn enemies inside the skill's shape. Reads meAction only (it never writes it).
   */
  private selfContacts(now: number): void {
    const act = this.meAction;
    if (!act) return;
    if (act.t0 !== this.mePrevT0) {
      this.mePrevT0 = act.t0;
      this.mePrevE = -1;
    }
    const e = now - act.t0, prevE = this.mePrevE;
    this.mePrevE = e;
    const sk = anySkill(act.skill, this.mode);
    if (!sk || !isMelee(sk.geometry)) return;
    const crossed = contactsCrossed(prevE, e, sk);
    if (crossed.length === 0) return;
    const w = this.hitWorld(now);
    const me = this.hitBody(this.w.id);
    if (!me) return;
    const targets: { id: number; x: number; z: number }[] = [];
    const c = w.camPos;
    for (const r of this.remotes.values()) {
      const s = r.last, kind = this.meta.get(r.id)?.kind;
      if (!s || !r.rig.root.visible || s.state === St.Dead || r.rig.team === this.w.team) continue;
      if (r.rig.summon || (kind !== undefined && kind !== Kind.Infantry && kind !== Kind.Dummy)) continue;
      if (Math.hypot(s.x - c[0], s.y - c[1], s.z - c[2]) > FXT.hitstop_max_m) continue;
      targets.push({ id: r.id, x: s.x, z: s.z });
    }
    for (const i of crossed) this.hitFx.selfContact(me, sk, i, targets, w);
  }

  private frame(t: number): void {
    const perf = this.perf;
    if (!perf) {
      this.frameBody(t);
    } else {
      const start = performance.now();
      this.frameBody(t);
      perf.frame(start, performance.now(), this.renderer.info.render);
      this.gpuTimer?.poll((ms) => perf.gpuSample(ms));
    }
    if (this.hudPerf) {
      this.hudPerf.add(this.hudMs);
      this.hudMs = 0;
    }
  }

  private perf: FramePerf | null = null;
  /** ?perf: per-section frame time (enableSections) */
  private sec: SectionPerf | null = null;
  /** ?perf: per-section CPU time of each frame from now on (perfhook.ts SectionPerf) */
  enableSections(): SectionPerf {
    return (this.sec ??= new SectionPerf());
  }
  private gpuTimer: GlFrameTimer | null = null;
  private hudPerf: HudPerf | null = null;
  /** ?perf: this frame's HUD time so far (ms), summed over the timed blocks */
  private hudMs = 0;
  /** ?perf: the start of a timed HUD block (0 when HUD timing is off) */
  private hudT0(): number {
    return this.hudPerf ? performance.now() : 0;
  }
  /** ?perf: ends the HUD block started at t0 */
  private hudT1(t0: number): void {
    if (this.hudPerf) this.hudMs += performance.now() - t0;
  }

  /**
   * ?perf: from now on, sum each frame's HUD cost (hud.update + hud.frame, fb.frame, warHud.frame, the minimap
   * draw, logView.frame, the action bar sets, econ.items: one performance.now() pair around each block)
   */
  enableHudPerf(): HudPerf {
    return (this.hudPerf ??= new HudPerf());
  }

  /**
   * ?perf: from now on, record each frame's CPU cost (performance.now around the frame body), draw calls and
   * triangles, and on the WebGL2 backend its GPU time (EXT_disjoint_timer_query_webgl2 when present).
   */
  enablePerf(): FramePerf {
    if (!this.perf) {
      this.perf = new FramePerf();
      if (!this.usingWebGPU) this.gpuTimer = GlFrameTimer.create((this.renderer.backend as unknown as { gl?: WebGL2RenderingContext }).gl);
      this.perf.timerAvailable = !!this.gpuTimer;
    }
    return this.perf;
  }

  private frameBody(t: number): void {
    const sec = this.sec;
    sec?.begin();
    this.frameMain(t);
    sec?.end();
  }

  private frameMain(t: number): void {
    const sec = this.sec;
    this.view = null; // the canvas size is read again on first use this frame
    const now = performance.now();
    const frameMs = this.lastFrame ? now - this.lastFrame : 0;
    const dt = Math.min(0.1, frameMs / 1000); // animation step only
    this.lastFrame = now;
    this.frameNo++;
    if (this.governor && !this.paused && now - this.bornAt > 10000 && this.governor.frame(frameMs)) this.applyGovernor();
    this.perfOverlay.frame(now);
    {
      const me = this.me.root.position;
      this.fxBudget.frame(now, me.x, me.z);
    }
    if (this.rec.ready && !this.paused) {
      const r = advanceTicks(this.acc, frameMs, this.tickMs, TUNING.input_catchup_max);
      this.acc = r.acc;
      for (let i = 0; i < r.ticks; i++) this.tick(now);
    }
    sec?.lap('tick');
    void t;
    const a = Math.min(1, this.acc / this.tickMs);
    // smooth reconciliation errors and dashes away (~60 ms time constant)
    const fade = Math.exp(-dt / 0.06);
    for (let k = 0; k < 3; k++) this.visOff[k] *= fade;
    const self: V3 = [0, 1, 2].map((k) => this.prevPos[k] + (this.curPos[k] - this.prevPos[k]) * a + this.visOff[k]) as V3;

    const hf = this.map.hf;
    const st = this.rec.pred.state;
    const moveYaw = this.moveYaw(self);
    const sample: ActorSample = {
      x: self[0], y: self[1], z: self[2], yaw: this.cam.yaw, state: this.meView.state,
      flags: (st[S.Crouch] ? 1 : 0) | (st[S.OnGround] ? 2 : 0) | (st[S.StepMs] > 0 ? 4 : 0),
      hp: this.meView.hp, maxHp: this.meView.maxHp, statusBits: this.meBits,
    };
    const stepSide = st[S.StepMs] > 0 ? stepSideOf(this.cam.yaw, st[S.StepDirX], st[S.StepDirZ]) : null;
    this.me.setMine?.(this.mineNodeOf(sample.flags, self, this.meView.state));
    this.me.update(sample, this.meAction, now, dt, hf.surfaceAt(self[0], self[2], self[1] + 0.5), moveYaw, visualSurfaceAt(hf, self[0], self[2], self[1] + 0.5), { vy: st[S.VY], stepSide });
    this.me.setBurning(this.meView.statuses.has('burn') && this.meView.state !== St.Dead, now);
    this.me.setLook(this.meView.statuses.has('stealth') ? 'allyStealth' : 'normal', now);
    {
      const lift = this.horses.frame(this.w.id, this.me, { x: self[0], y: self[1], z: self[2], yaw: st[S.RideYaw], mounted: st[S.Mounted] !== 0, onGround: st[S.OnGround] !== 0 }, now, 4, true);
      this.rideLift += (lift - this.rideLift) * Math.min(1, dt * 6);
    }
    this.pickStrike(this.me, self[0], self[2]);
    this.statusFromBits(this.w.id, this.meBits, now);
    this.selfContacts(now);
    this.stepSound(self, st[S.OnGround] !== 0 && this.meView.state !== St.Dead && st[S.Mounted] === 0);
    {
      // sprint: the own lean's amount drives the dust and a small FOV widening (scaled by 揺れ, like the hit feel)
      const k = this.me.sprintK ?? 0;
      this.sprintDust.frame(this.w.id, k, self[0], visualSurfaceAt(hf, self[0], self[2], self[1] + 0.5), self[2], moveYaw ?? this.cam.yaw, () => 'full');
      this.sprintFov += (k * SPRINT_FOV_DEG * this.shake.strength - this.sprintFov) * Math.min(1, dt * 5);
    }
    sec?.lap('self');

    // camera
    // a summon's body is taller: the orbit point rises with it
    const frame = bodyFraming(this.me.height, this.footHeight);
    const target: V3 = [self[0], self[1] + frame.lift + this.rideLift, self[2]];
    // the camera keeps off the drawn voxel steps (columnTop), not only the smooth height under them
    const pose = this.cam.solve(target, (x, z) => Math.max(hf.heightAt(x, z), columnTop(hf.heightAt, x, z)), hf.propHit, frame.distMul, dt);
    this.me.setNearFade?.(pose.near);
    this.pose = pose; // the unshaken pose: the shake goes into the drawn camera only (spec 6.11)
    // the hit feel (camfeel.ts): a shift and a small turn in the drawn camera only, and the FOV punch
    const fl = this.shake.sample(now, this.feelOut), sh = fl.shift;
    const shaken: V3 = [pose.pos[0] + sh[0], pose.pos[1] + sh[1], pose.pos[2] + sh[2]];
    this.camera3.position.set(...shaken);
    this.camera3.lookAt(shaken[0] + pose.dir[0], shaken[1] + pose.dir[1], shaken[2] + pose.dir[2]);
    if (fl.yaw || fl.pitch || fl.roll) {
      this.camera3.rotateY(fl.yaw);
      this.camera3.rotateX(fl.pitch);
      this.camera3.rotateZ(fl.roll);
    }
    const fov = Math.round((this.baseFov + fl.fovDeg + this.sprintFov) * 100) / 100;
    if (fov !== this.drawnFov) {
      this.drawnFov = fov;
      this.camera3.fov = fov;
      this.camera3.updateProjectionMatrix();
    }
    if (this.debug && this.debugCamera) {
      this.camera3.position.set(...this.debugCamera.pos);
      this.camera3.lookAt(...this.debugCamera.look);
    }
    this.camera3.updateMatrixWorld();
    const camera3 = this.camera3, frustum = this.frustum;
    frustum.setFromProjectionMatrix(this.viewProj.multiplyMatrices(camera3.projectionMatrix, camera3.matrixWorldInverse), camera3.coordinateSystem);
    const cam = this.camera3.position;
    this.me.setDistance(Math.hypot(self[0] - cam.x, self[1] - cam.y, self[2] - cam.z), inCullSphere(frustum, self[0], self[1], self[2]));
    sec?.lap('camera');
    this.terrain.update(this.camera3.position.x, this.camera3.position.z);
    sec?.lap('terrain');
    this.sky.position.copy(this.camera3.position);
    this.lookSun.follow(this.camera3);
    this.lookSun.refresh(this.scene);
    this.scenery?.update(this.camera3);
    sec?.lap('scenery');
    this.grass.update(this.camera3.position.x, this.camera3.position.z, this.buildings.grassBoxes, this.camera3);
    sec?.lap('grass');
    this.updateAim(self);
    sec?.lap('aim');

    // others
    const serverNow = this.clock.now(now);
    const drawT = serverNow - TUNING.interp_delay_ms;
    this.drawT = drawT;
    // the aim point on screen (the crosshair, or the cursor) picks the target (Task 40)
    const [cw, ch] = this.viewSize();
    const aimSx = this.input.aimMode === 'cursor' ? ((this.input.ndcX + 1) / 2) * cw : cw / 2;
    const aimSy = this.input.aimMode === 'cursor' ? ((1 - this.input.ndcY) / 2) * ch : ch / 2;
    let bestTarget = -1, bestPx = FXT.feedback.target_px, lastHitSeen = false;
    const knobs = this.knobs, plateDists = this.plateDists;
    plateDists.length = 0;
    for (const r of this.remotes.values()) {
      // each body is drawn behind by its own delay: one sent at the far rate further back (interpdelay.ts); its pose
      // and its horse run on that same time
      const nw = r.interp.newest;
      const rT = r.interp.drawTime(serverNow, dt * 1000, nw ? expectedGap(Math.hypot(nw.x - self[0], nw.z - self[2])) : 0);
      const s = r.interp.sample(rT);
      const stale = now - r.lastSeen > TUNING.remote_hide_after_ms;
      const gone = !s || stale || !!r.stealthHidden;
      r.rig.root.visible = r.rig.shadow.visible = !gone;
      if (!s || gone) {
        this.hud.plate(r.id, '', r.rig.team, 0, 1, 0, 0, false);
        continue;
      }
      let my: number | null = null;
      if (Number.isFinite(r.prevX)) {
        const dx = s.x - r.prevX, dz = s.z - r.prevZ;
        if (Math.hypot(dx, dz) > 0.02) my = Math.atan2(-dx, -dz);
      }
      r.prevX = s.x;
      r.prevZ = s.z;
      if (s.state === St.Unsummon && r.last && r.last.state !== St.Unsummon) this.flashAt(r.id, r.rig.team, 'unsummon', now);
      r.last = s;
      r.rig.setMine?.(this.mineNodeOf(s.flags, [s.x, s.y, s.z], s.state));
      // quality: a far body is posed every farRigEvery frames, with the time it missed
      const dCam = Math.hypot(s.x - cam.x, s.y - cam.y, s.z - cam.z);
      r.skipDt += dt;
      let posed = false;
      if (farRigDue(knobs, dCam, this.frameNo, r.id)) {
        posed = true;
        sec?.lap('remotes');
        r.rig.update(s, r.action, rT, Math.min(0.1, r.skipDt), hf.surfaceAt(s.x, s.z, s.y + 0.5), my, visualSurfaceAt(hf, s.x, s.z, s.y + 0.5));
        r.skipDt = 0;
        sec?.lap('rig.update');
      }
      if (r.rig.sprintK !== undefined) this.sprintDust.frame(r.id, r.rig.sprintK, s.x, visualSurfaceAt(hf, s.x, s.z, s.y + 0.5), s.z, s.yaw, () => this.fxBudget.tier(this.whoOf(r.id), s.x, s.z, 'cast'));
      r.rig.shadow.visible = shadowShown(knobs, dCam);
      const lift = posed || r.rig.setSeat ? this.horses.frame(r.id, r.rig, { x: s.x, y: s.y, z: s.z, yaw: s.yaw, mounted: (s.flags & EntMounted) !== 0 && s.state !== St.Dead, onGround: (s.flags & 2) !== 0 }, rT, dCam / knobs.distScale, inCullSphere(frustum, s.x, s.y, s.z)) : 0;
      sec?.lap('horses');
      const meta = this.meta.get(r.id);
      const inView = inCullSphere(frustum, s.x, s.y, s.z);
      r.rig.setDistance(dCam / knobs.distScale, inView);
      // three does not frustum-cull a posed body (it leaves its rest bounds): one off screen is not drawn, nor its
      // bones' matrices updated (a near one is, for the sun shadow it casts into view)
      r.rig.setDrawn?.(bodyDrawn(inView, dCam));
      sec?.lap('rig.setDistance');
      // the plate floats a little above the head or hat
      const sp = this.project(s.x, s.y + r.rig.height + 0.35 + lift, s.z);
      const dist = Math.hypot(s.x - self[0], s.z - self[2]);
      const vis = lookFor({ team: r.rig.team, stealth: hasStatus(s.statusBits, this.w.statuses, 'stealth') }, { team: this.w.team });
      sec?.lap('remotes');
      r.rig.setLook(vis.look, now);
      this.pickStrike(r.rig, s.x, s.z);
      r.rig.setBurning(hasStatus(s.statusBits, this.w.statuses, 'burn') && s.state !== St.Dead, now);
      this.statusFromBits(r.id, s.statusBits, now);
      sec?.lap('rig.look');
      const plated = vis.plate && !!sp && dist < TUNING.nameplate_max_m && s.state !== St.Dead;
      // mass war: my squad and near allies named, far allies a dot; enemies a nameless bar up close, named only as my target or focus
      const ally = r.rig.team === this.w.team;
      const show = plateShow(ally, ally && !meta?.bot, dist, r.id === this.targetId, !ally && this.focus.focused(r.id, now));
      // quality: only the nearest plateCap plates are drawn (the target's always); last frame's cut
      if (plated && show !== 'none' && this.plateCap < Infinity) plateDists.push(dist);
      const drawn = plated && show !== 'none' && (dist <= this.plateCut || r.id === this.targetId);
      // named plates and bars join the screen-space declutter (hud.layoutPlates below): my target first, then my focus, then the nearest
      const isTarget = r.id === this.targetId, isFocus = !ally && this.focus.focused(r.id, now);
      const prio = drawn && (show === 'full' || show === 'bar') ? platePrio(isTarget, isFocus, dist) : -1;
      this.hud.plate(r.id, meta?.kind === Kind.Dummy ? (this.range && meta.name ? meta.name : '訓練用の的') : meta?.name ?? `#${r.id}`, r.rig.team, s.hp, s.maxHp, sp?.[0] ?? 0, sp?.[1] ?? 0, drawn, '', !!meta?.bot, prio, isTarget || isFocus);
      if (drawn) this.hud.plateMode(r.id, show);
      sec?.lap('plates');
      if (plated && r.rig.team !== this.w.team) {
        const trail = this.focus.step(r.id, s.hp / Math.max(1, s.maxHp), now, dt);
        this.hud.plateMark(r.id, this.focus.focused(r.id, now), trail, r.id === this.targetId);
        if (r.id === this.lastHitId) lastHitSeen = true;
        if (dist < FXT.feedback.target_max_m && this.projectTo(s.x, s.y + r.rig.height * 0.55, s.z, this.scr)) {
          const px = Math.hypot(this.scr[0] - aimSx, this.scr[1] - aimSy);
          if (px < bestPx) {
            bestPx = px;
            bestTarget = r.id;
          }
        }
      }
    }
    sec?.lap('remotes');
    this.plateCut = plateDists.length > this.plateCap ? plateDists.sort((a, b) => a - b)[this.plateCap - 1] : Infinity;
    this.hud.layoutPlates();
    sec?.lap('plates.layout');
    // no enemy under the aim: the one I hit last stays the target while its bar is focused
    this.targetId = bestTarget >= 0 ? bestTarget : lastHitSeen && this.focus.focused(this.lastHitId, now) ? this.lastHitId : -1;
    const tr = this.targetId >= 0 ? this.remotes.get(this.targetId)?.rig.root.position : null;
    // at melee range the ring would wrap my own legs (no depth test on the DOM ring): it fades out, the plate stays
    if (tr) this.targetRing(tr.x, tr.y + 0.04, tr.z, pose.dir, true, ringAlpha(Math.hypot(tr.x - self[0], tr.z - self[2])));
    else this.fb.hideRing();
    let h = this.hudT0();
    this.fb.frame(now, self[0], self[2], pose.dir[0], pose.dir[2], this.meView.hp, this.meView.maxHp);
    this.logView.frame();
    this.hudT1(h);
    for (const e of this.showcase) this.showcaseFrame(e, now, dt, frustum);
    for (const h of this.dbgHorses) {
      const sp = h.spec, y = hf.surfaceAt(sp.x, sp.z, hf.heightAt(sp.x, sp.z) + 0.5);
      h.rig.root.position.set(sp.x, y, sp.z);
      h.rig.root.rotation.y = sp.yaw;
      if ((sp.event ?? '') !== h.seen) {
        h.seen = sp.event ?? '';
        if (h.seen) h.rig.event(h.seen as Parameters<HorseRig['event']>[0], now, 1500);
      }
      h.rig.setDistance(Math.hypot(sp.x - cam.x, y - cam.y, sp.z - cam.z), true);
      h.rig.update({ nowMs: now, speed: sp.speed ?? 0, top: 11.7, turn: 0, vy: 0, onGround: true, slope: 0 });
    }
    this.sampleTrails(now, frustum);
    sec?.lap('fb+trails');

    this.projs.update(now, dt);
    this.elem.update(now, drawT);
    this.fx.update(now);
    this.status.update(now, this.statusPos, this.statusTier);
    this.hitFx.update(this.hitWorld(now));
    this.buildings.stepShake(now);
    this.pools.step(now, dt, (x, z) => hf.heightAt(x, z));
    this.crystals.update(now / 1000, self);
    sec?.lap('fx');
    this.warFrame(now, self);
    sec?.lap('warFrame');
    this.updatePreview(self);
    this.telegraphs.update(now, drawT);
    this.playLandSounds(now);
    this.radio.frame(now);
    if (this.tutHud.on) this.tutFrame(now);
    if (this.meView.state === St.Dead && this.respawnAt) {
      this.hud.center(`撃破されました　復帰まで ${Math.max(0, Math.ceil((this.respawnAt - now) / 1000))} 秒`);
    }
    sec?.lap('world');
    const lock = castLock(this.meView.state, this.meAction, now);
    h = this.hudT0();
    this.hud.update(this.meView, this.input.slot, lock, now);
    {
      const st = this.rec.pred.state;
      this.hud.stamina.update({ share: staminaShare(st[S.StaminaUsed], TUNING.sprint.stamina_max), winded: st[S.Winded] !== 0 }, now);
    }
    this.hud.setHorse(this.w.horse && !this.mySummon ? { ...this.meHorse, mounted: this.rec.pred.state[S.Mounted] !== 0, castMs: this.w.horse.castMs,
      combatMs: Math.max(0, this.w.horse.combatLockMs - (now - this.horseCombatAt)) } : null);
    this.flushNumbers(now);
    this.hud.frame(now, (x, y, z) => this.project(x, y, z));
    this.hudT1(h);
    sec?.lap('hud');
    this.crowdFrame();
    sec?.lap('crowd');
    try {
      this.gpuTimer?.begin();
      this.post.render();
    } catch (e) {
      // an exception from the WebGPU backend while drawing: hand over to WebGL2 instead of a frozen canvas
      if (this.usingWebGPU && this.onGpuLost) {
        this.renderer.setAnimationLoop(null);
        this.onGpuLost(`render: ${e instanceof Error ? e.message : e}`);
        return;
      }
      throw e;
    } finally {
      this.gpuTimer?.end();
    }
    sec?.lap('render');
  }

  /** the tutorial's light pillar and screen marker, per frame */
  private tutFrame(now: number): void {
    const t = this.tutHud.target;
    if (t && !this.tutPillar) {
      const geo = new THREE.CylinderGeometry(0.7, 0.7, 40, 12, 1, true);
      geo.translate(0, 20, 0);
      const mat = new THREE.MeshBasicMaterial({ color: 0x6ffbe0, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide });
      this.tutPillar = new THREE.Mesh(geo, mat);
      this.tutPillar.renderOrder = 5;
      this.tutPillar.frustumCulled = false;
      this.scene.add(this.tutPillar);
    }
    if (this.tutPillar) {
      this.tutPillar.visible = !!t;
      if (t) {
        this.tutPillar.position.set(t[0], t[1], t[2]);
        (this.tutPillar.material as THREE.MeshBasicMaterial).opacity = 0.22 + 0.08 * Math.sin(now / 300);
      }
    }
    const [w, h] = this.viewSize();
    if (!t) return this.tutHud.frame(now, null, 0, w, h);
    const v = this.tutV.set(t[0], t[1] + 1.5, t[2]).project(this.camera3);
    const me = this.me.root.position;
    this.tutHud.frame(now, { x: v.x, y: v.y, behind: v.z > 1 }, Math.hypot(t[0] - me.x, t[2] - me.z), w, h);
  }

  private lastSelf: V3 | null = null;
  private moveYaw(p: V3): number | null {
    const l = this.lastSelf;
    this.lastSelf = p;
    if (!l) return null;
    const dx = p[0] - l[0], dz = p[2] - l[2];
    return Math.hypot(dx, dz) > 0.01 ? Math.atan2(-dx, -dz) : null;
  }

  /** screen pixels of a world point, or null when behind the camera */
  private project(x: number, y: number, z: number): [number, number] | null {
    const v = new THREE.Vector3(x, y, z).project(this.camera3);
    if (v.z > 1 || v.z < -1) return null;
    const [w, h] = this.viewSize();
    return [((v.x + 1) / 2) * w, ((1 - v.y) / 2) * h];
  }

  /**
   * the canvas size in CSS px, read once per frame (frameBody clears it): reading clientWidth between the HUD's
   * style writes (a plate per projection) would force a layout each time
   */
  private view: [number, number] | null = null;
  private viewSize(): [number, number] {
    if (!this.view) {
      const el = this.renderer.domElement;
      this.view = [el.clientWidth, el.clientHeight];
    }
    return this.view;
  }

  /** the aimed point: the camera ray (screen centre or cursor) against terrain and props */
  private updateAim(self: V3): void {
    const pose = this.pose!;
    let o: V3, d: V3;
    if (this.input.aimMode === 'cursor') {
      const v = new THREE.Vector3(this.input.ndcX, this.input.ndcY, 0.5).unproject(this.camera3).sub(this.camera3.position).normalize();
      o = pose.pos;
      d = [v.x, v.y, v.z];
    } else {
      // from the orbit point (on the camera ray), so nothing between camera and player is picked
      o = [pose.pos[0] + pose.dir[0] * pose.dist, pose.pos[1] + pose.dir[1] * pose.dist, pose.pos[2] + pose.dir[2] * pose.dist];
      d = pose.dir;
    }
    let point = this.map.hf.raycast(o, d, 300) ?? ([o[0] + d[0] * 200, o[1] + d[1] * 200, o[2] + d[2] * 200] as V3);
    if (this.debug && this.debugAim) point = this.debugAim;
    const eye: V3 = [self[0], self[1] + TUNING.cast_origin_h, self[2]];
    const dx = point[0] - eye[0], dy = point[1] - eye[1], dz = point[2] - eye[2];
    const hd = Math.hypot(dx, dz);
    const yaw = hd > 1e-3 ? Math.atan2(-dx, -dz) : this.cam.yaw;
    const pitch = Math.max(-89 * RAD, Math.min(89 * RAD, Math.atan2(dy, Math.max(hd, 1e-3))));
    this.aim = { point, yaw, pitch };
  }

  /** the selected slot's range preview; red when a ground target is out of range */
  private updatePreview(self: V3): void {
    const sk = anySkill(this.activeLoadout()[this.input.slot] ?? '', this.mode);
    if (!sk || this.meView.state === St.Dead || this.build.active) {
      this.telegraphs.preview(null, '');
      return;
    }
    const yaw = this.aim.yaw;
    const shapes: Shape[] = [];
    let colour = TELEGRAPH_COLOURS.preview;
    switch (sk.geometry) {
      case 'ground':
      case 'arc': {
        const ok = groundInRange(sk, self[0], self[2], this.aim.point[0], this.aim.point[2]);
        shapes.push({ kind: 'ring', x: self[0], z: self[2], r: sk.range_m, width: 0.12 });
        shapes.push({ kind: 'disc', x: this.aim.point[0], z: this.aim.point[2], r: sk.radius_or_half_width_m });
        if (!ok) colour = TELEGRAPH_COLOURS.bad;
        break;
      }
      case 'self':
        break;
      default:
        shapes.push(...shapeForCast(sk, { x: self[0], z: self[2], yaw }, { yaw, pitch: this.aim.pitch, gx: 0, gz: 0 }));
    }
    this.telegraphs.preview(shapes.length ? shapes : null, colour);
  }

  // ------------------------------------------------------------ test hooks

  /** triangles and draw calls of the last rendered frame (renderer.info resets them at the start of each frame; its `calls` counts render() calls since the start, so not that) */
  renderStats(): { triangles: number; calls: number } {
    const r = this.renderer.info.render;
    return { triangles: r.triangles, calls: r.drawCalls };
  }

  /**
   * Debug: the effects' cost now (spec 6.12/6.13). draws: the pools with something to draw plus the legacy
   * effect meshes (FxLayer); lit, add, veil, arrows: live pooled cubes and arrows; legacy: live FxLayer effects.
   */
  fxStats(): { draws: number; lit: number; add: number; veil: number; arrows: number; legacy: number; cubes: number; budget: FxBudgetStats } {
    const p = this.pools;
    return {
      draws: p.draws + this.fx.count, lit: p.lit.live, add: p.add.live, veil: p.veil.live, arrows: p.arrows.live, legacy: this.fx.count,
      cubes: p.lit.spawned + p.add.spawned + p.veil.spawned, budget: this.fxBudget.stats(),
    };
  }

  /** debug: turns the fx budget on or off (?fxbudget=0 starts it off) */
  setFxBudget(on: boolean): void {
    this.fxBudget.enabled = on;
  }

  /** debug: models stood on the map (debugShowcase); a spec's fields are read every frame */
  showcase: ShowcaseEntry[] = [];
  /** M14 debug: horses stood on the map (debugHorses); a spec's fields are read every frame */
  dbgHorses: { spec: { x: number; z: number; yaw: number; look: HorseLook; speed?: number; event?: string }; rig: HorseRig; seen: string }[] = [];

  /**
   * Debug only (M14 media): horses with the given gear looks stood on the map; speed (m/s) plays a gait in
   * place, event a one-shot (rear, stumble, fall, …) when it changes. [] clears them. The looks are built now.
   */
  debugHorses(list: { x: number; z: number; yaw: number; look: HorseLook; speed?: number; event?: string }[]): void {
    if (!this.debug) return;
    for (const h of this.dbgHorses) {
      this.scene.remove(h.rig.root);
      h.rig.dispose();
    }
    for (const spec of list) requestHorseModel(spec.look);
    finishHorseModels();
    this.dbgHorses = list.map((spec) => {
      const rig = new HorseRig(spec.look);
      this.scene.add(rig.root);
      return { spec, rig, seen: '' };
    });
  }

  /**
   * Debug only: stands summons and characters on the map to look at (the last showcase is taken away
   * first; an empty list just clears it). Each faces `yaw`; move a spec (game.showcase[i].spec) to walk it.
   */
  debugShowcase(list: ShowcaseSpec[]): void {
    if (!this.debug) return;
    this.showcase.forEach(({ rig }, i) => {
      this.scene.remove(rig.root, rig.shadow);
      rig.dispose();
      this.forgetStatus(-1 - i);
    });
    this.showcase = list.map((spec) => {
      const rig = makeRig(spec.team, spec.style, !!spec.dummy, spec.summon);
      this.scene.add(rig.root, rig.shadow);
      return { spec: { ...spec }, rig, lastX: spec.x, lastZ: spec.z, lastState: St.Idle, action: null }; // a spec stood in Hitstun/Down reacts on its first frame
    });
  }

  /** perf: every infantry body through one instanced draw per model (anim/crowd.ts); crowdOn = false (debug) keeps the rigs' own meshes */
  private readonly crowd = new CrowdBatch();
  private readonly blobs = new BlobShadows();
  crowdOn = true;
  /** the warm-up of the batch's shader variants: the step (two frames each; −1: not running) */
  private crowdWarm = -1;
  /** perf: lowers the pixel ratio, the bloom's resolution and the sun map's rate while frames stay slow (look/governor.ts); null: off (?perf measures the frame as set, ?gov=0) */
  private readonly governor: FrameGovernor | null = (() => {
    const q = typeof location === 'undefined' ? null : new URLSearchParams(location.search);
    return !q || q.has('perf') || q.get('gov') === '0' ? null : new FrameGovernor();
  })();
  private readonly bornAt = performance.now();
  /** the governor's level in force (debug) */
  get governorLevel(): number {
    return this.governor?.level ?? 0;
  }

  private applyGovernor(): void {
    const step = GOVERNOR_STEPS[this.governor?.level ?? 0];
    this.renderer.setPixelRatio(pixelRatioFor(this.knobs, window.devicePixelRatio) * step.pixelScale);
    this.post.setBloomCap(step.bloomScale);
    this.lookSun.setEvery(step.shadowEvery);
  }

  /**
   * The bodies of this frame into the crowd batch and the contact shadows into theirs, after every rig has its
   * pose, seat and look. A body the batch cannot draw (a summon) keeps its own meshes.
   */
  private crowdFrame(): void {
    const crowd = this.crowd, blobs = this.blobs, cam = this.camera3.position;
    const castM = this.lookSun.castM;
    crowd.begin();
    blobs.begin();
    if (this.crowdWarm >= 0 && this.crowdOn) {
      // every model once in each kind of draw (casting or not, opaque or faded), far under the camera: the shaders
      // compile now, during the muster, and not at the first body of a kind in the fight
      const step = this.crowdWarm >> 1;
      if (step >= 4 || !this.skinWarmRigs.length) this.crowdWarm = -1;
      else {
        for (const rig of this.skinWarmRigs) {
          if (!(rig instanceof SkinRig) || !crowd.fits(rig)) continue;
          rig.root.position.set(cam.x, cam.y - 80, cam.z);
          crowd.add(rig, (step & 1) === 0, step < 2 ? 1 : 0.5);
        }
        this.crowdWarm++;
      }
    }
    const one = (rig: ActorRig): void => {
      blobs.add(rig.shadow);
      if (!(rig instanceof SkinRig)) return;
      const on = this.crowdOn && rig.batchable && crowd.fits(rig);
      rig.setBatched(on);
      if (!on) return;
      const p = rig.root.position;
      crowd.add(rig, Math.hypot(p.x - cam.x, p.y - cam.y, p.z - cam.z) <= castM);
    };
    one(this.me);
    for (const r of this.remotes.values()) one(r.rig);
    for (const e of this.showcase) one(e.rig);
    crowd.end();
    blobs.end();
  }

  /**
   * One frame of a showcase model: `vel` walks it (facing the way it moves), `action` recasts the
   * skill every period with the sample state following the cast's phases (T12), and entering
   * Hitstun, Down or Dead reacts to `hitFrom`.
   */
  private showcaseFrame(e: ShowcaseEntry, now: number, dt: number, frustum: THREE.Frustum): void {
    const { spec, rig } = e;
    const hf = this.map.hf;
    if (spec.vel) {
      spec.x += spec.vel[0] * dt;
      spec.z += spec.vel[1] * dt;
    }
    const dx = spec.x - e.lastX, dz = spec.z - e.lastZ;
    const moveYaw = Math.hypot(dx, dz) > 0.01 ? Math.atan2(-dx, -dz) : null;
    e.lastX = spec.x;
    e.lastZ = spec.z;
    let state = spec.state ?? St.Idle;
    const sk = spec.action ? anySkill(spec.action, this.mode) : undefined;
    if (sk) {
      const activeEnd = sk.startup_ms + effectiveActive(sk.active_ms, Math.max(1, sk.hit_count ?? 1), sk.hit_interval_ms ?? 0);
      const len = activeEnd + sk.recovery_ms;
      if (!e.action || e.action.skill !== sk.id || now - e.action.t0 >= (spec.period ?? len + 400))
        e.action = { skill: sk.id, geometry: sk.geometry, t0: now - (e.action ? 0 : spec.phase ?? 0), startup: sk.startup_ms, active: sk.active_ms, recovery: sk.recovery_ms, yaw: spec.yaw };
      const t = now - e.action.t0;
      if (t < sk.startup_ms) state = St.Startup;
      else if (t < activeEnd) state = St.Active;
      else if (t < len) state = St.Recovery;
    } else e.action = null;
    if (state !== e.lastState && spec.hitFrom) {
      if (state === St.Hitstun) rig.queueHit({ fromX: spec.hitFrom[0], fromZ: spec.hitFrom[1], due: now, tier: 1 });
      if (state === St.Down || state === St.Dead) rig.setFallFrom(...spec.hitFrom);
    }
    e.lastState = state;
    const y = spec.y ?? hf.heightAt(spec.x, spec.z);
    let bits = 0;
    if (spec.statuses) for (const id of spec.statuses) { const k = this.w.statuses.indexOf(id); if (k >= 0) bits |= 1 << k; }
    const s: ActorSample = { x: spec.x, y, z: spec.z, yaw: spec.yaw, state, flags: spec.flags ?? 2, hp: 1, maxHp: 1, statusBits: bits };
    rig.setMine?.(spec.mineAt ?? null);
    rig.update(s, e.action, now, dt, hf.surfaceAt(spec.x, spec.z, y + 0.5), moveYaw, visualSurfaceAt(hf, spec.x, spec.z, y + 0.5));
    this.pickStrike(rig, spec.x, spec.z);
    const key = -1 - this.showcase.indexOf(e);
    if (spec.statusSrc) for (const st of BODY_STATUSES) if (hasStatus(bits, this.w.statuses, st)) this.status.set(key, st, true, now, spec.statusSrc);
    this.statusFromBits(key, bits, now);
    const cam = this.camera3.position;
    rig.setDistance(Math.hypot(spec.x - cam.x, y - cam.y, spec.z - cam.z), inCullSphere(frustum, spec.x, y, spec.z));
  }

  /**
   * The weapon trails of this frame, after every rig has updated: the swing of each shown body in
   * view and within ANIM.lod_full_m (keys: the entity id; showcase entry i: −1 − i). The fade is
   * pools.step, after the effects of the frame.
   */
  private sampleTrails(now: number, frustum: THREE.Frustum): void {
    this.sampleTrail(this.w.id, this.me, now, frustum);
    for (const r of this.remotes.values()) this.sampleTrail(r.id, r.rig, now, frustum);
    for (let i = 0; i < this.showcase.length; i++) this.sampleTrail(-1 - i, this.showcase[i].rig, now, frustum);
  }

  private sampleTrail(key: number, rig: ActorRig, now: number, frustum: THREE.Frustum): void {
    const p = rig.root.position;
    if (!rig.root.visible || p.distanceTo(this.camera3.position) > ANIM.lod_full_m || !inCullSphere(frustum, p.x, p.y, p.z)) return;
    const pb = rig.skillPlayback();
    if (pb) this.trails.sample(key, rig, pb.time, pb.markers, pb.skill, now);
  }

  /** stops the background work (the summon and skinned model prewarms) of a game that is over */
  stopBackgroundWork(): void {
    this.summonPrewarm.cancel();
    this.skinPrewarm.cancel();
    for (const r of this.summonWarmRigs) r.dispose();
    this.summonWarmRigs = [];
    for (const r of this.skinWarmRigs) r.dispose();
    this.skinWarmRigs = [];
  }

  /**
   * Compiles the GPU side (pipelines, buffers) of every summon model, fine and coarse, on hidden rigs
   * stood just in front of the camera (compileAsync skips what is culled); they are never drawn and
   * are kept so the compiled pipelines stay in use.
   */
  private compileSummons(): void {
    if (this.summonWarmRigs.length) return;
    const group = new THREE.Group();
    for (const id of SUMMON_TYPES)
      for (const team of [0, 1])
        for (const far of [false, true]) {
          const rig = new Rig(team, undefined, false, id);
          rig.setDistance(far ? 1e4 : 0);
          group.add(rig.root);
          this.summonWarmRigs.push(rig);
        }
    const fwd = this.camera3.getWorldDirection(new THREE.Vector3());
    group.position.copy(this.camera3.position).addScaledVector(fwd, 6);
    group.updateMatrixWorld(true);
    this.renderer.compileAsync(group, this.camera3, this.scene).catch((e) => console.warn('summon compile:', e));
  }

  /**
   * compileSummons for the skinned bodies: every style and the dummy, both teams, fine and coarse,
   * on hidden rigs in front of the camera, kept so the compiled pipelines stay in use.
   */
  private compileSkinRigs(): void {
    if (this.skinWarmRigs.length) return;
    const group = new THREE.Group();
    const kinds: [string | undefined, boolean][] = [...STYLES.map((s): [string, boolean] => [s, false]), [undefined, true]];
    for (const [style, dummy] of kinds)
      for (const team of [0, 1])
        for (const far of [false, true]) {
          const rig = makeRig(team, style, dummy);
          rig.setDistance(far ? 1e4 : 0);
          group.add(rig.root);
          this.skinWarmRigs.push(rig);
        }
    const fwd = this.camera3.getWorldDirection(new THREE.Vector3());
    group.position.copy(this.camera3.position).addScaledVector(fwd, 6);
    group.updateMatrixWorld(true);
    this.renderer.compileAsync(group, this.camera3, this.scene).catch((e) => console.warn('skin compile:', e));
    this.crowdWarm = 0;
  }

  debugState() {
    const st = this.rec.pred.state;
    return {
      ready: this.ready,
      radar: this.radar.list(performance.now()),
      backend: this.usingWebGPU ? 'webgpu' : 'webgl2',
      self: { x: st[S.X], y: st[S.Y], z: st[S.Z], ...this.meView, statuses: [...this.meView.statuses], mounted: st[S.Mounted] !== 0, rideV: st[S.RideV], rideYaw: st[S.RideYaw],
        stamina: TUNING.sprint.stamina_max - st[S.StaminaUsed], winded: st[S.Winded] !== 0, sprintK: this.me.sprintK ?? 0, sprintFov: this.sprintFov },
      horse: { ...this.meHorse, drawn: this.horses.count },
      cam: { yaw: this.cam.yaw, pitch: this.cam.pitch, dist: this.cam.dist, pos: this.pose?.pos, shown: this.pose?.dist, near: this.pose?.near },
      aim: this.aim,
      pending: this.rec.pending.length,
      corrections: { ...this.corrections },
      loadout: this.w.loadout,
      summon: this.mySummon ?? null,
      slots: this.activeLoadout(),
      tut: this.tutHud?.msg ?? null,
      range: this.rangeHud?.msg ?? null,
      remotes: [...this.remotes.values()].filter((r) => r.last).map((r) => ({ id: r.id, kind: this.meta.get(r.id)?.kind, team: r.rig.team, x: r.last!.x, y: r.last!.y, z: r.last!.z, hp: r.last!.hp, state: r.last!.state, mounted: (r.last!.flags & EntMounted) !== 0, sprintK: r.rig.sprintK ?? 0 })),
    };
  }
}
