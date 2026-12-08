import * as THREE from 'three';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';
import * as xb from 'xrblocks';

import {loadAppFromUrl} from '../runtime/AppLoader';
import {AppSandbox} from '../runtime/AppSandbox';
import {
  resolveEntityIdentifier,
  syncObjectPropertyToCode,
  syncObjectTransformComponentToCode,
  syncObjectTransformToCode,
} from '../runtime/CodeTransformSync';
import type {GitHubOpenedProject} from '../runtime/GitHubClient';
import {exportProjectAsZip} from '../runtime/ProjectExporter';
import {
  type ProjectFileEntry,
  ProjectFileStore,
} from '../runtime/ProjectFileStore';
import {
  BLUEPRINT_TEMPLATES,
  BUILTIN_URL_APPS,
  saveLocalApp,
} from '../templates/starterApps';
import type {EditableEntity, EditorMode, LoadedApp} from '../types';
import {PhoneHostSession} from '../phone/PhoneRelayTransport';
import {CodeFileWindowCard} from './CodeFileWindowCard';
import {GitHubWindowCard} from './GitHubWindowCard';
import {OnDeviceAssetImporter} from './OnDeviceAssetImporter';
import {PhoneLinkWindowCard} from './PhoneLinkWindowCard';
import {ColorPicker3D} from './ColorPicker3D';
import {
  type DirectFingerTouchResult,
  DirectFingerUIInteractor,
} from './DirectFingerUIInteractor';
import {EditGridOverlay} from './EditGridOverlay';
import {
  type FileDragItem,
  type FileDropTarget,
  FileListSurface,
  FileManagerWindowCard,
} from './FileManagerWindowCard';
import {FovOrientationHud} from './FovOrientationHud';
import {FreeMoveController} from './FreeMoveController';
import {HierarchyPopupCard} from './HierarchyPopupCard';
import {
  PLAYER_SPAWN_ENTITY_ID,
  PlayerSpawnAvatar,
} from './PlayerSpawnAvatar';
import {PlayConsoleWindowCard} from './PlayConsoleWindowCard';
import {PlayModeHud} from './PlayModeHud';
import {
  type LiveValueScrubber,
  LockedObjectBadgeCard,
  PropertiesTriggerCard,
  PropertiesWindowCard,
  type TransferVariableRequest,
  VarsInspectorSurface,
} from './PropertiesWindowCard';
import {SceneIconManager} from './SceneIconProxy';
import {SpatialKeyboardCard} from './SpatialKeyboardCard';
import {
  loadStudioSettings,
  saveStudioSettings,
  type StudioEditorSettings,
  StudioSettingsWindowCard,
} from './StudioSettingsWindowCard';
import {applyStudioTheme} from './StudioTheme';
import {StudioWindowCard} from './StudioWindow';
import {StudioWorkspaceCard} from './StudioWorkspaceCard';
import {SyntaxCodeView} from './SyntaxCodeView';
import {
  SpatialField,
  textInputBridge,
  type TextInputTarget,
} from './TextInputBridge';
import {
  applyEntityLiveStatesInPlace,
  captureEntityLiveStates,
  type EntityLiveState,
  TimelineHistory,
} from './TimelineHistory';
import {TransformGizmo} from './TransformGizmo';
import {type MovementMode, WristMenuRig} from './WristMenuRig';
import {type HandSide, XRHandOccluder} from './XRHandOccluder';

const FAVORITES_STORAGE_KEY = 'xb_spatial_studio_hierarchy_favorites_v1';
const LONG_PRESS_DURATION_MS = 850;
const DRAG_START_DISTANCE_M = 0.028;
const DRAG_START_HAND_MOVE_M = 0.02;
const DRAG_START_ANGLE_RAD = 0.032;
const LONG_PRESS_RAY_HAND_MOVE_M = 0.011;
const LONG_PRESS_RAY_PLANE_MOVE_M = 0.016;
const LONG_PRESS_RAY_ANGLE_RAD = 0.02;
const DEPTH_PUSH_GAIN = 0.85;
const FINGERTIP_RADIUS_M = 0.024;
const FINGERTIP_GIZMO_RADIUS_M = 0.015;
const FINGERTIP_OBJECT_INTERIOR_PAD_M = 0.008;
const TIMELINE_CODE_FLUSH_MS = 280;
const VALUE_SCRUB_DEADZONE_M = 0.012;
const FILE_DRAG_DEADZONE_M = 0.012;
// Local-space proximity zone around the Player Spawn mannequin:
// - Keeps the indicator hidden while standing/swaying at spawn (~30cm),
// - Reappears promptly once you step/pan out (~42cm),
// - While explicitly selected (gizmo open), shrinks to the tight head core
//   (~16cm) so reaching in to grab/drag gizmo handles never kills the gizmo!
const PLAYER_SPAWN_HIDE_LOCAL_XZ = 0.3;
const PLAYER_SPAWN_SHOW_LOCAL_XZ = 0.42;
const PLAYER_SPAWN_SELECTED_HIDE_LOCAL_XZ = 0.16;
const PLAYER_SPAWN_HIDE_LOCAL_Y_MIN = -0.2;
const PLAYER_SPAWN_HIDE_LOCAL_Y_MAX = 2.15;
const PLAYER_SPAWN_SHOW_LOCAL_Y_MIN = -0.28;
const PLAYER_SPAWN_SHOW_LOCAL_Y_MAX = 2.25;
const PLAYER_SPAWN_SKIP_VISIBILITY_KEYS = new Set<string>([
  PLAYER_SPAWN_ENTITY_ID,
]);

interface SingleDragSession {
  controller: xb.Controller;
  clickedEntity: EditableEntity;
  targetEntity: EditableEntity;
  rootEntity: EditableEntity;
  hasHierarchy: boolean;
  startTimeMs: number;
  startHandPos: THREE.Vector3;
  startDepthAxis: THREE.Vector3;
  startRayDistance: number;
  startRayDir: THREE.Vector3;
  startHitPoint: THREE.Vector3;
  dragPlane: THREE.Plane;
  dragOffsetWorld: THREE.Vector3;
  dragging: boolean;
  longPressOpened: boolean;
  longPressCancelled: boolean;
  scaleFactor: number;
}

interface TwoHandRaySession {
  controllerA: xb.Controller;
  controllerB: xb.Controller;
  startOriginA: THREE.Vector3;
  startAxisA: THREE.Vector3;
  startDistA: number;
  startOriginB: THREE.Vector3;
  startAxisB: THREE.Vector3;
  startDistB: number;
  entity: EditableEntity;
  initialBasisQuatInv: THREE.Quaternion;
  initialDistance: number;
  initialMidpoint: THREE.Vector3;
  initialWorldPos: THREE.Vector3;
  initialWorldQuat: THREE.Quaternion;
  initialScale: THREE.Vector3;
}

interface WorldTwoHandSession {
  controllerA: xb.Controller;
  controllerB: xb.Controller;
  sideA: HandSide | null;
  sideB: HandSide | null;
  initialMidpoint: THREE.Vector3;
  initialDist: number;
  lastYaw: number;
  accumulatedYaw: number;
  initialStagePos: THREE.Vector3;
  initialStageYaw: number;
  initialStageScale: number;
  initialUiStagePos: THREE.Vector3;
  initialUiStageYaw: number;
}

interface PendingWorldHand {
  controller: xb.Controller;
  side: HandSide | null;
}

type DirectGrabKind =
  | 'color'
  | 'colorMove'
  | 'paletteColor'
  | 'paletteColorMove'
  | 'gizmo'
  | 'object';

interface DirectHandGrabSession {
  controller: xb.Controller;
  side: HandSide;
  kind: DirectGrabKind;
  entity?: EditableEntity;
  rootEntity?: EditableEntity;
  dragging: boolean;
  startTimeMs?: number;
  longPressOpened?: boolean;
  longPressCancelled?: boolean;
  scaleFactor?: number;
  startMidpoint: THREE.Vector3;
  startWristQuatInv: THREE.Quaternion;
  startObjWorldPos: THREE.Vector3;
  startObjWorldQuat: THREE.Quaternion;
  startPosOffset: THREE.Vector3;
  changed: boolean;
  unpinchedSinceMs: number;
  lostTrackSinceMs: number;
}

interface DirectTwoHandSession {
  controllerLeft: xb.Controller;
  controllerRight: xb.Controller;
  entity: EditableEntity;
  initialBasisQuatInv: THREE.Quaternion;
  initialDistance: number;
  initialMidpoint: THREE.Vector3;
  initialWorldPos: THREE.Vector3;
  initialWorldQuat: THREE.Quaternion;
  initialScale: THREE.Vector3;
  unpinchedSinceMs: number;
  lostTrackSinceMs: number;
}

interface ActiveValueScrub {
  controller: xb.Controller;
  scrubber: LiveValueScrubber;
  startLocalX: number;
  startValue: number;
  currentValue: number;
  scrubbing: boolean;
  lockedScrollTop: number;
}

interface ActiveFileDrag {
  controller: xb.Controller;
  item: FileDragItem;
  onQuickClick: () => void;
  startLocalX: number;
  startLocalY: number;
  maxMoved2d: number;
  startedAtMs: number;
  dragging: boolean;
  hoveredTarget: FileDropTarget | null;
  lockedScrollTop: number;
}

const DIRECT_PINCH_HOLD_DIST_M = 0.026;
const DIRECT_OBJECT_DRAG_DEADZONE_M = 0.018;
const DIRECT_OBJECT_ROT_DEADZONE_RAD = 0.11;
const LONG_PRESS_DIRECT_MOVE_M = 0.01;
const LONG_PRESS_DIRECT_ROT_RAD = 0.065;
const DIRECT_UNPINCH_CONFIRM_MS = 45;
const DIRECT_TRACKING_GRACE_MS = 180;
const PANEL_GAZE_HYSTERESIS_MS = 180;
const _eyedropperRaycaster = new THREE.Raycaster();
const _eyedropperMid = new THREE.Vector3();
const _eyedropperUp = new THREE.Vector3(0, 1, 0);
const _eyedropperDir = new THREE.Vector3();
const _eyedropperQuat = new THREE.Quaternion();
const _gazeRay = new THREE.Ray();
const _gazeLocalRay = new THREE.Ray();
const _gazeLocalHit = new THREE.Vector3();
const _gazeCol0 = new THREE.Vector3();
const _gazeCol1 = new THREE.Vector3();

const _entityRaycaster = new THREE.Raycaster();
const _ray = new THREE.Ray();
const _rayB = new THREE.Ray();
const _rayQuat = new THREE.Quaternion();
const _ctrlQuatA = new THREE.Quaternion();
const _ctrlQuatB = new THREE.Quaternion();
const _upA = new THREE.Vector3();
const _upB = new THREE.Vector3();
const _basisX = new THREE.Vector3();
const _basisY = new THREE.Vector3();
const _basisZ = new THREE.Vector3();
const _basisMat = new THREE.Matrix4();
const _curBasisQuat = new THREE.Quaternion();
const _snapEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _worldUpAxis = new THREE.Vector3(0, 1, 0);
const _hit = new THREE.Vector3();
const _posA = new THREE.Vector3();
const _posB = new THREE.Vector3();
const _vec1 = new THREE.Vector3();
const _mid1 = new THREE.Vector3();
const _offset = new THREE.Vector3();
const _deltaQuat = new THREE.Quaternion();
const _worldQuat = new THREE.Quaternion();
const _parentQuatInv = new THREE.Quaternion();
const _worldPos = new THREE.Vector3();
const _handDelta = new THREE.Vector3();
const _camPos = new THREE.Vector3();
const _camFwd = new THREE.Vector3();
const _camQuat = new THREE.Quaternion();
const _box = new THREE.Box3();
const _boxCenter = new THREE.Vector3();
const _boxSize = new THREE.Vector3();
const _localPt = new THREE.Vector3();
const _localRay = new THREE.Ray();
const _invMat = new THREE.Matrix4();
const _unitPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
const _synthRay = new THREE.Ray();

/**
 * Computes a full 3-DOF orthonormal grab frame from two 3D grab points and
 * their combined up vectors so two-hand ray and direct-hand rotations include
 * natural wrist twist/roll and feel physically glued to both points.
 */
function computeTwoHandBasis(
  posA: THREE.Vector3,
  posB: THREE.Vector3,
  upA: THREE.Vector3,
  upB: THREE.Vector3,
  outQuat: THREE.Quaternion
): boolean {
  _basisX.subVectors(posB, posA);
  const len = _basisX.length();
  if (len < 1e-4) return false;
  _basisX.divideScalar(len);

  _basisY.copy(upA).add(upB);
  if (_basisY.lengthSq() < 1e-5) {
    _basisY.set(0, 1, 0);
  }
  // Gram-Schmidt orthogonalize upHint against axis X
  _basisY.addScaledVector(_basisX, -_basisY.dot(_basisX));
  if (_basisY.lengthSq() < 1e-5) {
    _basisY.set(0, 1, 0);
    _basisY.addScaledVector(_basisX, -_basisY.dot(_basisX));
    if (_basisY.lengthSq() < 1e-5) {
      _basisY.set(0, 0, 1);
      _basisY.addScaledVector(_basisX, -_basisY.dot(_basisX));
    }
  }
  _basisY.normalize();
  _basisZ.crossVectors(_basisX, _basisY).normalize();
  _basisMat.makeBasis(_basisX, _basisY, _basisZ);
  outQuat.setFromRotationMatrix(_basisMat);
  return true;
}

function isDomTextInputFocused(): boolean {
  const active = document.activeElement;
  if (!active) return false;
  const tag = active.tagName;
  return (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    (active as HTMLElement).isContentEditable
  );
}

function getControllerRay(
  controller: THREE.Object3D,
  out: THREE.Ray
): THREE.Ray {
  controller.updateWorldMatrix(true, false);
  controller.getWorldPosition(out.origin);
  controller.getWorldQuaternion(_rayQuat);
  out.direction.set(0, 0, -1).applyQuaternion(_rayQuat).normalize();
  return out;
}

function getControllerHandSide(
  controller: xb.Controller | null | undefined,
  handOccluder?: XRHandOccluder
): HandSide | null {
  if (!controller) return null;
  const src = (controller as unknown as {inputSource?: XRInputSource})
    .inputSource;
  if (src?.handedness === 'left' || src?.handedness === 'right') {
    return src.handedness;
  }

  // Fallback 1: check XRSession inputSources by slot id
  const slotId = (controller.userData as {id?: number} | undefined)?.id;
  if (typeof slotId === 'number') {
    const sessionSources = xb.core.renderer?.xr?.getSession?.()?.inputSources;
    const match = sessionSources?.[slotId];
    if (match?.handedness === 'left' || match?.handedness === 'right') {
      return match.handedness;
    }
  }

  // Fallback 2: spatial proximity to tracked left/right hand
  if (
    handOccluder &&
    typeof controller.updateWorldMatrix === 'function' &&
    typeof controller.getWorldPosition === 'function'
  ) {
    const left = handOccluder.getHandPinchState('left');
    const right = handOccluder.getHandPinchState('right');
    controller.updateWorldMatrix(true, false);
    controller.getWorldPosition(_worldPos);
    const dLeft = left.tracked ? _worldPos.distanceTo(left.wristPos) : Infinity;
    const dRight = right.tracked
      ? _worldPos.distanceTo(right.wristPos)
      : Infinity;
    if (dLeft < 0.35 || dRight < 0.35) {
      return dLeft <= dRight ? 'left' : 'right';
    }
  }
  return null;
}

function loadSavedFavorites(): Record<string, string> {
  try {
    const raw = localStorage.getItem(FAVORITES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function persistSavedFavorites(map: Record<string, string>): void {
  try {
    localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors.
  }
}

function isInteractiveTextTarget(obj: THREE.Object3D | undefined): boolean {
  let cursor: THREE.Object3D | null = obj ?? null;
  while (cursor) {
    if (
      cursor instanceof SyntaxCodeView ||
      cursor instanceof VarsInspectorSurface ||
      cursor instanceof FileListSurface ||
      cursor instanceof SpatialField ||
      cursor instanceof SpatialKeyboardCard
    ) {
      return true;
    }
    cursor = cursor.parent;
  }
  return false;
}

function sanitizeVarName(name: string): string {
  const base = name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_]/g, '_');
  const safe = /^[a-zA-Z_]/.test(base) ? base : `asset_${base}`;
  return safe.slice(0, 28) || 'importedAsset';
}

const HAND_SIDES: readonly HandSide[] = ['right', 'left'];

export class SpatialEditorApp extends xb.Script {
  /** 3D scene world ONLY (sandbox, edit grid, player spawn) — scaled/panned/yawed in Free Form mode */
  private readonly worldStage = new THREE.Group();
  /** All floating Studio UI windows — stays 1:1 scale & unaffected by Free Form world scaling/rotation */
  private readonly uiStage = new THREE.Group();
  private readonly sandbox = new AppSandbox();
  private readonly fileStore = new ProjectFileStore();
  private readonly timeline = new TimelineHistory();
  private readonly gizmo = new TransformGizmo();
  private readonly sceneIcons = new SceneIconManager();
  private readonly handOccluder = new XRHandOccluder();
  private readonly fingerUI = new DirectFingerUIInteractor();
  private readonly freeMove = new FreeMoveController();
  private readonly fovHud = new FovOrientationHud();
  private readonly editGrid: EditGridOverlay;
  private readonly playerSpawnAvatar: PlayerSpawnAvatar;
  private readonly playerSpawnEntity: EditableEntity;
  private readonly colorPicker3D: ColorPicker3D;
  private readonly paletteSwatchPicker3D: ColorPicker3D;
  private readonly lockedBadgeGroup = new THREE.Group();
  private readonly lockedBadges = new Map<string, LockedObjectBadgeCard>();

  private editorSettings: StudioEditorSettings = loadStudioSettings();
  private movementMode: MovementMode = 'freeform';

  // Per-hand ray suppression when a physical hand is inside a direct interaction zone
  private readonly directZoneSuppressedHands = new Set<HandSide>();
  private readonly directHoverSides = new Set<HandSide>();
  private readonly filteredRaySources: Array<{
    controller?: xb.Controller;
    sourceType?: string;
  }> = [];
  private origInputGetFrame: (() => unknown) | null = null;

  // Eyedropper aiming beam + live color tip sphere
  private readonly eyedropperGroup = new THREE.Group();
  private readonly eyedropperBeam: THREE.Mesh;
  private readonly eyedropperBeamGeo: THREE.CylinderGeometry;
  private readonly eyedropperBeamMat: THREE.MeshBasicMaterial;
  private readonly eyedropperTip: THREE.Mesh;
  private readonly eyedropperTipGeo: THREE.SphereGeometry;
  private readonly eyedropperTipMat: THREE.MeshBasicMaterial;
  private activeEyedropperController: xb.Controller | null = null;
  private eyedropperStartedAtMs = 0;
  private eyedropperInitialHex = 0xffffff;
  private eyedropperLastHex: number | null = null;
  private eyedropperSampleCanvas: HTMLCanvasElement | null = null;
  private eyedropperSampleCtx: CanvasRenderingContext2D | null = null;

  // Lightweight zero-allocation per-frame timing breakdown (APP | XB | GL | DC)
  private perfAppEndMs = 0;
  private perfLastXbMs = 0;
  private perfLastGlMs = 0;
  private perfLastDrawCalls = 0;
  private readonly perfSample = {appMs: 0, xbMs: 0, glMs: 0, drawCalls: 0};
  private origRendererRender: THREE.WebGLRenderer['render'] | null = null;

  // Hover feedback visuals for direct fingertip & ray clarity
  private readonly hoverHighlightBox: THREE.LineSegments;
  private readonly hoverHighlightGeo: THREE.EdgesGeometry;
  private readonly hoverHighlightMat: THREE.LineBasicMaterial;
  private readonly fingertipDotLeft: THREE.Mesh;
  private readonly fingertipDotRight: THREE.Mesh;
  private readonly fingertipDotGeo: THREE.SphereGeometry;
  private readonly fingertipDotMat: THREE.MeshBasicMaterial;

  private readonly spatialKeyboard: SpatialKeyboardCard;
  private readonly workspaceCard: StudioWorkspaceCard;
  private readonly fileManagerCard: FileManagerWindowCard;
  private readonly codeFileWindowCard: CodeFileWindowCard;
  private readonly githubWindowCard: GitHubWindowCard;
  private readonly phoneLinkWindowCard: PhoneLinkWindowCard;
  private readonly phoneHost: PhoneHostSession;
  private readonly assetImporter: OnDeviceAssetImporter;
  private readonly hierarchyPopupCard: HierarchyPopupCard;
  private readonly propertiesTriggerCard: PropertiesTriggerCard;
  private readonly propertiesWindowCard: PropertiesWindowCard;
  private readonly playConsoleCard: PlayConsoleWindowCard;
  private readonly settingsWindowCard: StudioSettingsWindowCard;
  private readonly wristMenu: WristMenuRig;
  private readonly playModeHud: PlayModeHud;
  private phoneHostStarted = false;

  private playerSpawnHiddenByProximity = true;
  private readonly savedEditSpawnPos = new THREE.Vector3();
  private savedEditSpawnYaw = 0;
  private hasSavedEditSpawn = false;

  private readonly lockedEntityIds = new Set<string>();

  private mode: EditorMode = 'edit';
  private currentApp: LoadedApp;
  private entities: EditableEntity[] = [];
  private selectedEntity: EditableEntity | null = null;
  private favoritesByHierarchy = loadSavedFavorites();

  // Deduplicates onObjectSelectStart + onSelectStart for the SAME event only
  private lastHandledSelectEvent: xb.SelectEvent | null = null;
  private readonly hookedNativeControllers = new WeakSet<xb.Controller>();
  private readonly controllerPinchHandledThisPress =
    new WeakSet<xb.Controller>();

  private activeValueScrub: ActiveValueScrub | null = null;
  private activeFileDrag: ActiveFileDrag | null = null;
  private activeGizmoController: xb.Controller | null = null;
  private activeColorController: xb.Controller | null = null;
  private activeColorMoveController: xb.Controller | null = null;
  private activePaletteColorController: xb.Controller | null = null;
  private activePaletteColorMoveController: xb.Controller | null = null;
  private singleDragSession: SingleDragSession | null = null;
  private twoHandSession: TwoHandRaySession | null = null;
  private pendingWorldHand: PendingWorldHand | null = null;
  private worldTwoHand: WorldTwoHandSession | null = null;

  private readonly directGrabs: Partial<Record<HandSide, DirectHandGrabSession>> =
    {};
  private directTwoHand: DirectTwoHandSession | null = null;
  private readonly prevPhysicalPinch: Record<HandSide, boolean> = {
    left: false,
    right: false,
  };
  private readonly panelGazeLastSeenMs = new WeakMap<THREE.Object3D, number>();
  private gatedWindowsCache: StudioWindowCard[] | null = null;
  private suspendedXbKeyDown: Array<(e: KeyboardEvent) => void> = [];
  private suspendedXbKeyUp: Array<(e: KeyboardEvent) => void> = [];

  private envRT: THREE.WebGLRenderTarget | null = null;
  private timelineApplying = false;
  private pendingTimelineCode: string | null = null;
  private pendingTimelineEntityStates: EntityLiveState[] | null = null;
  private timelineCodeFlushTimer: number | null = null;
  private pendingCodeSyncAfterScrub: string | null = null;

  private wheelListener?: (e: WheelEvent) => void;
  private unsubSandboxConsole?: () => void;

  constructor() {
    super();
    this.name = 'SpatialEditorApp';
    this.worldStage.name = 'XRStudioWorldStage';
    this.uiStage.name = 'XRStudioUIStage';
    this.lockedBadgeGroup.name = 'LockedObjectBadges';

    this.editGrid = new EditGridOverlay(this.editorSettings.gridSize);
    this.playerSpawnAvatar = new PlayerSpawnAvatar();
    this.playerSpawnEntity = this.playerSpawnAvatar.createEditableEntity();

    // Fingertip & ray hover highlight wireframe (crisp sky-blue outline)
    this.hoverHighlightGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1));
    this.hoverHighlightMat = new THREE.LineBasicMaterial({
      color: 0x60a5fa,
      transparent: true,
      opacity: 0.88,
      depthTest: true,
      depthWrite: false,
    });
    this.hoverHighlightBox = new THREE.LineSegments(
      this.hoverHighlightGeo,
      this.hoverHighlightMat
    );
    this.hoverHighlightBox.name = 'FingertipHoverHighlight';
    this.hoverHighlightBox.visible = false;
    this.hoverHighlightBox.xb = {pointerEvents: 'none'};
    this.hoverHighlightBox.renderOrder = 14;

    // Subtle 7mm contact indicator dot shown ONLY when a fingertip is inside a tight collider
    this.fingertipDotGeo = new THREE.SphereGeometry(0.0055, 14, 14);
    this.fingertipDotMat = new THREE.MeshBasicMaterial({
      color: 0x60a5fa,
      transparent: true,
      opacity: 0.9,
      depthTest: true,
    });
    this.fingertipDotLeft = new THREE.Mesh(
      this.fingertipDotGeo,
      this.fingertipDotMat
    );
    this.fingertipDotLeft.visible = false;
    this.fingertipDotLeft.xb = {pointerEvents: 'none'};
    this.fingertipDotLeft.renderOrder = 26;

    this.fingertipDotRight = new THREE.Mesh(
      this.fingertipDotGeo,
      this.fingertipDotMat
    );
    this.fingertipDotRight.visible = false;
    this.fingertipDotRight.xb = {pointerEvents: 'none'};
    this.fingertipDotRight.renderOrder = 26;

    this.currentApp = {
      id: BUILTIN_URL_APPS[0].id,
      title: BUILTIN_URL_APPS[0].title,
      url: BUILTIN_URL_APPS[0].url,
      baseUrl: window.location.origin + '/apps/default/',
      code: '',
      isLocal: false,
    };

    // Eyedropper aiming laser + sampled color orb
    this.eyedropperGroup.name = 'ColorEyedropperVisual';
    this.eyedropperGroup.visible = false;
    this.eyedropperGroup.xb = {pointerEvents: 'none'};
    this.eyedropperBeamGeo = new THREE.CylinderGeometry(0.0022, 0.0022, 1, 8);
    this.eyedropperBeamMat = new THREE.MeshBasicMaterial({
      color: 0x60a5fa,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    this.eyedropperBeam = new THREE.Mesh(
      this.eyedropperBeamGeo,
      this.eyedropperBeamMat
    );
    this.eyedropperBeam.xb = {pointerEvents: 'none'};
    this.eyedropperBeam.renderOrder = 24;

    this.eyedropperTipGeo = new THREE.SphereGeometry(0.015, 18, 18);
    this.eyedropperTipMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
    });
    this.eyedropperTip = new THREE.Mesh(
      this.eyedropperTipGeo,
      this.eyedropperTipMat
    );
    this.eyedropperTip.xb = {pointerEvents: 'none'};
    this.eyedropperTip.renderOrder = 25;
    this.eyedropperGroup.add(this.eyedropperBeam, this.eyedropperTip);

    this.colorPicker3D = new ColorPicker3D({
      enablePaletteAndEyedropper: true,
      onEditPaletteSwatch: (index, initialHex, anchorWorldPos) => {
        this.openPaletteSwatchEditor(index, initialHex, anchorWorldPos);
      },
      onStartEyedropper: (controller) => {
        this.startColorEyedropper(controller);
      },
      onEndEyedropper: (controller) => {
        if (this.activeEyedropperController === controller) {
          this.endColorEyedropper(true);
        }
      },
      onStartWheelRay: (controller) => {
        if (!this.activeColorController && this.colorPicker3D.isOpen) {
          this.ensureControllerHooks(controller);
          const ray = getControllerRay(controller, _ray);
          if (this.colorPicker3D.beginRayGrab(ray, ray.origin)) {
            this.activeColorController = controller;
          }
        }
      },
      onStartMoveRay: (controller) => {
        if (!this.activeColorMoveController && this.colorPicker3D.isOpen) {
          this.ensureControllerHooks(controller);
          const ray = getControllerRay(controller, _ray);
          if (this.colorPicker3D.beginWindowMoveRay(ray)) {
            this.activeColorMoveController = controller;
          }
        }
      },
    });
    this.paletteSwatchPicker3D = new ColorPicker3D({
      enablePaletteAndEyedropper: false,
      onStartWheelRay: (controller) => {
        if (
          !this.activePaletteColorController &&
          this.paletteSwatchPicker3D.isOpen
        ) {
          this.ensureControllerHooks(controller);
          const ray = getControllerRay(controller, _ray);
          if (this.paletteSwatchPicker3D.beginRayGrab(ray, ray.origin)) {
            this.activePaletteColorController = controller;
          }
        }
      },
      onStartMoveRay: (controller) => {
        if (
          !this.activePaletteColorMoveController &&
          this.paletteSwatchPicker3D.isOpen
        ) {
          this.ensureControllerHooks(controller);
          const ray = getControllerRay(controller, _ray);
          if (this.paletteSwatchPicker3D.beginWindowMoveRay(ray)) {
            this.activePaletteColorMoveController = controller;
          }
        }
      },
    });

    this.spatialKeyboard = new SpatialKeyboardCard({
      onConnectPhone: (triggerButton) =>
        this.openPhoneLinkWindow(this.spatialKeyboard, triggerButton, 'above'),
    });

    this.workspaceCard = new StudioWorkspaceCard({
      onPlay: (code) => {
        this.currentApp.code = code;
        void this.setMode('play');
      },
      onApplyCode: (code) => void this.applyEditedCode(code, 'Code Edit'),
      onLoadUrl: (url) => void this.loadFromUrl(url),
      onCreateFromBlueprint: (blueprintId) =>
        void this.createFromBlueprint(blueprintId),
      onSaveLocal: (code) => this.saveCurrentAsLocal(code),
      onReload: () => void this.reloadCurrentApp(),
      onToggleFileManager: () => this.toggleFileManagerWindow(),
      onToggleGitHub: () => this.toggleGitHubWindow(),
      onTogglePhoneLink: (triggerButton) =>
        this.togglePhoneLinkWindow(this.workspaceCard, triggerButton, 'left'),
      onExportZip: () => void this.exportCurrentProjectZip(),
      onToggleSettings: () => this.toggleSettingsWindow(),
      onCodeFontSizeChange: (px) => this.handleCodeFontSizeChange(px),
      onExitXR: () => void this.exitXRSession(),
    });

    this.assetImporter = new OnDeviceAssetImporter(this.fileStore, {
      getTargetFolder: () => this.fileManagerCard.activeFolderPath,
      onFilesImported: (entries) => {
        if (entries.length === 0) return;
        if (this.mode === 'edit') {
          this.ensureAttached(this.fileManagerCard, this.uiStage);
          if (!this.fileManagerCard.visible) {
            this.fileManagerCard.openNear(this.workspaceCard);
          }
        }
        const summary =
          entries.length === 1
            ? `Imported ${entries[0].name}. Tap it in Project Files to open or place.`
            : `Imported ${entries.length} assets into Project Files.`;
        this.workspaceCard.setStatus(summary);
      },
      onStatus: (message, isError) => {
        this.fileManagerCard.setStatus(message, isError);
        if (isError) {
          this.workspaceCard.setStatus(message, true);
        }
      },
    });

    this.fileManagerCard = new FileManagerWindowCard(this.fileStore, {
      onOpenCodeFile: (file, anchorWorldPoint) =>
        this.openStandaloneCodeFile(file, anchorWorldPoint),
      onAddAssetToScene: (file) => void this.insertAssetIntoCurrentApp(file),
      onImportFromDevice: (folderPath) =>
        void this.assetImporter.openDeviceFilePicker(folderPath),
      onImportFromClipboard: async (folderPath) => {
        await this.assetImporter.importFromClipboard(folderPath);
      },
      onRowDragStart: (controller, item, onQuickClick) =>
        this.startFileRowDragFromHandle(controller, item, onQuickClick),
      onRowDragEnd: (controller) => {
        if (this.activeFileDrag?.controller === controller) {
          this.finishActiveFileDrag();
        }
      },
      onClose: () => this.fileManagerCard.close(),
    });

    this.codeFileWindowCard = new CodeFileWindowCard({
      onSaveFile: (fileId, nextCode) => {
        void this.saveStandaloneCodeFile(fileId, nextCode);
      },
      onCodeFontSizeChange: (px) => this.handleCodeFontSizeChange(px),
      onClose: () => this.codeFileWindowCard.close(),
    });

    this.githubWindowCard = new GitHubWindowCard({
      getProjectState: () => {
        const mainEntry = this.fileStore
          .getProjectFiles()
          .find((f) => f.isMain);
        return {
          title: this.currentApp.title || 'Untitled',
          mainFileName: mainEntry?.name || 'main.js',
          mainCode: this.workspaceCard.getCode(),
        };
      },
      getFileStore: () => this.fileStore,
      onProjectOpened: (project) => this.loadGitHubProject(project),
      onClose: () => this.githubWindowCard.close(),
    });

    this.phoneHost = new PhoneHostSession({
      getAppTitle: () => this.currentApp.title || 'XR Blocks Spatial Studio',
      onStateChange: (state) => {
        this.phoneLinkWindowCard.updateConnectionState(state);
        const connected = state.phase === 'connected';
        this.workspaceCard.setPhoneConnected(connected);
        this.spatialKeyboard.setPhoneConnected(connected);
        if (connected) {
          this.spatialKeyboard.hide();
          this.workspaceCard.setStatus(
            `Keyboard connected (${state.deviceLabel || 'Phone'}) — ready to type.`
          );
          this.pushTargetToPhone(textInputBridge.currentTarget);
        }
      },
      onText: (text) => {
        textInputBridge.sendRemoteText(text);
      },
      onKey: (key, modifiers) => {
        textInputBridge.sendRemoteKey(key, modifiers);
      },
      onConnected: () => {
        this.pushTargetToPhone(textInputBridge.currentTarget);
      },
    });

    this.phoneLinkWindowCard = new PhoneLinkWindowCard({
      onNewCode: () => {
        this.phoneHostStarted = true;
        void this.phoneHost.regenerateCode();
      },
      onDisconnect: () => {
        this.phoneHost.disconnectPhone();
        this.workspaceCard.setPhoneConnected(false);
        this.spatialKeyboard.setPhoneConnected(false);
        this.workspaceCard.setStatus('Phone disconnected.');
      },
      onClose: () => this.phoneLinkWindowCard.close(),
    });

    this.hierarchyPopupCard = new HierarchyPopupCard({
      onSelectNode: (entity) => {
        if (!this.isEntityLocked(entity)) {
          this.selectEntity(entity);
        }
      },
      onToggleFavorite: (rootEntity, node) => {
        this.toggleFavorite(rootEntity, node);
      },
      onClose: () => {
        this.hierarchyPopupCard.close();
      },
    });

    this.propertiesTriggerCard = new PropertiesTriggerCard({
      onToggleProperties: () => this.togglePropertiesWindow(),
      onLockObject: () => this.lockSelectedEntity(),
    });

    this.propertiesWindowCard = new PropertiesWindowCard({
      onTransformChanged: (entity) => {
        this.gizmo.syncTransforms(true);
        this.sceneIcons.syncAll();
        this.commitEntityTransformToCode(entity);
      },
      onResetTransform: (entity) => {
        this.resetEntityTransform(entity);
      },
      onPropertyChanged: (entity, propertyPath, jsValueExpression) => {
        this.commitEntityPropertyToCode(entity, propertyPath, jsValueExpression);
      },
      onTransferPausedVariable: (req) =>
        this.transferPausedVariableToProject(req),
      onOpenColorPicker: (req) => {
        this.paletteSwatchPicker3D.close();
        this.ensureAttached(this.colorPicker3D, this.uiStage);
        this.colorPicker3D.open(
          {
            label: req.label,
            initialHex: req.initialHex,
            onLiveChange: req.onLiveChange,
            onCommit: req.onCommit,
          },
          req.anchorWorldPos
        );
        this.refreshHandOccluderTargets();
      },
      onValueScrubStart: (controller, scrubber) => {
        this.startValueScrubFromField(controller, scrubber);
      },
      onClose: () => {
        this.closeColorPickers();
        this.propertiesWindowCard.close();
        this.propertiesTriggerCard.setWindowOpen(false);
      },
    });

    this.playConsoleCard = new PlayConsoleWindowCard({
      onClear: () => this.sandbox.clearConsole(),
      onClose: () => this.playConsoleCard.close(),
    });

    this.settingsWindowCard = new StudioSettingsWindowCard(
      this.editorSettings,
      {
        onSettingsChanged: (next) => this.applyEditorSettings(next),
        onResetPlayerSpawn: () => {
          this.playerSpawnAvatar.resetPose();
          this.playerSpawnAvatar.updateMatrixWorld(true);
          if (this.selectedEntity?.id === PLAYER_SPAWN_ENTITY_ID) {
            this.gizmo.syncTransforms(true);
            this.propertiesWindowCard.refreshTransformValues(true);
          }
          if (this.mode === 'edit') {
            this.recordTimelineState(
              this.currentApp.code,
              'Reset Player Spawn',
              true
            );
          }
          const cam = xb.core.renderer?.xr?.isPresenting
            ? xb.core.renderer.xr.getCamera()
            : (xb.core.camera ?? null);
          this.updatePlayerSpawnVisibility(cam);
          this.workspaceCard.setStatus('Player Spawn reset to origin (0, 0, 0).');
        },
        onClose: () => this.settingsWindowCard.close(),
      }
    );

    this.wristMenu = new WristMenuRig({
      onPlay: () => {
        this.currentApp.code = this.workspaceCard.getCode();
        void this.setMode('play');
      },
      onCycleMovementMode: () => this.cycleMovementMode(),
      onToggleGridSnap: () => this.toggleGridSnap(),
      onTimelineStep: (delta) => this.stepTimeline(delta),
      onTogglePause: () => this.togglePlayPause(),
      onEndPlayMode: () => void this.setMode('edit'),
    });

    this.playModeHud = new PlayModeHud({
      onTogglePause: () => this.togglePlayPause(),
      onExitPlayMode: () => void this.setMode('edit'),
    });

    // Separate 3D world stage (scaled/panned/yaw-rotated in Free Form mode)
    // from uiStage (floating Studio panels translate/yaw with world but NEVER scale!)
    this.playerSpawnAvatar.setSpawnVisible(false);
    this.worldStage.add(
      this.sandbox.appContainer,
      this.editGrid,
      this.playerSpawnAvatar
    );
    this.uiStage.add(this.workspaceCard);

    this.sceneIcons.setWorldStage(this.worldStage);
    this.applyEditorSettings(this.editorSettings);
    this.applyMovementMode(this.movementMode, false);

    this.refreshHandOccluderTargets();
    this.handOccluder.setTrackedSceneRoot(this.sandbox.appContainer);
    this.handOccluder.setTrackedExtraObjects([
      this.gizmo,
      this.colorPicker3D,
      this.paletteSwatchPicker3D,
      this.wristMenu,
      this.playerSpawnAvatar,
    ]);

    this.add(
      this.worldStage,
      this.uiStage,
      this.propertiesWindowCard.renderOverlayGroup,
      this.workspaceCard.renderOverlayGroup,
      this.codeFileWindowCard.renderOverlayGroup,
      this.sceneIcons,
      this.gizmo,
      this.hoverHighlightBox,
      this.fingertipDotLeft,
      this.fingertipDotRight,
      this.eyedropperGroup,
      this.fileManagerCard.dragPreviewMesh,
      this.lockedBadgeGroup,
      this.freeMove,
      this.fovHud,
      this.wristMenu,
      this.fingerUI,
      this.handOccluder,
      this.playModeHud.desktopOverlay
    );
  }

  private ensureAttached(obj: THREE.Object3D, parent: THREE.Object3D): void {
    if (obj.parent !== parent) {
      parent.add(obj);
    }
  }

  /**
   * Disconnects hidden UICards and 3D color pickers from the scene graph so
   * XR Blocks sets `record.connected = false` and completely skips UIKit
   * layout/reconciliation/backface-visibility traversals and raycast checks
   * for closed windows while keeping them cached for instant reopen!
   */
  private syncDetachedWindowMounts(): void {
    const syncMount = (obj: THREE.Object3D, parent: THREE.Object3D) => {
      if (obj.visible) {
        if (obj.parent !== parent) parent.add(obj);
      } else if (obj.parent) {
        obj.removeFromParent();
      }
    };

    syncMount(this.workspaceCard, this.uiStage);
    syncMount(this.fileManagerCard, this.uiStage);
    syncMount(this.codeFileWindowCard, this.uiStage);
    syncMount(this.githubWindowCard, this.uiStage);
    syncMount(this.phoneLinkWindowCard, this.uiStage);
    syncMount(this.hierarchyPopupCard, this.uiStage);
    syncMount(this.propertiesWindowCard, this.uiStage);
    syncMount(this.playConsoleCard, this.uiStage);
    syncMount(this.settingsWindowCard, this.uiStage);
    syncMount(this.spatialKeyboard, this.uiStage);
    syncMount(this.colorPicker3D, this.uiStage);
    syncMount(this.paletteSwatchPicker3D, this.uiStage);
    syncMount(this.propertiesTriggerCard, this);
  }

  private get isLiveEditingActive(): boolean {
    return (
      this.mode === 'edit' || (this.mode === 'play' && this.sandbox.isPaused)
    );
  }

  private closeColorPickers(): void {
    this.endColorEyedropper(false);
    this.paletteSwatchPicker3D.close();
    this.colorPicker3D.close();
  }

  private openPaletteSwatchEditor(
    index: number,
    initialHex: number,
    anchorWorldPos: THREE.Vector3
  ): void {
    this.ensureAttached(this.paletteSwatchPicker3D, this.uiStage);
    this.paletteSwatchPicker3D.open(
      {
        label: `Palette #${index + 1}`,
        initialHex,
        onLiveChange: (hex) => {
          this.colorPicker3D.updatePaletteSwatch(index, hex, false);
          this.colorPicker3D.setColorHex(hex, false);
        },
        onCommit: (hex) => {
          this.colorPicker3D.updatePaletteSwatch(index, hex, true);
          this.colorPicker3D.setColorHex(hex, true);
        },
      },
      anchorWorldPos,
      0.34,
      0.04
    );
    this.refreshHandOccluderTargets();
  }

  private startColorEyedropper(controller: xb.Controller): void {
    if (!this.colorPicker3D.isOpen) return;
    this.ensureControllerHooks(controller);
    this.activeEyedropperController = controller;
    this.eyedropperStartedAtMs = performance.now();
    this.eyedropperInitialHex = this.colorPicker3D.getCurrentColorHex();
    this.eyedropperLastHex = null;
    this.colorPicker3D.setEyedropperActive(true, 'Drag onto any object & release');
    const ray = getControllerRay(controller, _ray);
    this.updateColorEyedropper(ray);
  }

  private isObjectEffectivelyVisible(obj: THREE.Object3D): boolean {
    let cursor: THREE.Object3D | null = obj;
    while (cursor) {
      if (!cursor.visible) return false;
      cursor = cursor.parent;
    }
    return true;
  }

  private updateColorEyedropper(ray: THREE.Ray): void {
    if (!this.activeEyedropperController || !this.colorPicker3D.isOpen) {
      this.eyedropperGroup.visible = false;
      return;
    }

    this.worldStage.updateMatrixWorld(true);
    _eyedropperRaycaster.ray.copy(ray);
    _eyedropperRaycaster.far = 14;

    let hitPoint: THREE.Vector3 | null = null;
    let sampledHex: number | null = null;

    // 1. Sample from visible scene meshes inside sandbox.appContainer
    const meshHits = _eyedropperRaycaster.intersectObject(
      this.sandbox.appContainer,
      true
    );
    for (const h of meshHits) {
      if (!this.isObjectEffectivelyVisible(h.object)) continue;
      const hex = this.extractHitColorHex(h);
      if (hex !== null) {
        hitPoint = h.point;
        sampledHex = hex;
        break;
      }
    }

    // 2. Fallback: sample from scene light/empty icon proxies
    if (sampledHex === null) {
      const iconId = this.sceneIcons.raycastIcon(ray);
      if (iconId) {
        const ent = this.entities.find((e) => e.id === iconId);
        if (ent) {
          if ((ent.object as THREE.Light).isLight) {
            sampledHex = (ent.object as THREE.Light).color.getHex();
          } else {
            sampledHex = this.extractObjectColorHex(ent.object);
          }
          if (sampledHex !== null) {
            hitPoint = ent.object.getWorldPosition(new THREE.Vector3());
          }
        }
      }
    }

    // 3. Fallback: sample from visible gizmo handles or other non-picker meshes
    if (sampledHex === null && this.gizmo.visible) {
      const gizmoHits = _eyedropperRaycaster.intersectObject(this.gizmo, true);
      for (const h of gizmoHits) {
        if (!this.isObjectEffectivelyVisible(h.object)) continue;
        const hex = this.extractHitColorHex(h);
        if (hex !== null) {
          hitPoint = h.point;
          sampledHex = hex;
          break;
        }
      }
    }

    const endPt = hitPoint
      ? hitPoint
      : _hit.copy(ray.origin).addScaledVector(ray.direction, 1.8);

    const beamLen = Math.max(0.02, ray.origin.distanceTo(endPt));
    _eyedropperMid.copy(ray.origin).add(endPt).multiplyScalar(0.5);
    _eyedropperDir.subVectors(endPt, ray.origin).normalize();
    _eyedropperQuat.setFromUnitVectors(_eyedropperUp, _eyedropperDir);

    this.eyedropperBeam.position.copy(_eyedropperMid);
    this.eyedropperBeam.quaternion.copy(_eyedropperQuat);
    this.eyedropperBeam.scale.set(1, beamLen, 1);

    this.eyedropperTip.position.copy(endPt);
    if (sampledHex !== null) {
      this.eyedropperLastHex = sampledHex;
      this.eyedropperTipMat.color.setHex(sampledHex);
      this.eyedropperBeamMat.color.setHex(sampledHex);
      this.colorPicker3D.setColorHex(sampledHex, false);
      const hexLabel = `#${(sampledHex & 0xffffff).toString(16).padStart(6, '0')}`;
      this.colorPicker3D.setEyedropperActive(
        true,
        `Sampled ${hexLabel} - Release to apply`
      );
    } else {
      if (this.eyedropperLastHex !== null) {
        this.eyedropperLastHex = null;
        this.colorPicker3D.setColorHex(this.eyedropperInitialHex, false);
      }
      this.eyedropperTipMat.color.setHex(0xe2e8f0);
      this.eyedropperBeamMat.color.setHex(0x60a5fa);
      this.colorPicker3D.setEyedropperActive(
        true,
        'Drag onto any object & release'
      );
    }
    this.eyedropperGroup.visible = true;
  }

  private endColorEyedropper(commit: boolean): void {
    if (!this.activeEyedropperController) return;
    this.activeEyedropperController = null;
    this.eyedropperGroup.visible = false;
    this.colorPicker3D.setEyedropperActive(false);
    const picked = this.eyedropperLastHex;
    this.eyedropperLastHex = null;
    if (this.colorPicker3D.isOpen) {
      if (commit && picked !== null) {
        this.colorPicker3D.setColorHex(picked, true);
      } else {
        this.colorPicker3D.setColorHex(this.eyedropperInitialHex, false);
      }
    }
  }

  private sampleTexturePixelAtUv(
    texture: THREE.Texture,
    uv: THREE.Vector2
  ): THREE.Color | null {
    const img = texture.image as
      | (CanvasImageSource & {
          width?: number;
          height?: number;
          videoWidth?: number;
          videoHeight?: number;
          naturalWidth?: number;
          naturalHeight?: number;
        })
      | undefined;
    if (!img) return null;
    const w = img.naturalWidth || img.videoWidth || img.width || 0;
    const h = img.naturalHeight || img.videoHeight || img.height || 0;
    if (w <= 0 || h <= 0) return null;

    if (!this.eyedropperSampleCanvas) {
      this.eyedropperSampleCanvas = document.createElement('canvas');
      this.eyedropperSampleCanvas.width = 1;
      this.eyedropperSampleCanvas.height = 1;
      this.eyedropperSampleCtx = this.eyedropperSampleCanvas.getContext('2d', {
        willReadFrequently: true,
      });
    }
    const ctx = this.eyedropperSampleCtx;
    if (!ctx) return null;

    const u = ((uv.x % 1) + 1) % 1;
    const vRaw = ((uv.y % 1) + 1) % 1;
    const v = texture.flipY ? 1 - vRaw : vRaw;
    const sx = Math.min(w - 1, Math.max(0, Math.floor(u * w)));
    const sy = Math.min(h - 1, Math.max(0, Math.floor(v * h)));

    try {
      ctx.clearRect(0, 0, 1, 1);
      ctx.drawImage(img, sx, sy, 1, 1, 0, 0, 1, 1);
      const data = ctx.getImageData(0, 0, 1, 1).data;
      if (data[3] < 8) return null;
      return new THREE.Color(data[0] / 255, data[1] / 255, data[2] / 255);
    } catch {
      return null;
    }
  }

  private extractHitColorHex(hit: THREE.Intersection): number | null {
    const mesh = hit.object as THREE.Mesh;
    if (!mesh.isMesh) {
      return this.extractObjectColorHex(hit.object);
    }
    const matIndex = hit.face?.materialIndex ?? 0;
    const rawMat = Array.isArray(mesh.material)
      ? (mesh.material[matIndex] ?? mesh.material[0])
      : mesh.material;
    if (!rawMat || !rawMat.visible || rawMat.colorWrite === false) return null;
    const matAny = rawMat as unknown as {
      transparent?: boolean;
      opacity?: number;
      color?: THREE.Color;
      emissive?: THREE.Color;
      map?: THREE.Texture | null;
      vertexColors?: boolean;
    };
    if (matAny.transparent && typeof matAny.opacity === 'number' && matAny.opacity <= 0.02) {
      return null;
    }

    const baseColor = new THREE.Color(1, 1, 1);
    let hasSample = false;

    if (matAny.map && hit.uv) {
      const texCol = this.sampleTexturePixelAtUv(matAny.map, hit.uv);
      if (texCol) {
        baseColor.copy(texCol);
        hasSample = true;
      }
    }

    if (matAny.color instanceof THREE.Color) {
      if (hasSample) {
        baseColor.multiply(matAny.color);
      } else {
        baseColor.copy(matAny.color);
        hasSample = true;
      }
    }

    if (matAny.vertexColors && hit.face && mesh.geometry?.attributes?.color) {
      const colAttr = mesh.geometry.attributes.color;
      const vIdx = hit.face.a;
      if (vIdx >= 0 && vIdx < colAttr.count) {
        const vCol = new THREE.Color(
          colAttr.getX(vIdx),
          colAttr.getY(vIdx),
          colAttr.getZ(vIdx)
        );
        if (hasSample) baseColor.multiply(vCol);
        else {
          baseColor.copy(vCol);
          hasSample = true;
        }
      }
    }

    if (hasSample) {
      return baseColor.getHex();
    }

    if (matAny.emissive instanceof THREE.Color) {
      return matAny.emissive.getHex();
    }
    return null;
  }

  private extractObjectColorHex(obj: THREE.Object3D): number | null {
    const mesh = obj as THREE.Mesh;
    const rawMat = mesh.isMesh
      ? Array.isArray(mesh.material)
        ? mesh.material[0]
        : mesh.material
      : null;
    if (rawMat) {
      const matAny = rawMat as unknown as {
        transparent?: boolean;
        opacity?: number;
        color?: THREE.Color;
        emissive?: THREE.Color;
      };
      if (matAny.transparent && typeof matAny.opacity === 'number' && matAny.opacity <= 0.02) {
        return null;
      }
      if (matAny.color instanceof THREE.Color) {
        return matAny.color.getHex();
      }
      if (matAny.emissive instanceof THREE.Color) {
        return matAny.emissive.getHex();
      }
    }
    if ((obj as THREE.Light).isLight) {
      return (obj as THREE.Light).color.getHex();
    }
    return null;
  }

  private refreshHandOccluderTargets(): void {
    const trackedCards: xb.UICard[] = [
      this.workspaceCard,
      this.fileManagerCard,
      this.codeFileWindowCard,
      this.githubWindowCard,
      this.phoneLinkWindowCard,
      this.hierarchyPopupCard,
      this.propertiesTriggerCard,
      this.propertiesWindowCard,
      this.playConsoleCard,
      this.settingsWindowCard,
      this.spatialKeyboard,
      ...Array.from(this.lockedBadges.values()),
    ];
    this.handOccluder.setTrackedWindows(trackedCards);
    this.fingerUI.setTrackedCards(trackedCards);
  }

  private isAnyTextFocused(): boolean {
    return (
      textInputBridge.isFocused ||
      this.workspaceCard.isCodeFocused ||
      this.codeFileWindowCard.isCodeFocused ||
      isDomTextInputFocused()
    );
  }

  init(): void {
    applyStudioTheme();
    this.setupStudioEnvironmentLight();
    this.installRenderProfilerHook();
    this.disableRedundantXRBlocksDirectTouch();
    this.installDirectZoneRaySuppressor();
    void this.fileStore.loadPersistedFiles();

    this.unsubSandboxConsole = this.sandbox.subscribeConsole((entries) => {
      if (this.playConsoleCard.visible) {
        this.playConsoleCard.syncLogs(entries);
      }
    });

    textInputBridge.setListener({
      onActiveTargetChanged: (target) => {
        if (target) {
          if (this.phoneHost.isConnected) {
            this.spatialKeyboard.hide();
          } else {
            this.ensureAttached(this.spatialKeyboard, this.uiStage);
            this.spatialKeyboard.showForAnchor(target.ownerCard);
          }
        } else {
          this.spatialKeyboard.hide();
        }
        this.pushTargetToPhone(target);
      },
      onPhysicalKeyboardUsed: () => {
        this.spatialKeyboard.notifyHardwareKeyboardActive();
      },
    });

    this.wheelListener = (e: WheelEvent) => {
      if (!this.isLiveEditingActive || this.isAnyTextFocused()) {
        return;
      }
      if (this.singleDragSession?.dragging) {
        e.preventDefault();
        this.singleDragSession.startRayDistance = THREE.MathUtils.clamp(
          this.singleDragSession.startRayDistance - e.deltaY * 0.0012,
          0.25,
          6.0
        );
        this.updateSingleDragSession();
        return;
      }
      if (!this.selectedEntity) return;
      if (e.shiftKey) {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.07 : 0.93;
        this.nudgeScale(factor);
      }
    };
    window.addEventListener('wheel', this.wheelListener, {passive: false});
  }

  private setupStudioEnvironmentLight(): void {
    const renderer = xb.core.renderer;
    const scene = xb.core.scene;
    if (!(renderer instanceof THREE.WebGLRenderer) || !scene || this.envRT) {
      return;
    }
    try {
      const pmrem = new THREE.PMREMGenerator(renderer);
      const roomEnv = new RoomEnvironment();
      this.envRT = pmrem.fromScene(roomEnv, 0.04);
      scene.environment = this.envRT.texture;
      roomEnv.dispose();
      pmrem.dispose();
    } catch (err) {
      console.warn('Could not initialize RoomEnvironment IBL:', err);
    }
  }

  /**
   * Lightweight zero-allocation hook around WebGLRenderer.render() so the
   * face-locked profiler HUD displays exact APP vs XR-Blocks vs WebGL ms
   * and per-frame draw calls on standalone headsets.
   */
  private installRenderProfilerHook(): void {
    const renderer = xb.core.renderer;
    if (!(renderer instanceof THREE.WebGLRenderer) || this.origRendererRender) {
      return;
    }
    const origRender = renderer.render.bind(renderer);
    this.origRendererRender = renderer.render;
    renderer.render = (scene: THREE.Object3D, camera: THREE.Camera) => {
      const beforeRenderMs = performance.now();
      const xbMs =
        this.perfAppEndMs > 0
          ? Math.max(0, beforeRenderMs - this.perfAppEndMs)
          : 0;
      this.perfAppEndMs = 0;
      origRender(scene, camera);
      const afterRenderMs = performance.now();
      this.perfLastXbMs = xbMs;
      this.perfLastGlMs = Math.max(0, afterRenderMs - beforeRenderMs);
      this.perfLastDrawCalls = renderer.info.render.calls;
    };
  }

  /**
   * Direct finger UI touch is handled exclusively by `DirectFingerUIInteractor`
   * (zero-allocation, exact depth hysteresis) and direct 3D object grabbing is
   * handled via `XRHandOccluder.samplePinchStates()`. Clearing XR Blocks' own
   * `directTouchInputs` stops `HitRegistry.intersectionsAt()` from allocating
   * `Box3`/`Vector3` and computing `touchBounds()` on every UIKit node x 2 hands
   * every frame inside `XB` (major FPS & micro-stutter win!).
   */
  private disableRedundantXRBlocksDirectTouch(): void {
    const inputAny = xb.core.input as unknown as {
      updateDirectTouchInputs?: () => void;
      directTouchInputs?: unknown[];
    };
    if (inputAny && typeof inputAny.updateDirectTouchInputs === 'function') {
      inputAny.updateDirectTouchInputs = () => {
        if (inputAny.directTouchInputs) {
          inputAny.directTouchInputs.length = 0;
        }
      };
    }
  }

  /**
   * Suppresses a hand's projected ray interactor (and hides its reticle)
   * whenever that physical hand is inside a direct interaction zone (UI card,
   * wrist menu, color picker, gizmo handle, or 3D object) or holding a direct
   * hand grab—so grabbing an object with your physical hand can NEVER also
   * grab a UI panel behind it!
   */
  private installDirectZoneRaySuppressor(): void {
    type RaySourceLike = {
      controller?: xb.Controller;
      sourceType?: string;
    };
    const inputAny = xb.core.input as unknown as {
      getFrame?: () => {
        raySources?: readonly RaySourceLike[];
        [key: string]: unknown;
      };
    };
    if (
      !inputAny ||
      typeof inputAny.getFrame !== 'function' ||
      this.origInputGetFrame
    ) {
      return;
    }
    const origGetFrame = inputAny.getFrame.bind(inputAny);
    this.origInputGetFrame = inputAny.getFrame;
    inputAny.getFrame = () => {
      const frame = origGetFrame();
      if (
        frame &&
        Array.isArray(frame.raySources) &&
        this.directZoneSuppressedHands.size > 0
      ) {
        const filtered = this.filteredRaySources;
        filtered.length = 0;
        let removedAny = false;
        for (let i = 0; i < frame.raySources.length; i++) {
          const entry = frame.raySources[i];
          const ctrl =
            entry && typeof entry === 'object' && 'controller' in entry
              ? entry.controller
              : (entry as unknown as xb.Controller | undefined);
          const side = getControllerHandSide(ctrl, this.handOccluder);
          const suppress =
            ctrl !== undefined &&
            side !== null &&
            this.directZoneSuppressedHands.has(side) &&
            !this.isControllerHoldingRayDrag(ctrl);
          if (suppress) {
            removedAny = true;
            const reticle = (ctrl as unknown as {reticle?: THREE.Object3D})
              .reticle;
            if (reticle) reticle.visible = false;
          } else {
            filtered.push(entry);
          }
        }
        if (removedAny) {
          return {...frame, raySources: filtered};
        }
      }
      return frame;
    };
  }

  private isControllerHoldingRayDrag(controller: xb.Controller): boolean {
    return (
      this.activeGizmoController === controller ||
      this.activeColorController === controller ||
      this.activeColorMoveController === controller ||
      this.activePaletteColorController === controller ||
      this.activePaletteColorMoveController === controller ||
      this.activeEyedropperController === controller ||
      this.activeValueScrub?.controller === controller ||
      this.activeFileDrag?.controller === controller ||
      this.singleDragSession?.controller === controller ||
      this.twoHandSession?.controllerA === controller ||
      this.twoHandSession?.controllerB === controller ||
      this.freeMove.aimController === controller ||
      this.worldTwoHand?.controllerA === controller ||
      this.worldTwoHand?.controllerB === controller
    );
  }

  private updateDirectZoneRaySuppression(
    wristTouched: boolean,
    fingerTouch: DirectFingerTouchResult
  ): void {
    this.directZoneSuppressedHands.clear();

    const suppressLeft =
      fingerTouch.leftHovering ||
      fingerTouch.leftTouching ||
      Boolean(this.directGrabs.left) ||
      Boolean(this.directTwoHand) ||
      this.directHoverSides.has('left');

    const suppressRight =
      fingerTouch.rightHovering ||
      fingerTouch.rightTouching ||
      wristTouched ||
      this.wristMenu.isDialActive ||
      Boolean(this.directGrabs.right) ||
      Boolean(this.directTwoHand) ||
      this.directHoverSides.has('right');

    if (suppressLeft) this.directZoneSuppressedHands.add('left');
    if (suppressRight) this.directZoneSuppressedHands.add('right');

    const controllers = xb.core.input?.controllers as
      | xb.Controller[]
      | undefined;
    if (controllers && this.directZoneSuppressedHands.size > 0) {
      for (const ctrl of controllers) {
        const side = getControllerHandSide(ctrl, this.handOccluder);
        if (
          side &&
          this.directZoneSuppressedHands.has(side) &&
          !this.isControllerHoldingRayDrag(ctrl)
        ) {
          const reticle = (ctrl as unknown as {reticle?: THREE.Object3D})
            .reticle;
          if (reticle) reticle.visible = false;
        }
      }
    }
  }

  async bootInitialApp(): Promise<void> {
    await this.loadFromUrl(BUILTIN_URL_APPS[0].url);
  }

  update(): void {
    const frameStartMs = performance.now();

    // Drain & coalesce all queued hardware keyboard events once per frame inside rAF
    textInputBridge.flushQueuedEvents();

    // Detach any closed UICards/pickers so XR Blocks skips hidden UIKit layouts
    this.syncDetachedWindowMounts();

    // Ensure native WebXR selectstart/selectend listeners exist on every controller
    this.syncNativeControllerHooks();
    // Guarantee zero stuck grabs if a controller is no longer pinching!
    this.enforcePinchReleaseWatchdog();

    const activeCam = xb.core.renderer?.xr?.isPresenting
      ? xb.core.renderer.xr.getCamera()
      : (xb.core.camera ?? null);

    // Inner wrist physical band updates in Edit, Focus, and Play Mode (index-finger-only!)
    const leftHand = this.handOccluder.getHandPinchState('left');
    const rightHand = this.handOccluder.getHandPinchState('right');
    const wristTouched = this.wristMenu.updateFromHands(
      leftHand,
      rightHand,
      activeCam
    );

    // Gate floating panels so ONLY panels the user is directly looking at
    // (or actively interacting with) accept rays / finger touches — background
    // panels never steal attention or block navigation!
    this.updatePanelGazeGating(activeCam);

    const isActivelyDragging = Boolean(
      this.activeGizmoController ||
        this.singleDragSession?.dragging ||
        this.twoHandSession ||
        this.worldTwoHand ||
        this.directTwoHand ||
        this.directGrabs.left?.dragging ||
        this.directGrabs.right?.dragging
    );

    // Direct physical index-finger UI interaction across ALL visible spatial cards
    // (suppressed while dragging a 3D gizmo/object so fingertips never pay card-projection cost)
    const fingerSuppressed =
      isActivelyDragging || wristTouched || this.wristMenu.isDialActive;
    const fingerTouch = this.fingerUI.updateFromHands(
      leftHand,
      rightHand,
      fingerSuppressed,
      isActivelyDragging
    );

    // Direct index-finger touch for zero-UIKit 3D Color Picker footers
    const cpFooter = this.colorPicker3D.updateDirectFingerFooterTouch(
      leftHand,
      rightHand,
      fingerSuppressed || !this.colorPicker3D.isGazeInteractable
    );
    const palFooter = this.paletteSwatchPicker3D.updateDirectFingerFooterTouch(
      leftHand,
      rightHand,
      fingerSuppressed || !this.paletteSwatchPicker3D.isGazeInteractable
    );
    if (cpFooter.leftHovering || palFooter.leftHovering) {
      fingerTouch.leftHovering = true;
    }
    if (cpFooter.rightHovering || palFooter.rightHovering) {
      fingerTouch.rightHovering = true;
    }
    if (cpFooter.leftTouching || palFooter.leftTouching) {
      fingerTouch.leftTouching = true;
    }
    if (cpFooter.rightTouching || palFooter.rightTouching) {
      fingerTouch.rightTouching = true;
    }

    // Auto-hide Player Spawn when user's perspective is inside it (and in Play/Player modes)
    this.updatePlayerSpawnVisibility(activeCam);

    // Subtle FOV-edge arrowheads: blue -> Player Spawn, orange -> selected object, white -> Main Menu
    // + face-locked FPS / APP / XB / GL diagnostic counter (visible in all modes)
    this.fovHud.updateIndicators(
      activeCam,
      this.playerSpawnAvatar.visible ? this.playerSpawnAvatar : null,
      this.selectedEntity?.object ?? null,
      this.workspaceCard,
      this.isLiveEditingActive
    );

    // Fingertip hover feedback for direct Edit / Paused-Play Mode targets
    // Skip expensive scene-wide entity/bounding-box scans while hands are down
    // typing on a physical Bluetooth keyboard.
    const typingOnHardware =
      !this.spatialKeyboard.visible &&
      textInputBridge.isHardwareTypingRecently(350);
    if (isActivelyDragging || typingOnHardware) {
      this.directHoverSides.clear();
      this.hoverHighlightBox.visible = false;
      this.fingertipDotLeft.visible = false;
      this.fingertipDotRight.visible = false;
    } else {
      this.updateFingertipHoverFeedback(wristTouched, fingerTouch);
    }

    // Fast physical pinch edge-detection so a quick tap-pinch & release directly
    // on an object ALWAYS selects it even if WebXR's selectstart debounces it!
    this.updateDirectPhysicalPinchFallback(leftHand, rightHand, wristTouched, fingerTouch);

    // Suppress projected ray interactors whenever a physical hand is inside a
    // direct interaction zone (UI, wrist, color picker, gizmo, or 3D object)
    this.updateDirectZoneRaySuppression(wristTouched, fingerTouch);

    if (!this.isLiveEditingActive) {
      this.syncAllPanelOverlays();
      this.perfAppEndMs = performance.now();
      this.perfSample.appMs = this.perfAppEndMs - frameStartMs;
      this.perfSample.xbMs = this.perfLastXbMs;
      this.perfSample.glMs = this.perfLastGlMs;
      this.perfSample.drawCalls = this.perfLastDrawCalls;
      this.fovHud.recordFrameTiming(this.perfSample, this.perfAppEndMs);
      return;
    }

    // 0. Active Direct Fingertip Grabs
    this.updateActiveDirectGrabs();

    // 0b. Free Form Two-Hand Pan / Y-Yaw / Scale (UI NEVER scales!)
    if (this.worldTwoHand) {
      this.updateWorldTwoHand();
    }

    // 1. Active Properties numeric value scrub (pinch-hold & drag left/right)
    if (this.activeValueScrub) {
      const ray = getControllerRay(this.activeValueScrub.controller, _ray);
      this.updateActiveValueScrub(ray);
    }

    // 2. Active File Manager row drag-and-drop into folders
    if (this.activeFileDrag) {
      const ray = getControllerRay(this.activeFileDrag.controller, _ray);
      this.updateActiveFileDrag(ray);
    }

    // 3. Active Color Eyedropper drag-and-release beam sampling
    if (this.activeEyedropperController) {
      const aimRay = getControllerRay(this.activeEyedropperController, _ray);
      this.updateColorEyedropper(aimRay);
    }

    // 4. Ray-driven Secondary Palette Color Wheel OR Main 3D Color Picker
    if (this.activePaletteColorMoveController) {
      const ray = getControllerRay(this.activePaletteColorMoveController, _ray);
      this.paletteSwatchPicker3D.updateWindowMoveRay(ray);
    } else if (this.activePaletteColorController) {
      const ray = getControllerRay(this.activePaletteColorController, _ray);
      this.paletteSwatchPicker3D.updateRayGrab(ray, ray.origin);
    }

    if (this.activeColorMoveController) {
      const ray = getControllerRay(this.activeColorMoveController, _ray);
      this.colorPicker3D.updateWindowMoveRay(ray);
    } else if (this.activeColorController) {
      const ray = getControllerRay(this.activeColorController, _ray);
      this.colorPicker3D.updateRayGrab(ray, ray.origin);
    }

    // 5. Teleport Beam aiming (Edit Mode & Paused Play Mode + Teleport mode)
    if (
      this.isLiveEditingActive &&
      this.freeMove.isAiming &&
      this.freeMove.aimController
    ) {
      const ray = getControllerRay(this.freeMove.aimController, _ray);
      this.freeMove.updateAim(ray);
    }

    // 5b. Ray-driven Gizmo dragging
    if (this.activeGizmoController) {
      const ray = getControllerRay(this.activeGizmoController, _ray);
      if (this.gizmo.updateDrag(ray, ray.origin) && this.selectedEntity) {
        this.sceneIcons.syncAll();
        this.propertiesWindowCard.refreshTransformValues();
      }
    }

    // 6. Ray-driven Two-Hand Scale & Rotate (full 3-DOF frame pinned to ray grab points!)
    if (this.twoHandSession) {
      this.updateTwoHandSession();
    }

    // 7. Ray-driven Single-Hand Dragging & Long-Press Hierarchy
    if (this.singleDragSession) {
      const session = this.singleDragSession;
      if (session.dragging) {
        this.updateSingleDragSession();
      } else if (!session.longPressOpened) {
        const ray = getControllerRay(session.controller, _ray);
        const angleMoved = session.startRayDir.angleTo(ray.direction);
        const handMoved = ray.origin.distanceTo(session.startHandPos);
        let planeDist = 0;
        if (ray.intersectPlane(session.dragPlane, _hit)) {
          planeDist = _hit.distanceTo(session.startHitPoint);
        }

        const sf = session.scaleFactor;
        const distScale = THREE.MathUtils.clamp(
          session.startRayDistance,
          0.5,
          2.0
        );
        const dragHandThreshold = Math.max(0.006, DRAG_START_HAND_MOVE_M * sf);
        const dragPlaneThreshold = Math.max(
          0.007,
          DRAG_START_DISTANCE_M * sf * distScale
        );
        const dragAngleThreshold = Math.max(0.011, DRAG_START_ANGLE_RAD * sf);

        if (!session.longPressCancelled) {
          const lpHandThreshold = Math.max(
            0.004,
            LONG_PRESS_RAY_HAND_MOVE_M * sf
          );
          const lpPlaneThreshold = Math.max(
            0.005,
            LONG_PRESS_RAY_PLANE_MOVE_M * sf * distScale
          );
          const lpAngleThreshold = Math.max(
            0.009,
            LONG_PRESS_RAY_ANGLE_RAD * sf
          );
          if (
            this.isSecondHandPinchingOrActive(session.controller) ||
            handMoved > lpHandThreshold ||
            planeDist > lpPlaneThreshold ||
            angleMoved > lpAngleThreshold
          ) {
            session.longPressCancelled = true;
          }
        }

        if (
          handMoved > dragHandThreshold ||
          planeDist > dragPlaneThreshold ||
          angleMoved > dragAngleThreshold
        ) {
          session.longPressCancelled = true;
          session.dragging = true;
          this.selectEntity(session.targetEntity);
          this.gizmo.setSuppressed(true);
          this.updateSingleDragSession();
        } else if (
          !session.longPressCancelled &&
          !this.isSecondHandPinchingOrActive(session.controller) &&
          performance.now() - session.startTimeMs >= LONG_PRESS_DURATION_MS
        ) {
          session.longPressOpened = true;
          this.selectEntity(session.targetEntity);
          this.openHierarchyPopup(session.rootEntity, session.startHitPoint);
        }
      }
    }

    this.syncLockedBadges();
    this.syncAllPanelOverlays();

    if (this.selectedEntity && !isActivelyDragging) {
      this.gizmo.syncTransforms();
      this.propertiesTriggerCard.syncToTarget(
        this.selectedEntity.object,
        this.gizmo.getCurrentScale(),
        this.worldStage.scale.x
      );
    }

    this.perfAppEndMs = performance.now();
    this.perfSample.appMs = this.perfAppEndMs - frameStartMs;
    this.perfSample.xbMs = this.perfLastXbMs;
    this.perfSample.glMs = this.perfLastGlMs;
    this.perfSample.drawCalls = this.perfLastDrawCalls;
    this.fovHud.recordFrameTiming(this.perfSample, this.perfAppEndMs);
  }

  /**
   * Live visual hover highlighting for direct fingertips so fingertip targeting
   * has the exact same visual clarity as projected rays.
   */
  private updateFingertipHoverFeedback(
    wristTouched: boolean,
    fingerTouch: DirectFingerTouchResult
  ): void {
    this.directHoverSides.clear();
    let hoveredEntity: EditableEntity | null = null;
    let hoveredGizmoHandle: THREE.Mesh | null = null;
    let hoveredColorPicker = false;
    let hoveredColorMove = false;
    let hoveredPalettePicker = false;
    let hoveredPaletteMove = false;
    let appMatricesSynced = false;

    for (let s = 0; s < HAND_SIDES.length; s++) {
      const side = HAND_SIDES[s];
      const dot = side === 'left' ? this.fingertipDotLeft : this.fingertipDotRight;
      const hand = this.handOccluder.getHandPinchState(side);
      const hoveringUI =
        side === 'left'
          ? fingerTouch.leftHovering || fingerTouch.leftTouching
          : fingerTouch.rightHovering || fingerTouch.rightTouching;

      if (
        !this.isLiveEditingActive ||
        !hand.tracked ||
        !hand.hasFingertips ||
        hoveringUI ||
        this.directGrabs[side] ||
        this.directTwoHand ||
        (side === 'right' && (wristTouched || this.wristMenu.isDialActive))
      ) {
        dot.visible = false;
        continue;
      }

      const pt = hand.midpoint;
      let hitAnything = false;
      let contactPt = pt;

      if (
        this.paletteSwatchPicker3D.isOpen &&
        this.paletteSwatchPicker3D.isGazeInteractable &&
        this.paletteSwatchPicker3D.isPointNearGrabBar(pt)
      ) {
        hoveredPaletteMove = true;
        hitAnything = true;
      } else if (
        this.paletteSwatchPicker3D.isOpen &&
        this.paletteSwatchPicker3D.isGazeInteractable &&
        this.paletteSwatchPicker3D.isPointNearPicker(pt, 0.02)
      ) {
        hoveredPalettePicker = true;
        hitAnything = true;
      } else if (
        this.colorPicker3D.isOpen &&
        this.colorPicker3D.isGazeInteractable &&
        this.colorPicker3D.isPointNearGrabBar(pt)
      ) {
        hoveredColorMove = true;
        hitAnything = true;
      } else if (
        this.colorPicker3D.isOpen &&
        this.colorPicker3D.isGazeInteractable &&
        this.colorPicker3D.isPointNearPicker(pt, 0.02)
      ) {
        hoveredColorPicker = true;
        hitAnything = true;
      } else if (!this.gizmo.isDragging) {
        if (!appMatricesSynced) {
          this.worldStage.updateMatrixWorld(true);
          appMatricesSynced = true;
        }
        // If the pinch point is directly on/inside an object's body, prefer
        // grabbing the object instead of stealing a nearby gizmo handle on small objects!
        const directBodyHit = this.findUnlockedEntityAtFingertip(
          pt,
          FINGERTIP_OBJECT_INTERIOR_PAD_M
        );
        const handle = directBodyHit
          ? null
          : this.gizmo.findNearestHandle(pt, FINGERTIP_GIZMO_RADIUS_M);
        if (handle) {
          hoveredGizmoHandle = handle;
          hitAnything = true;
        } else if (directBodyHit) {
          hoveredEntity = directBodyHit;
          contactPt = pt;
          hitAnything = true;
        } else {
          const hit = this.findUnlockedEntityAtHand(hand);
          if (hit) {
            hoveredEntity = hit.entity;
            contactPt = hit.contactPt;
            hitAnything = true;
          }
        }
      }

      dot.visible = hitAnything;
      if (hitAnything) {
        this.directHoverSides.add(side);
        dot.position.copy(contactPt);
      }
    }

    if (hoveredPaletteMove) {
      this.paletteSwatchPicker3D.setGrabBarHovered(true);
    }
    if (hoveredPalettePicker) {
      this.paletteSwatchPicker3D.setHovered(true);
    }
    if (hoveredColorMove) {
      this.colorPicker3D.setGrabBarHovered(true);
    }
    if (hoveredColorPicker) {
      this.colorPicker3D.setHovered(true);
    }
    if (hoveredGizmoHandle && !this.gizmo.isDragging) {
      this.gizmo.setHoveredHandle(hoveredGizmoHandle);
    }

    if (hoveredEntity && !this.directTwoHand && !this.singleDragSession?.dragging) {
      this.syncHoverHighlightBox(hoveredEntity.object);
    } else {
      this.hoverHighlightBox.visible = false;
    }
  }

  private syncHoverHighlightBox(target: THREE.Object3D): void {
    target.updateWorldMatrix(true, true);
    _box.makeEmpty();
    if (!(target instanceof xb.UIElement)) {
      try {
        _box.setFromObject(target);
      } catch {
        _box.makeEmpty();
      }
    }
    if (_box.isEmpty()) {
      target.getWorldPosition(_boxCenter);
      this.hoverHighlightBox.position.copy(_boxCenter);
      this.hoverHighlightBox.quaternion.identity();
      this.hoverHighlightBox.scale.setScalar(0.1);
    } else {
      _box.getCenter(_boxCenter);
      _box.getSize(_boxSize);
      this.hoverHighlightBox.position.copy(_boxCenter);
      this.hoverHighlightBox.quaternion.identity();
      this.hoverHighlightBox.scale.set(
        Math.max(0.03, _boxSize.x + 0.018),
        Math.max(0.03, _boxSize.y + 0.018),
        Math.max(0.03, _boxSize.z + 0.018)
      );
    }
    this.hoverHighlightBox.visible = true;
  }

  private updateActiveDirectGrabs(): void {
    const now = performance.now();
    for (let s = 0; s < HAND_SIDES.length; s++) {
      const side = HAND_SIDES[s];
      const session = this.directGrabs[side];
      if (!session) continue;
      const hand = this.handOccluder.getHandPinchState(side);
      if (!hand.tracked || !hand.hasFingertips) {
        if (session.lostTrackSinceMs === 0) {
          session.lostTrackSinceMs = now;
        } else if (now - session.lostTrackSinceMs >= DIRECT_TRACKING_GRACE_MS) {
          this.endDirectGrabForSide(side);
        }
        continue;
      }
      session.lostTrackSinceMs = 0;
      this.updateDirectGrabForSide(side, hand, session);
    }

    if (this.directTwoHand) {
      const left = this.handOccluder.getHandPinchState('left');
      const right = this.handOccluder.getHandPinchState('right');
      if (left.tracked && right.tracked && left.hasFingertips && right.hasFingertips) {
        this.directTwoHand.lostTrackSinceMs = 0;
        this.updateDirectTwoHand(
          left.midpoint,
          right.midpoint,
          left.wristQuat,
          right.wristQuat
        );
      } else {
        if (this.directTwoHand.lostTrackSinceMs === 0) {
          this.directTwoHand.lostTrackSinceMs = now;
        } else if (
          now - this.directTwoHand.lostTrackSinceMs >=
          DIRECT_TRACKING_GRACE_MS
        ) {
          this.finishDirectTwoHand();
        }
      }
    }
  }

  /**
   * Attempts a direct fingertip interaction ONLY when WebXR's real pinch
   * (`selectstart`) fires and the fingertip is strictly inside a tight collider.
   * Never slides into other objects after pinch has started.
   */
  private tryStartDirectFingertipFromSelect(controller: xb.Controller): boolean {
    const side = getControllerHandSide(controller, this.handOccluder);
    if (!side) return false;
    const hand = this.handOccluder.getHandPinchState(side);
    if (!hand.tracked || !hand.hasFingertips) return false;
    if (this.directGrabs[side]) return true;

    // While right index finger is actively turning the left wrist watch dial,
    // absorb accidental pinch events so background objects never get grabbed.
    if (side === 'right' && this.wristMenu.isDialActive) {
      return true;
    }

    if (!this.isLiveEditingActive) return false;

    const pt = hand.midpoint;

    // Priority 0a: Secondary Palette Color Wheel Top Grab Bar
    if (
      this.paletteSwatchPicker3D.isOpen &&
      this.paletteSwatchPicker3D.isGazeInteractable &&
      this.paletteSwatchPicker3D.isPointNearGrabBar(pt)
    ) {
      if (this.paletteSwatchPicker3D.beginWindowMovePoint(pt)) {
        this.directGrabs[side] = {
          controller,
          side,
          kind: 'paletteColorMove',
          dragging: true,
          startMidpoint: pt.clone(),
          startWristQuatInv: hand.wristQuat.clone().invert(),
          startObjWorldPos: new THREE.Vector3(),
          startObjWorldQuat: new THREE.Quaternion(),
          startPosOffset: new THREE.Vector3(),
          changed: false,
          unpinchedSinceMs: 0,
          lostTrackSinceMs: 0,
        };
        return true;
      }
    }

    // Priority 0b: Secondary Palette Color Wheel
    if (
      this.paletteSwatchPicker3D.isOpen &&
      this.paletteSwatchPicker3D.isGazeInteractable &&
      this.paletteSwatchPicker3D.isPointNearPicker(pt, 0.02)
    ) {
      if (this.paletteSwatchPicker3D.beginPointGrab(pt)) {
        this.directGrabs[side] = {
          controller,
          side,
          kind: 'paletteColor',
          dragging: true,
          startMidpoint: pt.clone(),
          startWristQuatInv: hand.wristQuat.clone().invert(),
          startObjWorldPos: new THREE.Vector3(),
          startObjWorldQuat: new THREE.Quaternion(),
          startPosOffset: new THREE.Vector3(),
          changed: false,
          unpinchedSinceMs: 0,
          lostTrackSinceMs: 0,
        };
        return true;
      }
    }

    // Priority 0c: 3D Color Picker Eyedropper Button (pure pinch-drag-release!)
    if (
      this.colorPicker3D.isOpen &&
      this.colorPicker3D.isGazeInteractable &&
      this.colorPicker3D.isPointNearEyedropperButton(pt)
    ) {
      this.startColorEyedropper(controller);
      return true;
    }

    // Priority 1: 3D Color Picker Top Grab Bar (reposition color picker window)
    if (
      this.colorPicker3D.isOpen &&
      this.colorPicker3D.isGazeInteractable &&
      this.colorPicker3D.isPointNearGrabBar(pt)
    ) {
      if (this.colorPicker3D.beginWindowMovePoint(pt)) {
        this.directGrabs[side] = {
          controller,
          side,
          kind: 'colorMove',
          dragging: true,
          startMidpoint: pt.clone(),
          startWristQuatInv: hand.wristQuat.clone().invert(),
          startObjWorldPos: new THREE.Vector3(),
          startObjWorldQuat: new THREE.Quaternion(),
          startPosOffset: new THREE.Vector3(),
          changed: false,
          unpinchedSinceMs: 0,
          lostTrackSinceMs: 0,
        };
        return true;
      }
    }

    // Priority 2: 3D Color Picker Wheel
    if (
      this.colorPicker3D.isOpen &&
      this.colorPicker3D.isGazeInteractable &&
      this.colorPicker3D.isPointNearPicker(pt, 0.02)
    ) {
      if (this.colorPicker3D.beginPointGrab(pt)) {
        this.directGrabs[side] = {
          controller,
          side,
          kind: 'color',
          dragging: true,
          startMidpoint: pt.clone(),
          startWristQuatInv: hand.wristQuat.clone().invert(),
          startObjWorldPos: new THREE.Vector3(),
          startObjWorldQuat: new THREE.Quaternion(),
          startPosOffset: new THREE.Vector3(),
          changed: false,
          unpinchedSinceMs: 0,
          lostTrackSinceMs: 0,
        };
        return true;
      }
    }

    // Priority 3: Strict Transform Gizmo Handles directly by fingertip
    // Only grab a gizmo handle if the pinch midpoint is NOT directly inside/on
    // an unlocked object's body (so small objects never get stolen by their gizmo!).
    this.worldStage.updateMatrixWorld(true);
    const directBodyEntity = this.findUnlockedEntityAtFingertip(
      pt,
      FINGERTIP_OBJECT_INTERIOR_PAD_M
    );
    if (!directBodyEntity && !this.gizmo.isDragging && !this.directTwoHand) {
      const handle = this.gizmo.findNearestHandle(pt, FINGERTIP_GIZMO_RADIUS_M);
      if (handle) {
        const cam = xb.core.camera;
        if (cam) {
          cam.getWorldPosition(_camPos);
          _synthRay.origin.copy(_camPos);
          _synthRay.direction.subVectors(pt, _camPos).normalize();
        } else {
          _synthRay.origin.copy(hand.wristPos);
          _synthRay.direction.copy(hand.forwardDir).normalize();
        }
        if (this.gizmo.beginDrag(handle, _synthRay, pt)) {
          this.directGrabs[side] = {
            controller,
            side,
            kind: 'gizmo',
            dragging: true,
            startMidpoint: pt.clone(),
            startWristQuatInv: hand.wristQuat.clone().invert(),
            startObjWorldPos: new THREE.Vector3(),
            startObjWorldQuat: new THREE.Quaternion(),
            startPosOffset: new THREE.Vector3(),
            changed: false,
            unpinchedSinceMs: 0,
            lostTrackSinceMs: 0,
          };
          return true;
        }
      }
    }

    // Priority 4: Direct 6-DOF Hand Select & Grab on OR INSIDE any unlocked scene object
    const handHit = directBodyEntity
      ? {entity: directBodyEntity, contactPt: pt}
      : this.findUnlockedEntityAtHand(hand);
    const touchedEntity = handHit?.entity ?? null;
    if (touchedEntity) {
      if (this.directTwoHand || this.twoHandSession) {
        return true;
      }

      const otherSide: HandSide = side === 'left' ? 'right' : 'left';
      const otherGrab = this.directGrabs[otherSide];
      if (otherGrab && otherGrab.kind === 'object' && otherGrab.entity) {
        const sharedEntity = otherGrab.entity;
        const otherController = otherGrab.controller;
        delete this.directGrabs[otherSide];
        const leftCtrl = side === 'left' ? controller : otherController;
        const rightCtrl = side === 'right' ? controller : otherController;
        const leftState = this.handOccluder.getHandPinchState('left');
        const rightState = this.handOccluder.getHandPinchState('right');
        this.beginDirectTwoHand(
          leftCtrl,
          rightCtrl,
          sharedEntity,
          leftState.midpoint,
          rightState.midpoint,
          leftState.wristQuat,
          rightState.wristQuat
        );
        return true;
      }

      // Hybrid Ray + Direct Two-Hand promotion: if the other hand is already
      // holding an object via ray, promote cleanly into a two-hand grab and
      // cancel single-hand long press immediately!
      if (
        this.singleDragSession &&
        this.singleDragSession.controller !== controller
      ) {
        const first = this.singleDragSession;
        this.singleDragSession = null;
        const rayA = getControllerRay(first.controller, _ray);
        _handDelta.subVectors(rayA.origin, first.startHandPos);
        const depthPushA = _handDelta.dot(first.startDepthAxis);
        const curDistA = THREE.MathUtils.clamp(
          first.startRayDistance + depthPushA * DEPTH_PUSH_GAIN,
          0.2,
          6.0
        );
        const hitPointA = rayA.origin
          .clone()
          .addScaledVector(rayA.direction, curDistA);
        this.beginTwoHandSession(
          first.controller,
          hitPointA,
          controller,
          pt.clone(),
          first.targetEntity
        );
        return true;
      }

      const rootEntity = this.getRootEntity(touchedEntity);
      const targetEntity = this.resolveDefaultSelectionForClick(
        touchedEntity,
        rootEntity
      );
      if (this.isEntityLocked(targetEntity)) return false;

      // Immediately select the object so a fast pinch-and-release acts just like
      // ray tap-select; keep gizmo visible until the hand moves past drag deadzone!
      this.selectEntity(targetEntity);

      targetEntity.object.updateWorldMatrix(true, false);
      const startObjWorldPos = targetEntity.object.getWorldPosition(
        new THREE.Vector3()
      );
      const startObjWorldQuat = targetEntity.object.getWorldQuaternion(
        new THREE.Quaternion()
      );
      const scaleFactor = this.computeInteractionScaleFactor(targetEntity);
      this.directGrabs[side] = {
        controller,
        side,
        kind: 'object',
        entity: targetEntity,
        rootEntity,
        dragging: false,
        startTimeMs: performance.now(),
        longPressOpened: false,
        longPressCancelled: this.isSecondHandPinchingOrActive(controller),
        scaleFactor,
        startMidpoint: pt.clone(),
        startWristQuatInv: hand.wristQuat.clone().invert(),
        startObjWorldPos,
        startObjWorldQuat,
        startPosOffset: startObjWorldPos.clone().sub(pt),
        changed: false,
        unpinchedSinceMs: 0,
        lostTrackSinceMs: 0,
      };
      return true;
    }

    return false;
  }

  private updateDirectGrabForSide(
    _side: HandSide,
    hand: ReturnType<XRHandOccluder['getHandPinchState']>,
    session: DirectHandGrabSession
  ): void {
    const pt = hand.midpoint;

    if (session.kind === 'paletteColorMove') {
      this.paletteSwatchPicker3D.updateWindowMovePoint(pt);
      return;
    }

    if (session.kind === 'paletteColor') {
      this.paletteSwatchPicker3D.updatePointGrab(pt);
      return;
    }

    if (session.kind === 'colorMove') {
      this.colorPicker3D.updateWindowMovePoint(pt);
      return;
    }

    if (session.kind === 'color') {
      this.colorPicker3D.updatePointGrab(pt);
      return;
    }

    if (session.kind === 'gizmo') {
      const cam = xb.core.camera;
      if (cam) {
        cam.getWorldPosition(_camPos);
        _synthRay.origin.copy(_camPos);
        _synthRay.direction.subVectors(pt, _camPos).normalize();
      } else {
        _synthRay.origin.copy(hand.wristPos);
        _synthRay.direction.copy(hand.forwardDir).normalize();
      }
      if (this.gizmo.updateDrag(_synthRay, pt) && this.selectedEntity) {
        session.changed = true;
        this.sceneIcons.syncAll();
        this.propertiesWindowCard.refreshTransformValues();
      }
      return;
    }

    if (session.kind === 'object' && session.entity) {
      _deltaQuat
        .copy(hand.wristQuat)
        .multiply(session.startWristQuatInv)
        .normalize();

      if (session.longPressOpened) {
        return;
      }

      // Wait until hand crosses a scaled deadzone so a quick pinch-and-release
      // selects without nudging, and holding completely still opens the long-press menu!
      if (!session.dragging) {
        const moveDist = pt.distanceTo(session.startMidpoint);
        const rotAngle =
          2 * Math.acos(THREE.MathUtils.clamp(Math.abs(_deltaQuat.w), 0, 1));
        const sf = session.scaleFactor ?? 1;
        const dragMoveThreshold = Math.max(
          0.006,
          DIRECT_OBJECT_DRAG_DEADZONE_M * sf
        );

        if (!session.longPressCancelled) {
          const lpMoveThreshold = Math.max(
            0.004,
            LONG_PRESS_DIRECT_MOVE_M * sf
          );
          if (
            this.isSecondHandPinchingOrActive(session.controller) ||
            moveDist > lpMoveThreshold ||
            rotAngle > LONG_PRESS_DIRECT_ROT_RAD
          ) {
            session.longPressCancelled = true;
          }
        }

        if (
          moveDist < dragMoveThreshold &&
          rotAngle < DIRECT_OBJECT_ROT_DEADZONE_RAD
        ) {
          if (
            !session.longPressCancelled &&
            !this.isSecondHandPinchingOrActive(session.controller) &&
            session.startTimeMs !== undefined &&
            performance.now() - session.startTimeMs >= LONG_PRESS_DURATION_MS
          ) {
            session.longPressOpened = true;
            this.openHierarchyPopup(
              session.rootEntity ?? session.entity,
              session.startMidpoint
            );
          }
          return;
        }
        session.longPressCancelled = true;
        session.dragging = true;
        this.gizmo.setSuppressed(true);
      }

      const obj = session.entity.object;
      _offset.copy(session.startPosOffset).applyQuaternion(_deltaQuat);
      _worldPos.copy(pt).add(_offset);
      _worldQuat
        .copy(_deltaQuat)
        .multiply(session.startObjWorldQuat)
        .normalize();

      if (obj.parent) {
        obj.parent.updateWorldMatrix(true, false);
        obj.parent.worldToLocal(_worldPos);
        obj.parent.getWorldQuaternion(_parentQuatInv).invert();
        obj.quaternion.copy(_parentQuatInv).multiply(_worldQuat).normalize();
      } else {
        obj.quaternion.copy(_worldQuat);
      }
      obj.position.copy(_worldPos);
      this.applyGridSnapToObject(obj, true, true, false);

      session.changed = true;
      this.sceneIcons.syncAll();
      this.propertiesWindowCard.refreshTransformValues();
    }
  }

  private endDirectGrabForSide(side: HandSide): void {
    const session = this.directGrabs[side];
    if (!session) return;
    delete this.directGrabs[side];

    if (session.kind === 'paletteColorMove') {
      this.paletteSwatchPicker3D.endWindowMove();
      return;
    }
    if (session.kind === 'paletteColor') {
      this.paletteSwatchPicker3D.endGrab();
      return;
    }
    if (session.kind === 'colorMove') {
      this.colorPicker3D.endWindowMove();
      return;
    }
    if (session.kind === 'color') {
      this.colorPicker3D.endGrab();
      return;
    }
    if (session.kind === 'gizmo') {
      const dragMode = this.gizmo.getActiveDragMode();
      const changed = this.gizmo.endDrag();
      if ((changed || session.changed) && this.selectedEntity) {
        this.markPausedTransformDirty(this.selectedEntity, dragMode ?? 'all');
        this.sceneIcons.syncAll();
        this.propertiesWindowCard.refreshTransformValues(true);
        this.commitEntityTransformToCode(this.selectedEntity);
      }
      return;
    }
    if (session.kind === 'object' && session.entity) {
      if (session.dragging) {
        this.gizmo.setSuppressed(false);
        this.gizmo.syncTransforms(true);
        this.sceneIcons.syncAll();
        if (session.changed) {
          this.markPausedTransformDirty(session.entity, 'translate');
          this.markPausedTransformDirty(session.entity, 'rotate');
          this.commitEntityTransformToCode(session.entity);
        }
        this.propertiesWindowCard.refreshTransformValues(true);
      } else {
        // Fast pinch-and-release: ensure selected state, gizmo, and Vars pill are active!
        this.gizmo.setSuppressed(false);
        this.gizmo.syncTransforms(true);
      }
    }
  }

  /**
   * Computes a [0.2, 1.0] scale factor for drag deadzones and long-press
   * stillness thresholds so scaled-down worlds and small objects stay responsive
   * and never force huge hand motions to avoid triggering the long-press menu.
   */
  private computeInteractionScaleFactor(entity: EditableEntity): number {
    const worldScale = Math.max(0.05, this.worldStage.scale.x);
    let objExtent = 0.25;
    try {
      entity.object.updateWorldMatrix(true, false);
      _box.setFromObject(entity.object);
      if (!_box.isEmpty()) {
        _box.getSize(_boxSize);
        objExtent = Math.max(_boxSize.x, _boxSize.y, _boxSize.z);
      }
    } catch {
      // Keep fallback extent
    }
    const stageFactor = THREE.MathUtils.clamp(worldScale, 0.2, 1.0);
    const sizeFactor = THREE.MathUtils.clamp(objExtent / 0.2, 0.25, 1.0);
    return Math.min(stageFactor, sizeFactor);
  }

  /**
   * Returns true whenever any second hand/controller is pinching or participating
   * in an active interaction so two-hand grabs can NEVER trigger a long-press menu.
   */
  private isSecondHandPinchingOrActive(
    primaryController: xb.Controller
  ): boolean {
    if (this.twoHandSession || this.directTwoHand || this.worldTwoHand) {
      return true;
    }
    if (
      this.pendingWorldHand &&
      this.pendingWorldHand.controller !== primaryController
    ) {
      return true;
    }
    if (
      this.activeGizmoController &&
      this.activeGizmoController !== primaryController
    ) {
      return true;
    }
    if (
      this.singleDragSession &&
      this.singleDragSession.controller !== primaryController
    ) {
      return true;
    }
    for (const s of HAND_SIDES) {
      const g = this.directGrabs[s];
      if (g && g.controller !== primaryController) {
        return true;
      }
    }

    const controllers = xb.core.input?.controllers as
      | xb.Controller[]
      | undefined;
    if (controllers) {
      for (let i = 0; i < controllers.length; i++) {
        const ctrl = controllers[i];
        if (!ctrl || ctrl === primaryController) continue;
        const ud = ctrl.userData as {selected?: boolean} | undefined;
        if (ud?.selected === true) {
          return true;
        }
      }
    }

    const primarySide = getControllerHandSide(
      primaryController,
      this.handOccluder
    );
    if (primarySide) {
      const otherSide: HandSide = primarySide === 'left' ? 'right' : 'left';
      const otherHand = this.handOccluder.getHandPinchState(otherSide);
      if (
        otherHand.tracked &&
        otherHand.hasFingertips &&
        otherHand.pinchDistance < DIRECT_PINCH_HOLD_DIST_M
      ) {
        return true;
      }
    } else {
      const leftHand = this.handOccluder.getHandPinchState('left');
      const rightHand = this.handOccluder.getHandPinchState('right');
      const leftPinched =
        leftHand.tracked &&
        leftHand.hasFingertips &&
        leftHand.pinchDistance < DIRECT_PINCH_HOLD_DIST_M;
      const rightPinched =
        rightHand.tracked &&
        rightHand.hasFingertips &&
        rightHand.pinchDistance < DIRECT_PINCH_HOLD_DIST_M;
      if (leftPinched && rightPinched) {
        return true;
      }
    }

    return false;
  }

  private beginDirectTwoHand(
    controllerLeft: xb.Controller,
    controllerRight: xb.Controller,
    entity: EditableEntity,
    posLeft: THREE.Vector3,
    posRight: THREE.Vector3,
    quatLeft: THREE.Quaternion,
    quatRight: THREE.Quaternion
  ): void {
    this.singleDragSession = null;
    delete this.directGrabs.left;
    delete this.directGrabs.right;
    this.hierarchyPopupCard.close();

    _vec1.subVectors(posRight, posLeft);
    const dist = _vec1.length();
    if (dist < 1e-4) return;
    _upA.set(0, 1, 0).applyQuaternion(quatLeft);
    _upB.set(0, 1, 0).applyQuaternion(quatRight);
    const initialBasis = new THREE.Quaternion();
    if (!computeTwoHandBasis(posLeft, posRight, _upA, _upB, initialBasis)) {
      return;
    }
    this.selectEntity(entity);
    this.gizmo.setSuppressed(true);
    this.directTwoHand = {
      controllerLeft,
      controllerRight,
      entity,
      initialBasisQuatInv: initialBasis.invert(),
      initialDistance: dist,
      initialMidpoint: posLeft.clone().add(posRight).multiplyScalar(0.5),
      initialWorldPos: entity.object.getWorldPosition(new THREE.Vector3()),
      initialWorldQuat: entity.object.getWorldQuaternion(
        new THREE.Quaternion()
      ),
      initialScale: entity.object.scale.clone(),
      unpinchedSinceMs: 0,
      lostTrackSinceMs: 0,
    };
  }

  private updateDirectTwoHand(
    posLeft: THREE.Vector3,
    posRight: THREE.Vector3,
    quatLeft: THREE.Quaternion,
    quatRight: THREE.Quaternion
  ): void {
    const baseline = this.directTwoHand;
    if (!baseline) return;

    _vec1.subVectors(posRight, posLeft);
    const dist = _vec1.length();
    if (dist <= 1e-4) return;

    const clampedFactor = THREE.MathUtils.clamp(
      dist / baseline.initialDistance,
      0.1,
      8.0
    );
    _upA.set(0, 1, 0).applyQuaternion(quatLeft);
    _upB.set(0, 1, 0).applyQuaternion(quatRight);
    if (!computeTwoHandBasis(posLeft, posRight, _upA, _upB, _curBasisQuat)) {
      return;
    }

    _deltaQuat
      .copy(_curBasisQuat)
      .multiply(baseline.initialBasisQuatInv)
      .normalize();
    _worldQuat
      .copy(_deltaQuat)
      .multiply(baseline.initialWorldQuat)
      .normalize();

    _mid1.copy(posLeft).add(posRight).multiplyScalar(0.5);
    _offset
      .copy(baseline.initialWorldPos)
      .sub(baseline.initialMidpoint)
      .applyQuaternion(_deltaQuat)
      .multiplyScalar(clampedFactor);
    _worldPos.copy(_mid1).add(_offset);

    const obj = baseline.entity.object;
    if (obj.parent) {
      obj.parent.updateWorldMatrix(true, false);
      obj.parent.worldToLocal(_worldPos);
      obj.parent.getWorldQuaternion(_parentQuatInv).invert();
      obj.quaternion.copy(_parentQuatInv).multiply(_worldQuat).normalize();
    } else {
      obj.quaternion.copy(_worldQuat);
    }
    obj.position.copy(_worldPos);
    obj.scale.copy(baseline.initialScale).multiplyScalar(clampedFactor);
    this.applyGridSnapToObject(obj, true, true, true);

    this.sceneIcons.syncAll();
    this.propertiesWindowCard.refreshTransformValues();
  }

  private finishDirectTwoHand(): void {
    const session = this.directTwoHand;
    if (!session) return;
    this.directTwoHand = null;
    this.gizmo.setSuppressed(false);
    this.gizmo.syncTransforms(true);
    this.sceneIcons.syncAll();
    this.markPausedTransformDirty(session.entity, 'all');
    this.propertiesWindowCard.refreshTransformValues(true);
    this.commitEntityTransformToCode(session.entity);
  }

  /**
   * Tight local-space oriented bounding box test for a single mesh.
   * Always refreshes `mesh.matrixWorld` so objects inside groups or translated
   * `worldStage` NEVER report stale bounds when grabbing from inside!
   */
  private isPointInsideMeshOBB(
    mesh: THREE.Mesh,
    worldPoint: THREE.Vector3,
    marginM = FINGERTIP_RADIUS_M
  ): boolean {
    if (!mesh.geometry) return false;
    if (!mesh.geometry.boundingBox) {
      mesh.geometry.computeBoundingBox();
    }
    const geomBox = mesh.geometry.boundingBox;
    if (!geomBox) return false;

    mesh.updateWorldMatrix(true, false);
    _localPt.copy(worldPoint);
    mesh.worldToLocal(_localPt);
    mesh.getWorldScale(_boxSize);
    const padX = marginM / Math.max(1e-4, Math.abs(_boxSize.x));
    const padY = marginM / Math.max(1e-4, Math.abs(_boxSize.y));
    const padZ = marginM / Math.max(1e-4, Math.abs(_boxSize.z));

    return (
      _localPt.x >= geomBox.min.x - padX &&
      _localPt.x <= geomBox.max.x + padX &&
      _localPt.y >= geomBox.min.y - padY &&
      _localPt.y <= geomBox.max.y + padY &&
      _localPt.z >= geomBox.min.z - padZ &&
      _localPt.z <= geomBox.max.z + padZ
    );
  }

  /**
   * Checks fingertip midpoint, index/thumb tips, palm center, and wrist against
   * each unlocked entity's tight oriented bounding box so grabbing works BOTH
   * on the surface AND anywhere inside an object!
   */
  private findUnlockedEntityAtHand(
    hand: ReturnType<XRHandOccluder['getHandPinchState']>
  ): {entity: EditableEntity; contactPt: THREE.Vector3} | null {
    const probes = [
      hand.midpoint,
      hand.indexTip,
      hand.thumbTip,
      hand.palmCenter,
      hand.wristPos,
    ];
    for (let i = 0; i < probes.length; i++) {
      const pt = probes[i];
      if (pt.lengthSq() < 1e-6) continue;
      const ent = this.findUnlockedEntityAtFingertip(pt);
      if (ent) {
        return {entity: ent, contactPt: pt};
      }
    }
    return null;
  }

  /**
   * Tight local-space oriented bounding box test for fingertip & interior grabs.
   * Covers both the full interior volume and a tight surface margin.
   */
  private findUnlockedEntityAtFingertip(
    worldPoint: THREE.Vector3,
    marginM = FINGERTIP_RADIUS_M
  ): EditableEntity | null {
    let best: EditableEntity | null = null;
    let bestDist = Infinity;

    const candidates: EditableEntity[] = this.isPlayerSpawnInteractable()
      ? [...this.entities, this.playerSpawnEntity]
      : this.entities;

    for (const entity of candidates) {
      if (this.isEntityLocked(entity)) continue;
      const obj = entity.object;
      if (!obj.visible) continue;

      if (obj instanceof xb.UIElement) {
        const w =
          obj instanceof xb.UICard && typeof obj.size.width === 'number'
            ? obj.size.width * 0.5
            : 0.12;
        const h =
          obj instanceof xb.UICard && typeof obj.size.height === 'number'
            ? obj.size.height * 0.5
            : 0.08;
        _localPt.copy(worldPoint);
        obj.worldToLocal(_localPt);
        if (
          Math.abs(_localPt.x) <= w + marginM &&
          Math.abs(_localPt.y) <= h + marginM &&
          Math.abs(_localPt.z) <= 0.02 + marginM
        ) {
          const d = _localPt.length();
          if (d < bestDist) {
            bestDist = d;
            best = entity;
          }
        }
        continue;
      }

      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh && mesh.geometry) {
        if (this.isPointInsideMeshOBB(mesh, worldPoint, marginM)) {
          mesh.getWorldPosition(_boxCenter);
          const dist = _boxCenter.distanceTo(worldPoint);
          if (dist < bestDist) {
            bestDist = dist;
            best = entity;
          }
        }
        continue;
      }

      // Group/ModelViewer root with descendant meshes:
      // 1) Test each visible child mesh's tight OBB
      // 2) Fallback to combined world Box3 so placing a hand inside a hollow/multi-part
      //    model or group always selects & grabs it!
      if (entity.hasModel) {
        let hitChildMesh = false;
        obj.traverse((child) => {
          if (hitChildMesh) return;
          const m = child as THREE.Mesh;
          if (
            m.isMesh &&
            m.visible &&
            this.isPointInsideMeshOBB(m, worldPoint, marginM)
          ) {
            hitChildMesh = true;
          }
        });
        if (!hitChildMesh && entity.id !== PLAYER_SPAWN_ENTITY_ID) {
          try {
            _box.setFromObject(obj);
            if (!_box.isEmpty()) {
              _box.expandByScalar(marginM);
              if (_box.containsPoint(worldPoint)) {
                hitChildMesh = true;
              }
            }
          } catch {
            // Ignore malformed bounds
          }
        }
        if (hitChildMesh) {
          obj.getWorldPosition(_boxCenter);
          const dist = _boxCenter.distanceTo(worldPoint);
          if (dist < bestDist) {
            bestDist = dist;
            best = entity;
          }
        }
        continue;
      }

      // Model-less icon proxy (Light, Camera, Empty): tight 3.5cm sphere
      obj.getWorldPosition(_boxCenter);
      const dist = _boxCenter.distanceTo(worldPoint);
      if (dist <= 0.035 && dist < bestDist) {
        bestDist = dist;
        best = entity;
      }
    }

    return best;
  }

  /**
   * Attaches direct native WebXR `selectstart` and `selectend` listeners on
   * every controller so real hand pinches ALWAYS register (even near UI or
   * inside 3D meshes) and releases ALWAYS fire cleanly.
   */
  private syncNativeControllerHooks(): void {
    const controllers = xb.core.input?.controllers as
      | xb.Controller[]
      | undefined;
    if (!controllers) return;
    for (const controller of controllers) {
      this.ensureControllerHooks(controller);
    }
  }

  private ensureControllerHooks(controller: xb.Controller): void {
    if (this.hookedNativeControllers.has(controller)) return;
    this.hookedNativeControllers.add(controller);

    const onNativeSelectStart = () => {
      // If XR Blocks' normal selectstart dispatch did not already handle this
      // press (e.g., if DirectTouch briefly shadowed a real pinch inside a mesh),
      // run our direct-hand grab check immediately!
      if (!this.controllerPinchHandledThisPress.has(controller)) {
        if (this.tryStartDirectFingertipFromSelect(controller)) {
          this.controllerPinchHandledThisPress.add(controller);
        }
      }
    };

    const onNativeSelectEnd = (ev?: {isCustom?: boolean}) => {
      this.controllerPinchHandledThisPress.delete(controller);
      // Never drop an active direct-hand DRAG from raw hand-tracking micro-jitter
      // while the user's thumb & index fingertips are still physically pinched!
      // (Always allow fast tap-select releases when !dragging!)
      const side = getControllerHandSide(controller, this.handOccluder);
      if (side) {
        const directSession = this.directGrabs[side];
        const activeDirectDrag =
          (directSession?.controller === controller && directSession.dragging) ||
          this.directTwoHand?.controllerLeft === controller ||
          this.directTwoHand?.controllerRight === controller;
        if (activeDirectDrag) {
          const hand = this.handOccluder.getHandPinchState(side);
          if (
            hand.tracked &&
            hand.hasFingertips &&
            hand.pinchDistance < DIRECT_PINCH_HOLD_DIST_M
          ) {
            return;
          }
          const hasGamepad = Boolean(
            (controller as unknown as {gamepad?: Gamepad}).gamepad?.buttons?.[0]
          );
          if (hasGamepad && !ev?.isCustom) {
            return;
          }
        }
      }
      this.handleControllerRelease(controller);
    };

    controller.addEventListener(
      'selectstart' as never,
      onNativeSelectStart as never
    );
    controller.addEventListener(
      'selectend' as never,
      onNativeSelectEnd as never
    );
  }

  /**
   * Frame-level safety watchdog: guarantees NO 3D object, gizmo, color picker,
   * eyedropper, or teleport beam stays stuck once the user stops pinching,
   * while honoring physical fingertip pinch hysteresis so moving fast out of a
   * gizmo handle collider NEVER drops an active direct grab!
   */
  private enforcePinchReleaseWatchdog(): void {
    const now = performance.now();
    const isStillPinching = (ctrl: xb.Controller | null | undefined): boolean => {
      if (!ctrl) return false;
      const ud = ctrl.userData as {selected?: boolean} | undefined;
      return ud?.selected === true;
    };

    const isDirectHandStillPinching = (
      side: HandSide,
      ctrl: xb.Controller
    ): boolean => {
      if (isStillPinching(ctrl)) return true;
      const hand = this.handOccluder.getHandPinchState(side);
      return (
        hand.tracked &&
        hand.hasFingertips &&
        hand.pinchDistance < DIRECT_PINCH_HOLD_DIST_M
      );
    };

    if (this.directTwoHand) {
      const leftHeld = isDirectHandStillPinching(
        'left',
        this.directTwoHand.controllerLeft
      );
      const rightHeld = isDirectHandStillPinching(
        'right',
        this.directTwoHand.controllerRight
      );
      if (leftHeld && rightHeld) {
        this.directTwoHand.unpinchedSinceMs = 0;
      } else {
        if (this.directTwoHand.unpinchedSinceMs === 0) {
          this.directTwoHand.unpinchedSinceMs = now;
        } else if (
          now - this.directTwoHand.unpinchedSinceMs >=
          DIRECT_UNPINCH_CONFIRM_MS
        ) {
          this.finishDirectTwoHand();
        }
      }
    }

    for (const side of ['left', 'right'] as HandSide[]) {
      const grab = this.directGrabs[side];
      if (!grab) continue;
      if (isDirectHandStillPinching(side, grab.controller)) {
        grab.unpinchedSinceMs = 0;
      } else {
        if (grab.unpinchedSinceMs === 0) {
          grab.unpinchedSinceMs = now;
        } else if (now - grab.unpinchedSinceMs >= DIRECT_UNPINCH_CONFIRM_MS) {
          this.endDirectGrabForSide(side);
        }
      }
    }

    if (
      this.activeEyedropperController &&
      now - this.eyedropperStartedAtMs > 80 &&
      !isStillPinching(this.activeEyedropperController)
    ) {
      const side = getControllerHandSide(
        this.activeEyedropperController,
        this.handOccluder
      );
      const handStillPinched =
        side !== null &&
        isDirectHandStillPinching(side, this.activeEyedropperController);
      if (!handStillPinched) {
        this.endColorEyedropper(true);
      }
    }

    if (
      this.activePaletteColorMoveController &&
      !isStillPinching(this.activePaletteColorMoveController)
    ) {
      this.handleControllerRelease(this.activePaletteColorMoveController);
    }

    if (
      this.activePaletteColorController &&
      !isStillPinching(this.activePaletteColorController)
    ) {
      this.handleControllerRelease(this.activePaletteColorController);
    }

    if (
      this.activeColorMoveController &&
      !isStillPinching(this.activeColorMoveController)
    ) {
      this.handleControllerRelease(this.activeColorMoveController);
    }

    if (
      this.activeColorController &&
      !isStillPinching(this.activeColorController)
    ) {
      this.handleControllerRelease(this.activeColorController);
    }

    if (
      this.activeValueScrub &&
      !isStillPinching(this.activeValueScrub.controller)
    ) {
      this.finishActiveValueScrub();
    }

    if (
      this.activeFileDrag &&
      now - this.activeFileDrag.startedAtMs > 90 &&
      !isStillPinching(this.activeFileDrag.controller)
    ) {
      const side = getControllerHandSide(
        this.activeFileDrag.controller,
        this.handOccluder
      );
      const handStillPinched =
        side !== null &&
        isDirectHandStillPinching(side, this.activeFileDrag.controller);
      if (!handStillPinched) {
        this.finishActiveFileDrag();
      }
    }

    if (
      this.activeGizmoController &&
      !isStillPinching(this.activeGizmoController)
    ) {
      this.handleControllerRelease(this.activeGizmoController);
    }

    if (
      this.twoHandSession &&
      (!isStillPinching(this.twoHandSession.controllerA) ||
        !isStillPinching(this.twoHandSession.controllerB))
    ) {
      this.finishTwoHandSession();
    }

    if (
      this.singleDragSession &&
      !isStillPinching(this.singleDragSession.controller)
    ) {
      this.finishSingleDragSession();
    }

    if (
      this.freeMove.isAiming &&
      this.freeMove.aimController &&
      !isStillPinching(this.freeMove.aimController)
    ) {
      this.handleControllerRelease(this.freeMove.aimController);
    }

    if (this.pendingWorldHand) {
      const held = this.pendingWorldHand.side
        ? isDirectHandStillPinching(
            this.pendingWorldHand.side,
            this.pendingWorldHand.controller
          )
        : isStillPinching(this.pendingWorldHand.controller);
      if (!held) {
        this.pendingWorldHand = null;
      }
    }

    if (this.worldTwoHand) {
      const heldA = this.worldTwoHand.sideA
        ? isDirectHandStillPinching(
            this.worldTwoHand.sideA,
            this.worldTwoHand.controllerA
          )
        : isStillPinching(this.worldTwoHand.controllerA);
      const heldB = this.worldTwoHand.sideB
        ? isDirectHandStillPinching(
            this.worldTwoHand.sideB,
            this.worldTwoHand.controllerB
          )
        : isStillPinching(this.worldTwoHand.controllerB);
      if (!heldA && !heldB) {
        this.finishWorldTwoHand();
      } else if (!heldA) {
        const remCtrl = this.worldTwoHand.controllerB;
        const remSide = this.worldTwoHand.sideB;
        this.finishWorldTwoHand();
        this.pendingWorldHand = {controller: remCtrl, side: remSide};
      } else if (!heldB) {
        const remCtrl = this.worldTwoHand.controllerA;
        const remSide = this.worldTwoHand.sideA;
        this.finishWorldTwoHand();
        this.pendingWorldHand = {controller: remCtrl, side: remSide};
      }
    }
  }

  private startValueScrubFromField(
    controller: xb.Controller,
    scrubber: LiveValueScrubber
  ): void {
    if (!this.isLiveEditingActive || this.activeValueScrub) return;
    this.ensureControllerHooks(controller);
    const ray = getControllerRay(controller, _ray);
    this.beginActiveValueScrub(controller, scrubber, ray);
  }

  private startFileRowDragFromHandle(
    controller: xb.Controller,
    item: FileDragItem,
    onQuickClick: () => void
  ): void {
    if (!this.isLiveEditingActive) return;
    if (this.activeFileDrag) {
      this.finishActiveFileDrag();
    }
    this.ensureControllerHooks(controller);
    const ray = getControllerRay(controller, _ray);
    this.beginActiveFileDrag(controller, item, ray, onQuickClick);
  }

  private beginActiveValueScrub(
    controller: xb.Controller,
    scrubber: LiveValueScrubber,
    ray: THREE.Ray
  ): void {
    this.propertiesWindowCard.updateWorldMatrix(true, false);
    if (Math.abs(this.propertiesWindowCard.matrixWorld.determinant()) < 1e-10) {
      return;
    }
    _invMat.copy(this.propertiesWindowCard.matrixWorld).invert();
    _localRay.copy(ray).applyMatrix4(_invMat);
    if (!_localRay.intersectPlane(_unitPlane, _localPt)) return;

    const startValue = scrubber.getValue();
    this.activeValueScrub = {
      controller,
      scrubber,
      startLocalX: _localPt.x,
      startValue,
      currentValue: startValue,
      scrubbing: false,
      lockedScrollTop: this.propertiesWindowCard.getScrollTop(),
    };
  }

  private updateActiveValueScrub(ray: THREE.Ray): void {
    const scrub = this.activeValueScrub;
    if (!scrub) return;
    this.propertiesWindowCard.updateWorldMatrix(true, false);
    if (Math.abs(this.propertiesWindowCard.matrixWorld.determinant()) < 1e-10) {
      return;
    }
    _invMat.copy(this.propertiesWindowCard.matrixWorld).invert();
    _localRay.copy(ray).applyMatrix4(_invMat);
    if (!_localRay.intersectPlane(_unitPlane, _localPt)) return;

    const dx = _localPt.x - scrub.startLocalX;
    if (!scrub.scrubbing) {
      if (Math.abs(dx) < VALUE_SCRUB_DEADZONE_M) return;
      scrub.scrubbing = true;
      textInputBridge.blur();
      scrub.scrubber.setScrubbing(true);
    }

    this.propertiesWindowCard.setScrollTop(scrub.lockedScrollTop);
    const effectiveDx =
      dx > 0 ? dx - VALUE_SCRUB_DEADZONE_M : dx + VALUE_SCRUB_DEADZONE_M;
    let nextVal = scrub.startValue + effectiveDx * scrub.scrubber.sensitivity;
    if (scrub.scrubber.step > 0) {
      nextVal = Math.round(nextVal / scrub.scrubber.step) * scrub.scrubber.step;
    }
    if (typeof scrub.scrubber.min === 'number') {
      nextVal = Math.max(scrub.scrubber.min, nextVal);
    }
    if (typeof scrub.scrubber.max === 'number') {
      nextVal = Math.min(scrub.scrubber.max, nextVal);
    }
    nextVal = Number(nextVal.toFixed(4));
    if (Math.abs(nextVal - scrub.currentValue) < 1e-5) return;

    scrub.currentValue = nextVal;
    scrub.scrubber.applyLive(nextVal);
    if (this.selectedEntity) {
      this.gizmo.syncTransforms();
      this.sceneIcons.syncAll();
    }
  }

  private finishActiveValueScrub(): void {
    const scrub = this.activeValueScrub;
    if (!scrub) return;
    this.activeValueScrub = null;
    if (scrub.scrubbing) {
      scrub.scrubber.setScrubbing(false);
      scrub.scrubber.commit(scrub.currentValue);
    }
  }

  private beginActiveFileDrag(
    controller: xb.Controller,
    item: FileDragItem,
    ray: THREE.Ray,
    onQuickClick: () => void
  ): void {
    this.fileManagerCard.updateWorldMatrix(true, false);
    if (Math.abs(this.fileManagerCard.matrixWorld.determinant()) < 1e-10) {
      return;
    }
    _invMat.copy(this.fileManagerCard.matrixWorld).invert();
    _localRay.copy(ray).applyMatrix4(_invMat);
    if (!_localRay.intersectPlane(_unitPlane, _localPt)) return;

    this.activeFileDrag = {
      controller,
      item,
      onQuickClick,
      startLocalX: _localPt.x,
      startLocalY: _localPt.y,
      maxMoved2d: 0,
      startedAtMs: performance.now(),
      dragging: false,
      hoveredTarget: null,
      lockedScrollTop: this.fileManagerCard.getScrollTop(),
    };
  }

  private updateActiveFileDrag(ray: THREE.Ray): void {
    const drag = this.activeFileDrag;
    if (!drag) return;
    this.fileManagerCard.updateWorldMatrix(true, false);
    if (Math.abs(this.fileManagerCard.matrixWorld.determinant()) < 1e-10) {
      return;
    }
    _invMat.copy(this.fileManagerCard.matrixWorld).invert();
    _localRay.copy(ray).applyMatrix4(_invMat);
    if (!_localRay.intersectPlane(_unitPlane, _localPt)) return;

    const moved2d = Math.hypot(
      _localPt.x - drag.startLocalX,
      _localPt.y - drag.startLocalY
    );
    if (moved2d > drag.maxMoved2d) {
      drag.maxMoved2d = moved2d;
    }

    if (!drag.dragging) {
      const heldMs = performance.now() - drag.startedAtMs;
      if (moved2d < 0.022 && heldMs < 360) {
        return;
      }
      drag.dragging = true;
      this.fileManagerCard.setRowDraggingVisual(drag.item, true);
      this.fileManagerCard.setStatus(
        `Moving ${drag.item.name} - drop on a folder`
      );
    }

    this.fileManagerCard.setScrollTop(drag.lockedScrollTop);

    // Hit-test UIKit's real mounted presentation meshes first, then fall back to card-local proximity
    const nextTarget =
      this.fileManagerCard.findDropTargetForRay(ray, drag.item) ??
      this.fileManagerCard.findDropTargetForCardLocal(
        _localPt.x,
        _localPt.y,
        drag.item
      );

    // Floating 3D drag preview card visibly tracking the pointer slightly in front of the File Manager
    this.fileManagerCard.updateDragPreview(
      drag.item,
      _localPt.x,
      _localPt.y,
      nextTarget?.label ?? null
    );

    if (drag.hoveredTarget !== nextTarget) {
      drag.hoveredTarget?.setHighlight(false);
      drag.hoveredTarget = nextTarget;
      nextTarget?.setHighlight(true);
      this.fileManagerCard.setStatus(
        nextTarget
          ? `Drop ${drag.item.name} into ${nextTarget.label}`
          : `Moving ${drag.item.name} - drop on a folder`
      );
    }
  }

  private finishActiveFileDrag(): void {
    const drag = this.activeFileDrag;
    if (!drag) return;
    this.activeFileDrag = null;
    this.fileManagerCard.setRowDraggingVisual(drag.item, false);
    this.fileManagerCard.hideDragPreview();
    if (drag.dragging && drag.hoveredTarget) {
      this.fileManagerCard.completeDrop(drag.item, drag.hoveredTarget);
    } else {
      this.fileManagerCard.clearDropHighlights();
      if (!drag.dragging || drag.maxMoved2d < 0.026) {
        drag.onQuickClick();
      }
    }
  }

  onHoverEnter(event: xb.SelectEvent): void {
    this.updateRayHover(event);
  }

  onHovering(event: xb.SelectEvent): void {
    this.updateRayHover(event);
  }

  private updateRayHover(event: xb.SelectEvent): void {
    if (!this.isLiveEditingActive) return;
    if (
      !this.colorPicker3D.isOpen &&
      !this.paletteSwatchPicker3D.isOpen &&
      (!this.gizmo.visible || this.gizmo.isDragging)
    ) {
      return;
    }
    const hitObj = event.intersection?.object ?? event.target;

    // Fast path: when ray is hovering a Studio UI card (other than 3D color pickers),
    // skip extra 3D gizmo/color-picker raycasts to keep stereo frame times smooth.
    if (
      !this.colorPicker3D.isOpen &&
      !this.paletteSwatchPicker3D.isOpen &&
      this.isEditorUiObject(hitObj)
    ) {
      if (!this.gizmo.isDragging) {
        this.gizmo.setHoveredHandle(undefined);
      }
      return;
    }

    const ray = getControllerRay(event.source.controller, _ray);

    if (this.paletteSwatchPicker3D.isOpen) {
      const hitPalBar = this.paletteSwatchPicker3D.raycastGrabBar(ray);
      this.paletteSwatchPicker3D.setGrabBarHovered(hitPalBar);
      this.paletteSwatchPicker3D.setHovered(
        !hitPalBar && this.paletteSwatchPicker3D.raycastPicker(ray)
      );
    }

    if (this.colorPicker3D.isOpen) {
      const hitBar = this.colorPicker3D.raycastGrabBar(ray);
      this.colorPicker3D.setGrabBarHovered(hitBar);
      this.colorPicker3D.setHovered(!hitBar && this.colorPicker3D.raycastPicker(ray));
    }

    if (this.gizmo.isDragging) return;
    if (this.isEditorUiObject(hitObj)) {
      this.gizmo.setHoveredHandle(undefined);
      return;
    }
    if (this.gizmo.isGizmoHandle(hitObj)) {
      this.gizmo.setHoveredHandle(hitObj);
      return;
    }
    const gizmoHit = this.gizmo.raycastHandleWithDistance(ray);
    if (!gizmoHit) {
      this.gizmo.setHoveredHandle(undefined);
      return;
    }
    const hoveredEntity = this.findEntityForTarget(hitObj);
    const hitDist =
      hoveredEntity &&
      !this.isEntityLocked(hoveredEntity) &&
      typeof event.intersection?.distance === 'number'
        ? event.intersection.distance
        : Infinity;
    this.gizmo.setHoveredHandle(
      gizmoHit.distance <= hitDist + 0.004 ? gizmoHit.handle : undefined
    );
  }

  onHoverExit(): void {
    if (
      this.paletteSwatchPicker3D.isOpen &&
      !this.paletteSwatchPicker3D.isGrabbing
    ) {
      this.paletteSwatchPicker3D.setHovered(false);
    }
    if (
      this.paletteSwatchPicker3D.isOpen &&
      !this.paletteSwatchPicker3D.isMovingWindow
    ) {
      this.paletteSwatchPicker3D.setGrabBarHovered(false);
    }
    if (this.colorPicker3D.isOpen && !this.colorPicker3D.isGrabbing) {
      this.colorPicker3D.setHovered(false);
    }
    if (this.colorPicker3D.isOpen && !this.colorPicker3D.isMovingWindow) {
      this.colorPicker3D.setGrabBarHovered(false);
    }
    if (!this.gizmo.isDragging) {
      this.gizmo.setHoveredHandle(undefined);
    }
  }

  onKeyDown(event: xb.KeyEvent): void {
    if (textInputBridge.handleXRKeyDown(event)) {
      return;
    }
    if (this.isAnyTextFocused()) return;

    if (event.code === 'Tab') {
      void this.setMode(this.mode === 'edit' ? 'play' : 'edit');
      return;
    }

    if (!this.isLiveEditingActive || !this.selectedEntity) return;

    if (event.code === 'BracketRight') this.nudgeScale(1.1);
    else if (event.code === 'BracketLeft') this.nudgeScale(0.9);
    else if (event.code === 'KeyQ') this.nudgeRotateY(Math.PI / 18);
    else if (event.code === 'KeyE') this.nudgeRotateY(-Math.PI / 18);
  }

  private setXRBlockingKeyListenersSuspended(suspended: boolean): void {
    const inputAny = xb.core.input as unknown as {
      keyDownListeners?: Set<(e: KeyboardEvent) => void>;
      keyUpListeners?: Set<(e: KeyboardEvent) => void>;
      bindKeyDown?: (fn: (e: KeyboardEvent) => void) => void;
      bindKeyUp?: (fn: (e: KeyboardEvent) => void) => void;
      unbindKeyDown?: (fn: (e: KeyboardEvent) => void) => void;
      unbindKeyUp?: (fn: (e: KeyboardEvent) => void) => void;
    };
    if (!inputAny) return;
    if (suspended) {
      if (inputAny.keyDownListeners && inputAny.unbindKeyDown) {
        for (const fn of Array.from(inputAny.keyDownListeners)) {
          this.suspendedXbKeyDown.push(fn);
          inputAny.unbindKeyDown(fn);
        }
      }
      if (inputAny.keyUpListeners && inputAny.unbindKeyUp) {
        for (const fn of Array.from(inputAny.keyUpListeners)) {
          this.suspendedXbKeyUp.push(fn);
          inputAny.unbindKeyUp(fn);
        }
      }
    } else {
      if (inputAny.bindKeyDown) {
        for (const fn of this.suspendedXbKeyDown) inputAny.bindKeyDown(fn);
      }
      if (inputAny.bindKeyUp) {
        for (const fn of this.suspendedXbKeyUp) inputAny.bindKeyUp(fn);
      }
      this.suspendedXbKeyDown.length = 0;
      this.suspendedXbKeyUp.length = 0;
    }
  }

  onXRSessionStarted(): void {
    this.spatialKeyboard.resetHardwareSuppression();
    textInputBridge.resetHardwareKeyboardNotice();
    textInputBridge.attachCanvasGuard();
    textInputBridge.setXRPresenting(true);
    this.setXRBlockingKeyListenersSuspended(true);
    const btnWrapper = document.getElementById('XRButtonWrapper') as
      | (HTMLElement & {inert?: boolean})
      | null;
    if (btnWrapper) btnWrapper.inert = true;
    this.playerSpawnHiddenByProximity = true;
    this.playerSpawnAvatar.setSpawnVisible(false);
    if (this.selectedEntity?.id === PLAYER_SPAWN_ENTITY_ID) {
      this.selectEntity(null);
    }
    this.playModeHud.setVisible(this.mode === 'play', this.currentApp.title);
  }

  onXRSessionEnded(): void {
    textInputBridge.setXRPresenting(false);
    this.setXRBlockingKeyListenersSuspended(false);
    const btnWrapper = document.getElementById('XRButtonWrapper') as
      | (HTMLElement & {inert?: boolean})
      | null;
    if (btnWrapper) btnWrapper.inert = false;
    this.playModeHud.setVisible(this.mode === 'play', this.currentApp.title);
  }

  // Note: Intentionally do NOT implement `onObjectTouchStart` on SpatialEditorApp.
  // Adding `onObjectTouchStart` on the app root causes XR Blocks' DirectTouch to
  // register the ENTIRE scene subtree as touch candidates and compute world Box3
  // bounds on hundreds of meshes every frame (causing severe 6DOF translation lag).
  // Physical index-finger UI interactions are handled directly by `DirectFingerUIInteractor`.

  onObjectSelectStart(event: xb.SelectEvent): void {
    this.handleUnifiedSelectStart(event, true);
  }

  onSelectStart(event: xb.SelectEvent): void {
    this.handleUnifiedSelectStart(event, false);
  }

  /**
   * Single unified entry point for EVERY real WebXR pinch (`selectstart`).
   * Ignores `direct-touch` events (which are handled natively by UI menus) so
   * sliding a hand into 3D objects or gizmos NEVER causes accidental grabs!
   */
  private handleUnifiedSelectStart(
    event: xb.SelectEvent,
    fromObjectHook: boolean
  ): void {
    if (this.lastHandledSelectEvent === event) {
      return;
    }
    this.lastHandledSelectEvent = event;

    // Direct finger touches are strictly for UI panels/buttons/sliders (handled natively by UIKit)
    const sourceType = (event.source as {type?: string}).type;
    if (sourceType === 'direct-touch') {
      return;
    }

    const controller = event.source.controller;
    this.ensureControllerHooks(controller);
    this.controllerPinchHandledThisPress.add(controller);

    // 1. Direct Hand Priority (exact WebXR pinch trigger, surface + interior!)
    if (this.tryStartDirectFingertipFromSelect(controller)) {
      event.stopPropagation();
      event.stopGlobalPropagation();
      return;
    }

    if (!this.isLiveEditingActive) return;

    const ray = getControllerRay(controller, _ray);
    const hitObj = event.intersection?.object ?? event.target ?? event.surface;
    if (
      !isInteractiveTextTarget(hitObj) &&
      !isInteractiveTextTarget(event.target) &&
      !isInteractiveTextTarget(event.surface)
    ) {
      textInputBridge.blur();
    }

    // 2. Zero-UIKit 3D Color Pickers: if ray hit a picker mesh directly, ColorPicker3D.onObjectSelectStart
    // already dispatched wheel/move/footer action. Keep analytic fallback for near-edge ray grabs.
    if (
      this.colorPicker3D.isPickerObject(hitObj) ||
      this.colorPicker3D.isPickerObject(event.target) ||
      this.paletteSwatchPicker3D.isPickerObject(hitObj) ||
      this.paletteSwatchPicker3D.isPickerObject(event.target)
    ) {
      return;
    }

    if (
      !this.activePaletteColorMoveController &&
      this.paletteSwatchPicker3D.isOpen &&
      this.paletteSwatchPicker3D.isGazeInteractable &&
      this.paletteSwatchPicker3D.raycastGrabBar(ray)
    ) {
      if (this.paletteSwatchPicker3D.beginWindowMoveRay(ray)) {
        this.activePaletteColorMoveController = controller;
        event.stopPropagation();
        event.stopGlobalPropagation();
        return;
      }
    }

    if (
      !this.activePaletteColorController &&
      this.paletteSwatchPicker3D.isOpen &&
      this.paletteSwatchPicker3D.isGazeInteractable &&
      this.paletteSwatchPicker3D.raycastPicker(ray)
    ) {
      if (this.paletteSwatchPicker3D.beginRayGrab(ray, ray.origin)) {
        this.activePaletteColorController = controller;
        event.stopPropagation();
        event.stopGlobalPropagation();
        return;
      }
    }

    if (
      !this.activeColorMoveController &&
      this.colorPicker3D.isOpen &&
      this.colorPicker3D.isGazeInteractable &&
      this.colorPicker3D.raycastGrabBar(ray)
    ) {
      if (this.colorPicker3D.beginWindowMoveRay(ray)) {
        this.activeColorMoveController = controller;
        event.stopPropagation();
        event.stopGlobalPropagation();
        return;
      }
    }

    if (
      !this.activeColorController &&
      this.colorPicker3D.isOpen &&
      this.colorPicker3D.isGazeInteractable &&
      this.colorPicker3D.raycastPicker(ray)
    ) {
      if (this.colorPicker3D.beginRayGrab(ray, ray.origin)) {
        this.activeColorController = controller;
        event.stopPropagation();
        event.stopGlobalPropagation();
        return;
      }
    }

    // 4. Standard Studio UI windows, sliders & buttons (only when gaze-interactable!)
    if (
      this.isInteractableEditorUiObject(hitObj) ||
      this.isInteractableEditorUiObject(event.target) ||
      this.isInteractableEditorUiObject(event.surface)
    ) {
      return;
    }

    // 8 & 9. STRICT DEPTH-SORTED Scene Meshes vs Icon Proxies vs Transform Gizmo Handles!
    // Always selects whichever visible target (mesh or icon) is physically CLOSER
    // to the ray origin so a cube in front of a light/empty icon NEVER gets beaten
    // by the icon behind it!
    let meshEntity: EditableEntity | undefined =
      this.findEntityForTarget(hitObj) ?? this.findEntityForTarget(event.target);
    let meshHitPoint: THREE.Vector3 | undefined = meshEntity
      ? event.intersection?.point
      : undefined;
    let meshHitDistance =
      meshEntity && typeof event.intersection?.distance === 'number'
        ? event.intersection.distance
        : Infinity;

    if (!meshEntity || !Number.isFinite(meshHitDistance)) {
      const directMeshHit = this.raycastEditableEntity(ray);
      if (directMeshHit) {
        if (!meshEntity || directMeshHit.distance < meshHitDistance) {
          meshEntity = directMeshHit.entity;
          meshHitPoint = directMeshHit.point;
          meshHitDistance = directMeshHit.distance;
        }
      }
    }

    let iconEntity: EditableEntity | undefined;
    let iconHitPoint: THREE.Vector3 | undefined;
    let iconHitDistance = Infinity;
    const directIconId =
      this.sceneIcons.getEntityIdFromObject(hitObj) ??
      this.sceneIcons.getEntityIdFromObject(event.target);
    if (directIconId && typeof event.intersection?.distance === 'number') {
      iconEntity = this.entities.find((e) => e.id === directIconId);
      iconHitPoint = event.intersection.point;
      iconHitDistance = event.intersection.distance;
    } else {
      const iconHit = this.sceneIcons.raycastIconWithDistance(ray);
      if (iconHit) {
        iconEntity = this.entities.find((e) => e.id === iconHit.entityId);
        iconHitPoint = iconHit.point;
        iconHitDistance = iconHit.distance;
      }
    }

    let clickedEntity: EditableEntity | undefined;
    let entityHitPoint: THREE.Vector3 | undefined;
    let entityHitDistance = Infinity;

    if (meshEntity && iconEntity) {
      if (iconHitDistance < meshHitDistance - 0.005) {
        clickedEntity = iconEntity;
        entityHitPoint = iconHitPoint;
        entityHitDistance = iconHitDistance;
      } else {
        clickedEntity = meshEntity;
        entityHitPoint = meshHitPoint;
        entityHitDistance = meshHitDistance;
      }
    } else if (meshEntity) {
      clickedEntity = meshEntity;
      entityHitPoint = meshHitPoint;
      entityHitDistance = meshHitDistance;
    } else if (iconEntity) {
      clickedEntity = iconEntity;
      entityHitPoint = iconHitPoint;
      entityHitDistance = iconHitDistance;
    }

    if (
      !this.activeGizmoController &&
      !this.singleDragSession &&
      !this.twoHandSession &&
      !this.worldTwoHand
    ) {
      const gizmoHit = this.gizmo.raycastHandleWithDistance(ray);
      const frontmostIsGizmo =
        gizmoHit !== null &&
        (!clickedEntity ||
          this.isEntityLocked(clickedEntity) ||
          gizmoHit.distance <= entityHitDistance + 0.004 ||
          Boolean(hitObj && this.gizmo.getHandleObject(hitObj)));
      if (
        frontmostIsGizmo &&
        gizmoHit &&
        this.gizmo.beginDrag(gizmoHit.handle, ray, ray.origin)
      ) {
        this.activeGizmoController = controller;
        event.stopPropagation();
        event.stopGlobalPropagation();
        return;
      }
    }

    if (clickedEntity) {
      if (this.isEntityLocked(clickedEntity)) {
        if (
          this.isLiveEditingActive &&
          this.movementMode === 'teleport' &&
          this.freeMove.isEnabled &&
          !this.freeMove.isAiming
        ) {
          const initialDist = Number.isFinite(entityHitDistance)
            ? THREE.MathUtils.clamp(entityHitDistance, 0.7, 10.0)
            : 2.2;
          this.freeMove.beginAim(controller, ray, initialDist);
          event.stopPropagation();
        }
        return;
      }

      if (fromObjectHook) {
        event.stopPropagation();
      }
      this.startEntitySelectOrDrag(
        controller,
        ray,
        clickedEntity,
        entityHitPoint
      );
      return;
    }

    // 10. Empty-air locomotion (Edit Mode AND Paused Play Mode!)
    if (
      this.isLiveEditingActive &&
      !this.activeGizmoController &&
      !this.singleDragSession &&
      !this.twoHandSession
    ) {
      if (this.movementMode === 'freeform') {
        const side = getControllerHandSide(controller, this.handOccluder);
        if (!this.worldTwoHand) {
          if (!this.pendingWorldHand) {
            // Single-hand empty-air pinch stays passive (no 1-hand world pan so
            // Android XR system gestures never fight the scene); a second
            // empty-air pinch immediately starts two-hand pan / yaw / scale.
            this.pendingWorldHand = {controller, side};
          } else if (this.pendingWorldHand.controller !== controller) {
            const first = this.pendingWorldHand;
            this.pendingWorldHand = null;
            this.beginWorldTwoHand(
              first.controller,
              first.side,
              controller,
              side
            );
          }
        }
      } else if (
        this.movementMode === 'teleport' &&
        this.freeMove.isEnabled &&
        !this.freeMove.isAiming
      ) {
        const initialDist = event.intersection?.distance
          ? THREE.MathUtils.clamp(event.intersection.distance, 0.7, 10.0)
          : 2.2;
        this.freeMove.beginAim(controller, ray, initialDist);
      }
    }
  }

  private raycastEditableEntity(
    ray: THREE.Ray
  ): {entity: EditableEntity; point: THREE.Vector3; distance: number} | null {
    this.worldStage.updateMatrixWorld(true);
    _entityRaycaster.ray.copy(ray);
    _entityRaycaster.far = 16;

    const roots: THREE.Object3D[] = [this.sandbox.appContainer];
    if (this.isPlayerSpawnInteractable()) {
      roots.push(this.playerSpawnAvatar);
    }

    const hits = _entityRaycaster.intersectObjects(roots, true);
    for (const h of hits) {
      if (!this.isObjectEffectivelyVisible(h.object)) continue;
      const ent = this.findEntityForTarget(h.object);
      if (ent) {
        return {entity: ent, point: h.point.clone(), distance: h.distance};
      }
    }
    return null;
  }

  private startEntitySelectOrDrag(
    controller: xb.Controller,
    ray: THREE.Ray,
    clickedEntity: EditableEntity,
    intersectionPoint?: THREE.Vector3
  ): void {
    if (this.twoHandSession || this.directTwoHand) return;

    const rootEntity = this.getRootEntity(clickedEntity);
    const hierarchyNodes = this.getHierarchyNodes(rootEntity);
    const hasHierarchy = hierarchyNodes.length > 1;
    const targetEntity = this.resolveDefaultSelectionForClick(
      clickedEntity,
      rootEntity
    );

    if (this.isEntityLocked(targetEntity)) return;

    const targetWorldPos = targetEntity.object.getWorldPosition(
      new THREE.Vector3()
    );
    const hitPointB = intersectionPoint
      ? intersectionPoint.clone()
      : targetWorldPos.clone();

    // Promote to Physically-Pinned Ray Two-Hand Scale/Rotate/Move if another hand is gripping!
    if (
      this.singleDragSession &&
      this.singleDragSession.controller !== controller
    ) {
      const first = this.singleDragSession;
      this.singleDragSession = null;

      // Compute controllerA's current ray grab point so BOTH rays stay physically glued to the object!
      const rayA = getControllerRay(first.controller, _ray);
      _handDelta.subVectors(rayA.origin, first.startHandPos);
      const depthPushA = _handDelta.dot(first.startDepthAxis);
      const curDistA = THREE.MathUtils.clamp(
        first.startRayDistance + depthPushA * DEPTH_PUSH_GAIN,
        0.2,
        6.0
      );
      const hitPointA = rayA.origin
        .clone()
        .addScaledVector(rayA.direction, curDistA);

      this.beginTwoHandSession(
        first.controller,
        hitPointA,
        controller,
        hitPointB,
        first.targetEntity
      );
      return;
    }

    // Hybrid Direct + Ray Two-Hand promotion: if the other hand is already
    // direct-grabbing an object, promote cleanly into a two-hand session!
    for (const s of HAND_SIDES) {
      const otherGrab = this.directGrabs[s];
      if (
        otherGrab &&
        otherGrab.kind === 'object' &&
        otherGrab.entity &&
        otherGrab.controller !== controller
      ) {
        delete this.directGrabs[s];
        const otherHand = this.handOccluder.getHandPinchState(s);
        const hitPointA = otherHand.tracked
          ? otherHand.midpoint.clone()
          : otherGrab.startMidpoint.clone();
        this.beginTwoHandSession(
          otherGrab.controller,
          hitPointA,
          controller,
          hitPointB,
          otherGrab.entity
        );
        return;
      }
    }

    const dragPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(
      ray.direction.clone().negate(),
      hitPointB
    );
    const dragOffsetWorld = new THREE.Vector3().subVectors(
      targetWorldPos,
      hitPointB
    );
    const startRayDistance = Math.max(0.25, ray.origin.distanceTo(hitPointB));
    const scaleFactor = this.computeInteractionScaleFactor(targetEntity);

    this.singleDragSession = {
      controller,
      clickedEntity,
      targetEntity,
      rootEntity,
      hasHierarchy,
      startTimeMs: performance.now(),
      startHandPos: ray.origin.clone(),
      startDepthAxis: ray.direction.clone().normalize(),
      startRayDistance,
      startRayDir: ray.direction.clone(),
      startHitPoint: hitPointB,
      dragPlane,
      dragOffsetWorld,
      dragging: false,
      longPressOpened: false,
      longPressCancelled: this.isSecondHandPinchingOrActive(controller),
      scaleFactor,
    };
  }

  onSelecting(_event: xb.SelectEvent): void {
    // All active ray/gizmo/file/color/eyedropper drags are driven exactly once
    // per frame inside update() to avoid duplicate per-frame work and FPS drops.
  }

  onObjectSelectEnd(event: xb.SelectEvent): void {
    // CRITICAL: Never let DirectTouch collider-exit events end an active pinch grab!
    const sourceType = (event.source as {type?: string}).type;
    if (sourceType === 'direct-touch') {
      return;
    }
    if (this.handleControllerRelease(event.source.controller)) {
      event.stopPropagation();
    }
  }

  onSelectEnd(event: xb.SelectEvent): void {
    const sourceType = (event.source as {type?: string}).type;
    if (sourceType === 'direct-touch') {
      return;
    }
    this.handleControllerRelease(event.source.controller);
  }

  private handleControllerRelease(controller: xb.Controller): boolean {
    // Release direct fingertip two-hand grab
    if (
      this.directTwoHand &&
      (this.directTwoHand.controllerLeft === controller ||
        this.directTwoHand.controllerRight === controller)
    ) {
      this.finishDirectTwoHand();
      return true;
    }

    // Release direct fingertip single-hand grab
    for (const side of ['left', 'right'] as HandSide[]) {
      if (this.directGrabs[side]?.controller === controller) {
        this.endDirectGrabForSide(side);
        return true;
      }
    }

    if (this.activeEyedropperController === controller) {
      this.endColorEyedropper(true);
      return true;
    }

    if (this.activeValueScrub?.controller === controller) {
      const wasScrubbing = this.activeValueScrub.scrubbing;
      this.finishActiveValueScrub();
      return wasScrubbing;
    }

    if (this.activeFileDrag?.controller === controller) {
      this.finishActiveFileDrag();
      return true;
    }

    if (this.activePaletteColorMoveController === controller) {
      this.activePaletteColorMoveController = null;
      this.paletteSwatchPicker3D.endWindowMove();
      return true;
    }

    if (this.activePaletteColorController === controller) {
      this.activePaletteColorController = null;
      this.paletteSwatchPicker3D.endGrab();
      return true;
    }

    if (this.activeColorMoveController === controller) {
      this.activeColorMoveController = null;
      this.colorPicker3D.endWindowMove();
      return true;
    }

    if (this.activeColorController === controller) {
      this.activeColorController = null;
      this.colorPicker3D.endGrab();
      return true;
    }

    if (this.freeMove.isAiming && this.freeMove.aimController === controller) {
      const destination = this.freeMove.endAim();
      if (destination) {
        this.teleportUserToWorldPoint(destination);
      }
      return true;
    }

    if (this.activeGizmoController === controller) {
      this.finishGizmoDrag();
      return true;
    }

    if (
      this.twoHandSession &&
      (this.twoHandSession.controllerA === controller ||
        this.twoHandSession.controllerB === controller)
    ) {
      this.finishTwoHandSession();
      return true;
    }

    if (
      this.worldTwoHand &&
      (this.worldTwoHand.controllerA === controller ||
        this.worldTwoHand.controllerB === controller)
    ) {
      const remCtrl =
        this.worldTwoHand.controllerA === controller
          ? this.worldTwoHand.controllerB
          : this.worldTwoHand.controllerA;
      const remSide =
        this.worldTwoHand.controllerA === controller
          ? this.worldTwoHand.sideB
          : this.worldTwoHand.sideA;
      this.finishWorldTwoHand();
      // Record the remaining held hand passively so re-pinching with the other
      // hand seamlessly resumes two-hand navigation without 1-hand world drift.
      const remUd = remCtrl.userData as {selected?: boolean} | undefined;
      const remHand = remSide
        ? this.handOccluder.getHandPinchState(remSide)
        : null;
      const otherStillHeld =
        remUd?.selected === true ||
        Boolean(
          remHand?.tracked &&
            remHand.hasFingertips &&
            remHand.pinchDistance < DIRECT_PINCH_HOLD_DIST_M
        );
      if (otherStillHeld) {
        this.pendingWorldHand = {controller: remCtrl, side: remSide};
      }
      return true;
    }

    if (this.pendingWorldHand?.controller === controller) {
      this.pendingWorldHand = null;
    }

    if (
      this.singleDragSession &&
      this.singleDragSession.controller === controller
    ) {
      this.finishSingleDragSession();
      return true;
    }

    return false;
  }

  private isInteractableEditorUiObject(
    obj: THREE.Object3D | undefined
  ): boolean {
    if (!obj) return false;
    const gatedWindows: StudioWindowCard[] = [
      this.workspaceCard,
      this.fileManagerCard,
      this.codeFileWindowCard,
      this.githubWindowCard,
      this.phoneLinkWindowCard,
      this.hierarchyPopupCard,
      this.propertiesWindowCard,
      this.playConsoleCard,
      this.settingsWindowCard,
      this.spatialKeyboard,
    ];
    for (let i = 0; i < gatedWindows.length; i++) {
      const card = gatedWindows[i];
      if (xb.objectIsDescendantOf(obj, card)) {
        return card.isGazeInteractable;
      }
    }
    if (xb.objectIsDescendantOf(obj, this.colorPicker3D)) {
      return this.colorPicker3D.isGazeInteractable;
    }
    if (xb.objectIsDescendantOf(obj, this.paletteSwatchPicker3D)) {
      return this.paletteSwatchPicker3D.isGazeInteractable;
    }
    return (
      xb.objectIsDescendantOf(obj, this.propertiesTriggerCard) ||
      xb.objectIsDescendantOf(obj, this.lockedBadgeGroup)
    );
  }

  private isEditorUiObject(obj: THREE.Object3D | undefined): boolean {
    if (!obj) return false;
    return (
      xb.objectIsDescendantOf(obj, this.workspaceCard) ||
      xb.objectIsDescendantOf(obj, this.fileManagerCard) ||
      xb.objectIsDescendantOf(obj, this.codeFileWindowCard) ||
      xb.objectIsDescendantOf(obj, this.githubWindowCard) ||
      xb.objectIsDescendantOf(obj, this.phoneLinkWindowCard) ||
      xb.objectIsDescendantOf(obj, this.hierarchyPopupCard) ||
      xb.objectIsDescendantOf(obj, this.propertiesTriggerCard) ||
      xb.objectIsDescendantOf(obj, this.propertiesWindowCard) ||
      xb.objectIsDescendantOf(obj, this.playConsoleCard) ||
      xb.objectIsDescendantOf(obj, this.settingsWindowCard) ||
      xb.objectIsDescendantOf(obj, this.spatialKeyboard) ||
      xb.objectIsDescendantOf(obj, this.colorPicker3D) ||
      xb.objectIsDescendantOf(obj, this.paletteSwatchPicker3D) ||
      xb.objectIsDescendantOf(obj, this.lockedBadgeGroup)
    );
  }

  /**
   * Teleports the player so their **FEET** (XR local-floor Y = 0 under head X/Z)
   * land directly on the teleport marker, translating BOTH the 3D scene and
   * floating UI panels identically through space.
   */
  private teleportUserToWorldPoint(targetWorldPoint: THREE.Vector3): void {
    const cam = xb.core.renderer?.xr?.isPresenting
      ? xb.core.renderer.xr.getCamera()
      : xb.core.camera;
    if (!cam) return;
    cam.updateWorldMatrix(true, false);
    cam.getWorldPosition(_camPos);

    const dx = _camPos.x - targetWorldPoint.x;
    const dy = 0 - targetWorldPoint.y;
    const dz = _camPos.z - targetWorldPoint.z;

    this.worldStage.position.x += dx;
    this.worldStage.position.y += dy;
    this.worldStage.position.z += dz;
    this.worldStage.updateWorldMatrix(true, true);

    this.uiStage.position.x += dx;
    this.uiStage.position.y += dy;
    this.uiStage.position.z += dz;
    this.uiStage.updateWorldMatrix(true, true);

    this.syncAllPanelOverlays();
    this.sceneIcons.syncAll();
    this.syncLockedBadges();
    if (this.selectedEntity) {
      this.gizmo.syncTransforms();
      this.propertiesTriggerCard.syncToTarget(
        this.selectedEntity.object,
        this.gizmo.getCurrentScale(),
        this.worldStage.scale.x
      );
    }
    this.workspaceCard.setStatus('Teleported feet to marker.');
  }

  private handleCodeFontSizeChange(px: number): void {
    const clamped = THREE.MathUtils.clamp(Math.round(px), 11, 30);
    if (this.editorSettings.codeFontSize === clamped) return;
    this.editorSettings = {
      ...this.editorSettings,
      codeFontSize: clamped,
    };
    saveStudioSettings(this.editorSettings);
    this.workspaceCard.setCodeFontSize(clamped);
    this.codeFileWindowCard.setCodeFontSize(clamped);
    this.settingsWindowCard.syncExternalSettings(this.editorSettings);
  }

  private applyEditorSettings(next: StudioEditorSettings): void {
    this.editorSettings = {...next};
    this.editGrid.setGridSize(next.gridSize);
    this.editGrid.setGridExtent(next.gridExtent);
    this.editGrid.setGridVisible(this.mode === 'edit' && next.showGrid);
    this.gizmo.setSnapConfig({
      enabled: next.snapEnabled,
      gridSize: next.gridSize,
      angleSnapDeg: next.angleSnapDeg,
    });
    this.wristMenu.setGridSnapActive(next.snapEnabled);
    this.fovHud.setProfilingHudVisible(next.showProfilingHud);
    this.workspaceCard.setCodeFontSize(next.codeFontSize);
    this.codeFileWindowCard.setCodeFontSize(next.codeFontSize);

    const textScale = next.uiTextScale;
    const scalableCards: StudioWindowCard[] = [
      this.workspaceCard,
      this.codeFileWindowCard,
      this.githubWindowCard,
      this.phoneLinkWindowCard,
      this.playConsoleCard,
      this.settingsWindowCard,
      this.spatialKeyboard,
    ];
    for (let i = 0; i < scalableCards.length; i++) {
      scalableCards[i].applyTextScale(textScale);
    }
    this.hierarchyPopupCard.setTextScale(textScale);
    this.propertiesWindowCard.setTextScale(textScale);
    this.fileManagerCard.setTextScale(textScale);
    this.colorPicker3D.setTextScale(textScale);
    this.paletteSwatchPicker3D.setTextScale(textScale);
    this.settingsWindowCard.syncExternalSettings(this.editorSettings);
  }

  private toggleGridSnap(): void {
    this.applyEditorSettings({
      ...this.editorSettings,
      snapEnabled: !this.editorSettings.snapEnabled,
    });
    this.workspaceCard.setStatus(
      this.editorSettings.snapEnabled
        ? `Grid Snap ON (${this.editorSettings.gridSize}m / ${this.editorSettings.angleSnapDeg}°)`
        : 'Grid Snap OFF.'
    );
  }

  private toggleSettingsWindow(): void {
    if (this.settingsWindowCard.visible) {
      this.settingsWindowCard.close();
    } else {
      this.ensureAttached(this.settingsWindowCard, this.uiStage);
      this.settingsWindowCard.openNearWorkspace(this.workspaceCard);
      this.refreshHandOccluderTargets();
    }
  }

  private cycleMovementMode(): void {
    if (!this.isLiveEditingActive) return;
    const order: MovementMode[] = ['freeform', 'teleport', 'player'];
    const nextIdx = (order.indexOf(this.movementMode) + 1) % order.length;
    this.applyMovementMode(order[nextIdx], true);
  }

  private applyMovementMode(mode: MovementMode, announce: boolean): void {
    this.movementMode = mode;
    this.pendingWorldHand = null;
    this.finishWorldTwoHand();
    this.freeMove.cancelAim();

    const teleportActive = this.isLiveEditingActive && mode === 'teleport';
    this.freeMove.setEnabled(teleportActive);
    this.wristMenu.setMovementMode(mode);

    if (mode === 'player') {
      this.alignWorldToPlayerSpawn();
      this.playerSpawnHiddenByProximity = true;
      this.playerSpawnAvatar.setSpawnVisible(false);
      if (this.selectedEntity?.id === PLAYER_SPAWN_ENTITY_ID) {
        this.selectEntity(null);
      }
    } else {
      const cam = xb.core.renderer?.xr?.isPresenting
        ? xb.core.renderer.xr.getCamera()
        : (xb.core.camera ?? null);
      this.updatePlayerSpawnVisibility(cam);
    }

    if (announce) {
      const msg =
        mode === 'freeform'
          ? 'Free Form mode: pinch empty air with both hands to scale, pan & yaw-rotate the world.'
          : mode === 'teleport'
            ? 'Teleport mode: pinch empty air to aim and teleport your feet to the marker.'
            : 'Player mode: returned to Player position at 1:1 scale.';
      this.workspaceCard.setStatus(msg);
    }
  }

  private isPlayerSpawnInteractable(): boolean {
    return (
      this.isLiveEditingActive &&
      !this.playerSpawnHiddenByProximity &&
      this.playerSpawnAvatar.visible
    );
  }

  /**
   * Hides the Player Spawn indicator automatically whenever the user's head
   * camera is inside or close to the mannequin in local space (accounting for
   * height and Free Form world scale) so it never blocks vision or intercepts
   * grabs/navigation when spawning inside it.
   */
  private updatePlayerSpawnVisibility(activeCam: THREE.Camera | null): void {
    const eligible =
      this.isLiveEditingActive &&
      (this.movementMode === 'freeform' || this.movementMode === 'teleport');
    if (!eligible) {
      this.playerSpawnHiddenByProximity = true;
      this.playerSpawnAvatar.setSpawnVisible(false);
      if (this.selectedEntity?.id === PLAYER_SPAWN_ENTITY_ID) {
        this.selectEntity(null);
      }
      return;
    }

    const isSpawnSelected = this.selectedEntity?.id === PLAYER_SPAWN_ENTITY_ID;
    const activelyDraggingSpawn =
      isSpawnSelected &&
      Boolean(
        this.activeGizmoController ||
          this.gizmo.isDragging ||
          this.directGrabs.left?.kind === 'gizmo' ||
          this.directGrabs.right?.kind === 'gizmo' ||
          this.singleDragSession?.targetEntity.id === PLAYER_SPAWN_ENTITY_ID ||
          this.twoHandSession?.entity.id === PLAYER_SPAWN_ENTITY_ID ||
          this.directTwoHand?.entity.id === PLAYER_SPAWN_ENTITY_ID ||
          this.directGrabs.left?.entity?.id === PLAYER_SPAWN_ENTITY_ID ||
          this.directGrabs.right?.entity?.id === PLAYER_SPAWN_ENTITY_ID
      );

    if (!activelyDraggingSpawn) {
      if (!activeCam) {
        this.playerSpawnHiddenByProximity = true;
      } else {
        this.playerSpawnAvatar.updateWorldMatrix(true, false);
        activeCam.updateWorldMatrix(true, false);
        activeCam.getWorldPosition(_camPos);
        _worldPos.copy(_camPos);
        this.playerSpawnAvatar.worldToLocal(_worldPos);
        const localXZ = Math.hypot(_worldPos.x, _worldPos.z);
        const localY = _worldPos.y;
        const hideRadiusXZ = isSpawnSelected
          ? PLAYER_SPAWN_SELECTED_HIDE_LOCAL_XZ
          : PLAYER_SPAWN_HIDE_LOCAL_XZ;
        if (this.playerSpawnHiddenByProximity) {
          if (
            localXZ > PLAYER_SPAWN_SHOW_LOCAL_XZ ||
            localY < PLAYER_SPAWN_SHOW_LOCAL_Y_MIN ||
            localY > PLAYER_SPAWN_SHOW_LOCAL_Y_MAX
          ) {
            this.playerSpawnHiddenByProximity = false;
          }
        } else if (
          localXZ < hideRadiusXZ &&
          localY >= PLAYER_SPAWN_HIDE_LOCAL_Y_MIN &&
          localY <= PLAYER_SPAWN_HIDE_LOCAL_Y_MAX
        ) {
          this.playerSpawnHiddenByProximity = true;
        }
      }
    }

    this.playerSpawnAvatar.setSpawnVisible(!this.playerSpawnHiddenByProximity);
    if (
      !this.playerSpawnAvatar.visible &&
      this.selectedEntity?.id === PLAYER_SPAWN_ENTITY_ID
    ) {
      this.selectEntity(null);
    }
  }

  /**
   * Moves `playerSpawnAvatar` to the user's current feet XZ & horizontal gaze
   * yaw in `worldStage` local coordinates (used when pausing Play Mode so the
   * indicator marks where the player will teleport back upon Unpause).
   */
  private placePlayerSpawnAtCurrentUserPose(): void {
    const cam = xb.core.renderer?.xr?.isPresenting
      ? xb.core.renderer.xr.getCamera()
      : xb.core.camera;
    this.worldStage.updateWorldMatrix(true, false);

    let camX = 0;
    let camZ = 0;
    let camYaw = 0;
    if (cam) {
      cam.updateWorldMatrix(true, false);
      cam.getWorldPosition(_camPos);
      cam.getWorldQuaternion(_camQuat);
      camX = _camPos.x;
      camZ = _camPos.z;
      _camFwd.set(0, 0, -1).applyQuaternion(_camQuat);
      _camFwd.y = 0;
      if (_camFwd.lengthSq() > 1e-4) {
        _camFwd.normalize();
        camYaw = Math.atan2(-_camFwd.x, -_camFwd.z);
      }
    }

    _localPt.set(camX, 0, camZ);
    this.worldStage.worldToLocal(_localPt);
    this.playerSpawnAvatar.position.copy(_localPt);
    this.playerSpawnAvatar.rotation.set(0, camYaw - this.worldStage.rotation.y, 0);
    this.playerSpawnAvatar.scale.set(1, 1, 1);
    this.playerSpawnAvatar.updateWorldMatrix(true, true);
    this.playerSpawnHiddenByProximity = true;
    this.playerSpawnAvatar.setSpawnVisible(false);
  }

  /**
   * Resets `worldStage` to 1:1 scale and aligns it (along with `uiStage` at
   * 1:1 scale) so the user's feet `(cam.x, 0, cam.z)` and horizontal forward
   * gaze match the `PlayerSpawnAvatar` pose!
   */
  private alignWorldToPlayerSpawn(): void {
    const cam = xb.core.renderer?.xr?.isPresenting
      ? xb.core.renderer.xr.getCamera()
      : xb.core.camera;
    const spawn = this.playerSpawnAvatar.getSpawnPose();

    let camX = 0;
    let camZ = 0;
    let camYaw = 0;
    if (cam) {
      cam.updateWorldMatrix(true, false);
      cam.getWorldPosition(_camPos);
      cam.getWorldQuaternion(_camQuat);
      camX = _camPos.x;
      camZ = _camPos.z;
      _camFwd.set(0, 0, -1).applyQuaternion(_camQuat);
      _camFwd.y = 0;
      if (_camFwd.lengthSq() > 1e-4) {
        _camFwd.normalize();
        camYaw = Math.atan2(-_camFwd.x, -_camFwd.z);
      }
    }

    const stageYaw = camYaw - spawn.yaw;
    this.worldStage.scale.setScalar(1);
    this.worldStage.rotation.set(0, stageYaw, 0);
    const rotatedSpawn = spawn.position
      .clone()
      .applyAxisAngle(_worldUpAxis, stageYaw);
    this.worldStage.position.set(
      camX - rotatedSpawn.x,
      -rotatedSpawn.y,
      camZ - rotatedSpawn.z
    );
    this.worldStage.updateWorldMatrix(true, true);

    this.uiStage.scale.setScalar(1);
    this.uiStage.rotation.set(0, stageYaw, 0);
    this.uiStage.position.copy(this.worldStage.position);
    this.uiStage.updateWorldMatrix(true, true);

    this.syncAllPanelOverlays();
    this.sceneIcons.syncAll();
    this.syncLockedBadges();
    if (this.selectedEntity) {
      this.gizmo.syncTransforms(true);
      this.propertiesTriggerCard.syncToTarget(
        this.selectedEntity.object,
        this.gizmo.getCurrentScale(),
        this.worldStage.scale.x
      );
    }
  }

  private getWorldGrabHandPosition(
    controller: xb.Controller,
    side: HandSide | null,
    out: THREE.Vector3
  ): THREE.Vector3 {
    if (side) {
      const hand = this.handOccluder.getHandPinchState(side);
      if (hand.tracked && hand.hasFingertips) {
        return out.copy(hand.midpoint);
      }
    }
    controller.updateWorldMatrix(true, false);
    return controller.getWorldPosition(out);
  }

  private beginWorldTwoHand(
    controllerA: xb.Controller,
    sideA: HandSide | null,
    controllerB: xb.Controller,
    sideB: HandSide | null
  ): void {
    this.hierarchyPopupCard.close();
    if (this.singleDragSession) {
      this.singleDragSession.longPressCancelled = true;
    }
    for (const s of HAND_SIDES) {
      if (this.directGrabs[s]) {
        this.directGrabs[s]!.longPressCancelled = true;
      }
    }

    this.getWorldGrabHandPosition(controllerA, sideA, _posA);
    this.getWorldGrabHandPosition(controllerB, sideB, _posB);
    const dist = _posA.distanceTo(_posB);
    if (dist < 0.04) return;

    const dx = _posB.x - _posA.x;
    const dz = _posB.z - _posA.z;
    const initialYaw = Math.atan2(-dz, dx);

    this.worldTwoHand = {
      controllerA,
      controllerB,
      sideA,
      sideB,
      initialMidpoint: _posA.clone().add(_posB).multiplyScalar(0.5),
      initialDist: dist,
      lastYaw: initialYaw,
      accumulatedYaw: 0,
      initialStagePos: this.worldStage.position.clone(),
      initialStageYaw: this.worldStage.rotation.y,
      initialStageScale: this.worldStage.scale.x,
      initialUiStagePos: this.uiStage.position.clone(),
      initialUiStageYaw: this.uiStage.rotation.y,
    };
  }

  private updateWorldTwoHand(): void {
    const s = this.worldTwoHand;
    if (!s) return;

    this.getWorldGrabHandPosition(s.controllerA, s.sideA, _posA);
    this.getWorldGrabHandPosition(s.controllerB, s.sideB, _posB);
    const curDist = _posA.distanceTo(_posB);
    if (curDist < 0.025) return;

    const rawScale = s.initialStageScale * (curDist / s.initialDist);
    const newScale = THREE.MathUtils.clamp(rawScale, 0.05, 12.0);
    const actualFactor = newScale / Math.max(1e-4, s.initialStageScale);

    const dx = _posB.x - _posA.x;
    const dz = _posB.z - _posA.z;
    const horizLen = Math.hypot(dx, dz);
    if (horizLen > 0.03) {
      const curYaw = Math.atan2(-dz, dx);
      const stepDelta = Math.atan2(
        Math.sin(curYaw - s.lastYaw),
        Math.cos(curYaw - s.lastYaw)
      );
      s.accumulatedYaw += stepDelta;
      s.lastYaw = curYaw;
    }
    const deltaYaw = s.accumulatedYaw;

    _mid1.copy(_posA).add(_posB).multiplyScalar(0.5);

    // 1. Scale, pan & yaw-rotate the 3D world around the two-hand midpoint
    _offset
      .copy(s.initialStagePos)
      .sub(s.initialMidpoint)
      .applyAxisAngle(_worldUpAxis, deltaYaw)
      .multiplyScalar(actualFactor);
    this.worldStage.position.copy(_mid1).add(_offset);
    this.worldStage.rotation.set(0, s.initialStageYaw + deltaYaw, 0);
    this.worldStage.scale.setScalar(newScale);
    this.worldStage.updateWorldMatrix(true, true);

    // 2. Pan & yaw-rotate floating UI panels with the world, NEVER scaling them!
    _offset
      .copy(s.initialUiStagePos)
      .sub(s.initialMidpoint)
      .applyAxisAngle(_worldUpAxis, deltaYaw);
    this.uiStage.position.copy(_mid1).add(_offset);
    this.uiStage.rotation.set(0, s.initialUiStageYaw + deltaYaw, 0);
    this.uiStage.scale.setScalar(1);
    this.uiStage.updateWorldMatrix(true, true);

    this.syncAllPanelOverlays();
    this.sceneIcons.syncAll();
    this.syncLockedBadges();
    if (this.selectedEntity) {
      this.gizmo.syncTransforms(true);
      this.propertiesTriggerCard.syncToTarget(
        this.selectedEntity.object,
        this.gizmo.getCurrentScale(),
        this.worldStage.scale.x
      );
    }
  }

  private finishWorldTwoHand(): void {
    if (!this.worldTwoHand) return;
    this.worldTwoHand = null;
    this.syncAllPanelOverlays();
    this.sceneIcons.syncAll();
    this.syncLockedBadges();
    if (this.selectedEntity) {
      this.gizmo.syncTransforms(true);
    }
  }

  private syncAllPanelOverlays(): void {
    this.propertiesWindowCard.syncOverlayTransform();
    this.workspaceCard.syncOverlayTransform();
    this.codeFileWindowCard.syncOverlayTransform();
  }

  /**
   * Head-gaze interactability gate: in WebXR, only floating panels the player
   * is directly looking at (or actively interacting with) remain interactable
   * so background panels never steal rays, block Free Form / Teleport
   * navigation, or cost HitRegistry raycast work. On desktop (mouse cursor),
   * all panels remain interactable across the viewport.
   */
  private updatePanelGazeGating(activeCam: THREE.Camera | null): void {
    if (!this.gatedWindowsCache) {
      this.gatedWindowsCache = [
        this.workspaceCard,
        this.fileManagerCard,
        this.codeFileWindowCard,
        this.githubWindowCard,
        this.phoneLinkWindowCard,
        this.hierarchyPopupCard,
        this.propertiesWindowCard,
        this.playConsoleCard,
        this.settingsWindowCard,
        this.spatialKeyboard,
      ];
    }
    const gatedWindows = this.gatedWindowsCache;

    const isXrPresenting = Boolean(xb.core.renderer?.xr?.isPresenting);
    if (!activeCam || !isXrPresenting) {
      for (let i = 0; i < gatedWindows.length; i++) {
        gatedWindows[i].setGazeInteractable(true);
      }
      this.colorPicker3D.setGazeInteractable(true);
      this.paletteSwatchPicker3D.setGazeInteractable(true);
      return;
    }

    const now = performance.now();
    activeCam.updateWorldMatrix(true, false);
    activeCam.getWorldPosition(_camPos);
    activeCam.getWorldDirection(_camFwd);
    _gazeRay.origin.copy(_camPos);
    _gazeRay.direction.copy(_camFwd).normalize();

    const focusedCard = textInputBridge.currentTarget?.ownerCard ?? null;

    const isGazeHittingPlane = (
      obj: THREE.Object3D,
      halfW: number,
      halfH: number
    ): boolean => {
      obj.updateWorldMatrix(true, false);
      if (Math.abs(obj.matrixWorld.determinant()) < 1e-12) return false;
      _invMat.copy(obj.matrixWorld).invert();
      _gazeLocalRay.copy(_gazeRay).applyMatrix4(_invMat);
      if (!_gazeLocalRay.intersectPlane(_unitPlane, _gazeLocalHit)) return false;

      // Reject panels behind the viewer
      _worldPos.copy(_gazeLocalHit).applyMatrix4(obj.matrixWorld);
      const dist = _worldPos.distanceTo(_camPos);
      if (dist < 0.05 || dist > 10.0) return false;
      if (_offset.subVectors(_worldPos, _camPos).dot(_camFwd) <= 0) return false;

      const sx = _gazeCol0.setFromMatrixColumn(obj.matrixWorld, 0).length();
      const sy = _gazeCol1.setFromMatrixColumn(obj.matrixWorld, 1).length();
      const localXM = Math.abs(_gazeLocalHit.x) * sx;
      const localYM = Math.abs(_gazeLocalHit.y) * sy;
      const margin = 0.12 + dist * 0.1;
      return localXM <= halfW * sx + margin && localYM <= halfH * sy + margin;
    };

    for (let i = 0; i < gatedWindows.length; i++) {
      const card = gatedWindows[i];
      if (!card.visible) continue;

      const forceActive =
        card.isActivelyManipulated ||
        focusedCard === card ||
        (card === this.propertiesWindowCard &&
          Boolean(this.activeValueScrub)) ||
        (card === this.fileManagerCard && Boolean(this.activeFileDrag));

      let gazed = forceActive;
      if (!gazed) {
        const pres = xb.getUIPresentationObject(card) as
          | {size?: {peek?: () => [number, number] | undefined}}
          | undefined;
        const sz = pres?.size?.peek?.();
        const w =
          sz && Number.isFinite(sz[0]) && sz[0] > 4
            ? sz[0] * 0.001
            : typeof card.size.width === 'number'
              ? card.size.width
              : 0.48;
        const h =
          sz && Number.isFinite(sz[1]) && sz[1] > 4
            ? sz[1] * 0.001
            : typeof card.size.height === 'number'
              ? card.size.height
              : w * 0.72;
        gazed = isGazeHittingPlane(card, w * 0.5, h * 0.5);
      }

      if (gazed) {
        this.panelGazeLastSeenMs.set(card, now);
        card.setGazeInteractable(true);
      } else {
        const last = this.panelGazeLastSeenMs.get(card) ?? 0;
        card.setGazeInteractable(now - last < PANEL_GAZE_HYSTERESIS_MS);
      }
    }

    const updatePickerGaze = (
      picker: ColorPicker3D,
      forced: boolean
    ): void => {
      if (!picker.visible) return;
      const gazed =
        forced ||
        picker.isActivelyInteracting ||
        isGazeHittingPlane(picker, 0.17, 0.24);
      if (gazed) {
        this.panelGazeLastSeenMs.set(picker, now);
        picker.setGazeInteractable(true);
      } else {
        const last = this.panelGazeLastSeenMs.get(picker) ?? 0;
        picker.setGazeInteractable(now - last < PANEL_GAZE_HYSTERESIS_MS);
      }
    };

    updatePickerGaze(
      this.colorPicker3D,
      Boolean(
        this.activeColorController ||
          this.activeColorMoveController ||
          this.activeEyedropperController
      )
    );
    updatePickerGaze(
      this.paletteSwatchPicker3D,
      Boolean(
        this.activePaletteColorController ||
          this.activePaletteColorMoveController
      )
    );
  }

  /**
   * Detects fast physical thumb-index pinches directly on objects/handles even
   * if WebXR's `selectstart` event was too slow or suppressed, so a quick direct
   * pinch-and-release selects objects as effortlessly as ray tap-select.
   */
  private updateDirectPhysicalPinchFallback(
    leftHand: ReturnType<XRHandOccluder['getHandPinchState']>,
    rightHand: ReturnType<XRHandOccluder['getHandPinchState']>,
    wristTouched: boolean,
    fingerTouch: DirectFingerTouchResult
  ): void {
    const controllers = xb.core.input?.controllers as
      | xb.Controller[]
      | undefined;
    const hands: Array<{
      side: HandSide;
      hand: ReturnType<XRHandOccluder['getHandPinchState']>;
      busyUI: boolean;
    }> = [
      {
        side: 'left',
        hand: leftHand,
        busyUI: fingerTouch.leftHovering || fingerTouch.leftTouching,
      },
      {
        side: 'right',
        hand: rightHand,
        busyUI:
          fingerTouch.rightHovering ||
          fingerTouch.rightTouching ||
          wristTouched ||
          this.wristMenu.isDialActive,
      },
    ];

    for (let i = 0; i < hands.length; i++) {
      const {side, hand, busyUI} = hands[i];
      const isPinchedNow = Boolean(
        hand.tracked &&
          hand.hasFingertips &&
          hand.pinchDistance < DIRECT_PINCH_HOLD_DIST_M
      );
      const wasPinched = this.prevPhysicalPinch[side];
      this.prevPhysicalPinch[side] = isPinchedNow;

      // Fast release when physical pinch opens while still in tap-select deadzone
      if (!isPinchedNow && wasPinched) {
        const session = this.directGrabs[side];
        if (session && session.kind === 'object' && !session.dragging) {
          this.endDirectGrabForSide(side);
        }
        continue;
      }

      if (
        !isPinchedNow ||
        wasPinched ||
        busyUI ||
        !this.isLiveEditingActive ||
        this.directGrabs[side] ||
        !this.directHoverSides.has(side)
      ) {
        continue;
      }

      if (!controllers || controllers.length === 0) continue;
      let matchedCtrl: xb.Controller | null = null;
      for (let c = 0; c < controllers.length; c++) {
        if (getControllerHandSide(controllers[c], this.handOccluder) === side) {
          matchedCtrl = controllers[c];
          break;
        }
      }
      if (matchedCtrl) {
        this.ensureControllerHooks(matchedCtrl);
        if (this.tryStartDirectFingertipFromSelect(matchedCtrl)) {
          this.controllerPinchHandledThisPress.add(matchedCtrl);
        }
      }
    }
  }

  private applyGridSnapToObject(
    obj: THREE.Object3D,
    snapPos: boolean,
    snapRot: boolean,
    snapScale: boolean
  ): void {
    if (!this.editorSettings.snapEnabled) return;
    const step = Math.max(0.001, this.editorSettings.gridSize);
    if (snapPos) {
      obj.position.set(
        Math.round(obj.position.x / step) * step,
        Math.round(obj.position.y / step) * step,
        Math.round(obj.position.z / step) * step
      );
    }
    if (snapRot) {
      const angStep = THREE.MathUtils.degToRad(
        Math.max(0.1, this.editorSettings.angleSnapDeg)
      );
      _snapEuler.setFromQuaternion(obj.quaternion, 'YXZ');
      _snapEuler.x = Math.round(_snapEuler.x / angStep) * angStep;
      _snapEuler.y = Math.round(_snapEuler.y / angStep) * angStep;
      _snapEuler.z = Math.round(_snapEuler.z / angStep) * angStep;
      obj.quaternion.setFromEuler(_snapEuler);
    }
    if (snapScale) {
      const sStep = Math.max(0.001, step);
      obj.scale.set(
        Math.max(0.005, Math.round(obj.scale.x / sStep) * sStep),
        Math.max(0.005, Math.round(obj.scale.y / sStep) * sStep),
        Math.max(0.005, Math.round(obj.scale.z / sStep) * sStep)
      );
    }
  }

  private isEntityLocked(entity: EditableEntity): boolean {
    if (this.lockedEntityIds.has(entity.id)) return true;
    let parentId = entity.parentId;
    while (parentId) {
      if (this.lockedEntityIds.has(parentId)) return true;
      parentId = this.entities.find((e) => e.id === parentId)?.parentId ?? null;
    }
    return false;
  }

  private lockSelectedEntity(): void {
    const entity = this.selectedEntity;
    if (!entity) return;
    this.lockedEntityIds.add(entity.id);
    if (!this.lockedBadges.has(entity.id)) {
      const badge = new LockedObjectBadgeCard(entity.id, (id) =>
        this.unlockEntity(id)
      );
      badge.syncToObject(entity.object, this.worldStage.scale.x);
      this.lockedBadges.set(entity.id, badge);
      this.lockedBadgeGroup.add(badge);
      this.refreshHandOccluderTargets();
    }
    this.closeColorPickers();
    this.selectEntity(null);
    this.workspaceCard.setStatus(`Locked ${entity.label}.`);
  }

  private unlockEntity(entityId: string): void {
    this.lockedEntityIds.delete(entityId);
    const badge = this.lockedBadges.get(entityId);
    if (badge) {
      this.lockedBadgeGroup.remove(badge);
      this.lockedBadges.delete(entityId);
      this.refreshHandOccluderTargets();
    }
    const entity = this.entities.find((e) => e.id === entityId);
    if (entity) {
      this.selectEntity(entity);
      this.workspaceCard.setStatus(`Unlocked ${entity.label}.`);
    }
  }

  private clearAllLocks(): void {
    this.lockedEntityIds.clear();
    for (const badge of this.lockedBadges.values()) {
      this.lockedBadgeGroup.remove(badge);
    }
    this.lockedBadges.clear();
    this.refreshHandOccluderTargets();
  }

  private syncLockedBadges(): void {
    if (this.lockedBadges.size === 0) return;
    for (const [id, badge] of this.lockedBadges.entries()) {
      const entity = this.entities.find((e) => e.id === id);
      if (entity) {
        badge.visible = this.isLiveEditingActive;
        badge.syncToObject(entity.object, this.worldStage.scale.x);
      } else {
        badge.visible = false;
      }
    }
  }

  private getTimelineEntities(): EditableEntity[] {
    return [...this.entities, this.playerSpawnEntity];
  }

  private recordTimelineState(
    code: string,
    label: string,
    allowSameCode = false
  ): boolean {
    const recorded = this.timeline.record(
      code,
      label,
      captureEntityLiveStates(this.getTimelineEntities()),
      allowSameCode
    );
    this.wristMenu.setTimelineStatus(
      this.timeline.getCompactCounter(),
      this.timeline.index
    );
    return recorded;
  }

  /**
   * Instant zero-lag timeline stepping: applies live Three.js transforms &
   * material/light properties in-place (< 0.1ms) without reloading the scene or
   * dropping the user's wrist clock grab. Only reloads the sandbox when
   * crossing a structural code edit (e.g. added/removed meshes).
   */
  private stepTimeline(delta: -1 | 1): boolean {
    if (this.mode !== 'edit') return false;
    const snap = this.timeline.step(delta);
    if (!snap) return false;

    this.wristMenu.setTimelineStatus(
      this.timeline.getCompactCounter(),
      this.timeline.index
    );

    const appliedInPlace = applyEntityLiveStatesInPlace(
      this.getTimelineEntities(),
      snap.entityStates,
      PLAYER_SPAWN_SKIP_VISIBILITY_KEYS
    );
    if (appliedInPlace) {
      this.currentApp.code = snap.code;
      this.playerSpawnAvatar.updateMatrixWorld(true);
      const activeCam = xb.core.renderer?.xr?.isPresenting
        ? xb.core.renderer.xr.getCamera()
        : (xb.core.camera ?? null);
      this.updatePlayerSpawnVisibility(activeCam);
      this.sceneIcons.syncAll();
      this.syncLockedBadges();
      if (this.selectedEntity) {
        this.gizmo.syncTransforms(true);
        this.propertiesTriggerCard.syncToTarget(
          this.selectedEntity.object,
          this.gizmo.getCurrentScale(),
          this.worldStage.scale.x
        );
        this.propertiesWindowCard.refreshTransformValues(true);
        this.propertiesWindowCard.refreshLiveValues();
      }
      this.scheduleTimelineCodeFlush(snap.code);
      return true;
    }

    // Structural change (nodes added/removed): reload sandbox while keeping clock grab alive
    void this.applyTimelineStructuralReload(snap.code, snap.entityStates);
    return true;
  }

  private scheduleTimelineCodeFlush(code: string): void {
    this.pendingCodeSyncAfterScrub = code;
    if (this.timelineCodeFlushTimer !== null) {
      window.clearTimeout(this.timelineCodeFlushTimer);
    }
    this.timelineCodeFlushTimer = window.setTimeout(() => {
      this.timelineCodeFlushTimer = null;
      const latest = this.pendingCodeSyncAfterScrub;
      this.pendingCodeSyncAfterScrub = null;
      if (latest !== null) {
        this.workspaceCard.updateCodePreservingScroll(latest);
        this.fileStore.setMainFile(
          this.currentApp.title,
          latest,
          this.currentApp.url
        );
        this.workspaceCard.setStatus(
          `Timeline: ${this.timeline.getStatusText()}`
        );
      }
    }, TIMELINE_CODE_FLUSH_MS);
  }

  private async applyTimelineStructuralReload(
    code: string,
    entityStates: EntityLiveState[] = []
  ): Promise<void> {
    if (this.timelineApplying) {
      this.pendingTimelineCode = code;
      this.pendingTimelineEntityStates = entityStates;
      return;
    }
    this.timelineApplying = true;
    try {
      let nextCode: string | null = code;
      let nextStates: EntityLiveState[] = entityStates;
      while (nextCode !== null) {
        const codeToRun = nextCode;
        const statesToApply = nextStates;
        this.pendingTimelineCode = null;
        this.pendingTimelineEntityStates = null;
        this.currentApp.code = codeToRun;
        this.workspaceCard.updateCodePreservingScroll(codeToRun);
        this.fileStore.setMainFile(
          this.currentApp.title,
          codeToRun,
          this.currentApp.url
        );
        await this.executeCurrentApp('edit', {preserveCrankGrab: true});
        const spawnState = statesToApply.find(
          (st) => st.hierarchyKey === PLAYER_SPAWN_ENTITY_ID
        );
        if (spawnState) {
          this.playerSpawnAvatar.position.set(
            spawnState.position[0],
            spawnState.position[1],
            spawnState.position[2]
          );
          this.playerSpawnAvatar.quaternion.set(
            spawnState.quaternion[0],
            spawnState.quaternion[1],
            spawnState.quaternion[2],
            spawnState.quaternion[3]
          );
          this.playerSpawnAvatar.scale.set(
            spawnState.scale[0],
            spawnState.scale[1],
            spawnState.scale[2]
          );
          this.playerSpawnAvatar.updateMatrixWorld(true);
          const activeCam = xb.core.renderer?.xr?.isPresenting
            ? xb.core.renderer.xr.getCamera()
            : (xb.core.camera ?? null);
          this.updatePlayerSpawnVisibility(activeCam);
        }
        nextCode = this.pendingTimelineCode;
        nextStates = this.pendingTimelineEntityStates ?? [];
      }
    } finally {
      this.timelineApplying = false;
    }
  }

  private togglePlayPause(): void {
    if (this.mode !== 'play') return;
    const nextPaused = !this.sandbox.isPaused;
    this.sandbox.setPaused(nextPaused);
    this.wristMenu.setPaused(nextPaused);
    this.playModeHud.setPaused(nextPaused);

    if (nextPaused) {
      // Place the Player indicator at the player's current feet & gaze so the
      // user can inspect the paused world in Free Form / Teleport and get
      // teleported right back here upon pressing Continue (Unpause)!
      this.placePlayerSpawnAtCurrentUserPose();
      this.freeMove.setEnabled(this.movementMode === 'teleport');
      this.wristMenu.setMovementMode(this.movementMode);
      this.wristMenu.setGridSnapActive(this.editorSettings.snapEnabled);

      // Enter live runtime inspection & editing on the paused running instance.
      // Mutating these live Three.js objects reflects immediately upon Continue,
      // never alters currentApp.code/timeline, and resets completely upon End.
      this.entities = this.sandbox.collectLiveEntities();
      for (const entity of this.entities) {
        entity.identifier = resolveEntityIdentifier(
          this.currentApp.code,
          entity,
          this.entities
        );
        if (
          !entity.object.name &&
          entity.identifier &&
          /^(Mesh|Group|Light|Camera|Transform) #\d+$/.test(entity.label)
        ) {
          entity.label = entity.identifier.replace(/^this\./, '');
        }
      }
      this.sceneIcons.setEntities(this.entities);
      this.sceneIcons.visible = true;
      this.sceneIcons.xb = {pointerEvents: 'auto'};
      this.lockedBadgeGroup.visible = true;
      this.syncLockedBadges();
      this.propertiesWindowCard.setPausedPlayMode(true, false);
      this.ensureAttached(this.playConsoleCard, this.uiStage);
      this.playConsoleCard.openNearUser(this.sandbox.getConsoleEntries());
      this.refreshHandOccluderTargets();

      const defaultTarget =
        this.entities.find(
          (e) =>
            e.depth === 0 &&
            e.hasModel &&
            e.object.visible &&
            !this.isEntityLocked(e)
        ) ??
        this.entities.find((e) => e.object.visible && !this.isEntityLocked(e)) ??
        null;
      this.selectEntity(defaultTarget);
    } else {
      // Resume live Play Mode cleanly: cancel any pause navigation, teleport
      // user right back to the Player indicator at 1:1 scale, and keep runtime tweaks!
      this.pendingWorldHand = null;
      this.finishWorldTwoHand();
      this.freeMove.cancelAim();
      this.freeMove.setEnabled(false);
      this.closeColorPickers();
      this.activeValueScrub = null;
      if (this.activeFileDrag) {
        this.fileManagerCard.setRowDraggingVisual(this.activeFileDrag.item, false);
        this.fileManagerCard.hideDragPreview();
        this.activeFileDrag = null;
      }
      this.singleDragSession = null;
      this.twoHandSession = null;
      this.directTwoHand = null;
      delete this.directGrabs.left;
      delete this.directGrabs.right;
      this.activeGizmoController = null;
      this.activeColorController = null;
      this.activeColorMoveController = null;
      this.activePaletteColorController = null;
      this.activePaletteColorMoveController = null;
      this.gizmo.setSuppressed(false);
      textInputBridge.blur();
      this.propertiesWindowCard.setPausedPlayMode(false, false);
      this.playConsoleCard.close();
      this.propertiesWindowCard.close();
      this.hierarchyPopupCard.close();
      this.spatialKeyboard.hide();
      this.sceneIcons.visible = false;
      this.sceneIcons.xb = {pointerEvents: 'none'};
      this.lockedBadgeGroup.visible = false;
      this.hoverHighlightBox.visible = false;
      this.fingertipDotLeft.visible = false;
      this.fingertipDotRight.visible = false;
      this.selectEntity(null);
      this.playerSpawnHiddenByProximity = true;
      this.playerSpawnAvatar.setSpawnVisible(false);
      this.alignWorldToPlayerSpawn();
    }
  }

  private async exitXRSession(): Promise<void> {
    const session = xb.core.renderer?.xr?.getSession?.();
    if (session) {
      try {
        await session.end();
      } catch (err) {
        console.warn('Exit XR session failed:', err);
      }
    } else {
      this.workspaceCard.setStatus('Not currently in an immersive XR session.');
    }
  }

  private toggleGitHubWindow(): void {
    if (this.githubWindowCard.visible) {
      this.githubWindowCard.close();
    } else {
      this.ensureAttached(this.githubWindowCard, this.uiStage);
      this.githubWindowCard.openNear(this.workspaceCard);
    }
  }

  private openPhoneLinkWindow(
    anchorCard: THREE.Object3D = this.workspaceCard,
    triggerButton?: xb.UIElement | THREE.Object3D | null,
    placement: 'above' | 'left' | 'right' = 'left'
  ): void {
    this.ensureAttached(this.phoneLinkWindowCard, this.uiStage);
    this.phoneLinkWindowCard.openNear(anchorCard, triggerButton, placement);
    this.refreshHandOccluderTargets();
    if (!this.phoneHostStarted) {
      this.phoneHostStarted = true;
      void this.phoneHost.start();
    }
  }

  private togglePhoneLinkWindow(
    anchorCard: THREE.Object3D = this.workspaceCard,
    triggerButton?: xb.UIElement | THREE.Object3D | null,
    placement: 'above' | 'left' | 'right' = 'left'
  ): void {
    if (this.phoneLinkWindowCard.visible) {
      this.phoneLinkWindowCard.close();
      return;
    }
    this.openPhoneLinkWindow(anchorCard, triggerButton, placement);
  }

  private pushTargetToPhone(target: TextInputTarget | null): void {
    if (!this.phoneHost.isConnected) return;
    this.phoneHost.sendControl({
      type: 'target',
      focused: Boolean(target),
      label: target
        ? target.label || (target.multiline ? 'Code Editor' : 'Text Field')
        : '',
    });
  }

  private async exportCurrentProjectZip(): Promise<void> {
    try {
      const mainEntry = this.fileStore
        .getProjectFiles()
        .find((f) => f.isMain);
      const res = await exportProjectAsZip({
        title: this.currentApp.title || 'Untitled',
        mainFileName: mainEntry?.name || 'main.js',
        mainCode: this.workspaceCard.getCode(),
        store: this.fileStore,
      });
      this.workspaceCard.setStatus(
        `Exported ${res.fileName} (${res.fileCount} files, ${(res.sizeBytes / 1024).toFixed(1)} KB).`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.workspaceCard.setStatus(`ZIP export failed: ${msg}`, true);
    }
  }

  private async loadGitHubProject(project: GitHubOpenedProject): Promise<void> {
    const pagesBase = `https://${project.owner.toLowerCase()}.github.io/${project.repo}/`;
    const repoUrl = `https://github.com/${project.owner}/${project.repo}`;

    this.fileStore.clearNonMainFiles();
    for (const file of project.otherFiles) {
      await this.fileStore.importProjectFile(file.path, file.bytes, file.mimeType);
    }

    this.currentApp = {
      id: `gh-${project.owner}-${project.repo}`,
      title: project.title,
      url: repoUrl,
      baseUrl: pagesBase,
      code: project.mainCode,
      isLocal: false,
    };

    this.worldStage.position.set(0, 0, 0);
    this.worldStage.rotation.set(0, 0, 0);
    this.worldStage.scale.setScalar(1);
    this.uiStage.position.set(0, 0, 0);
    this.uiStage.rotation.set(0, 0, 0);
    this.uiStage.scale.setScalar(1);
    this.playerSpawnAvatar.resetPose();
    this.playerSpawnHiddenByProximity = true;
    this.playerSpawnAvatar.setSpawnVisible(false);
    this.hasSavedEditSpawn = false;
    this.clearAllLocks();
    this.workspaceCard.setAppInfo(project.title, repoUrl, project.mainCode);
    this.fileStore.setMainFile(project.mainFileName, project.mainCode, repoUrl);
    await this.setMode('edit');
    this.timeline.reset(
      project.mainCode,
      'GitHub Open',
      captureEntityLiveStates(this.getTimelineEntities())
    );
    this.wristMenu.setTimelineStatus(
      this.timeline.getCompactCounter(),
      this.timeline.index
    );
    this.workspaceCard.setStatus(
      `Opened GitHub repo ${project.owner}/${project.repo} (${project.otherFiles.length + 1} files).`
    );
  }

  private toggleFileManagerWindow(): void {
    if (this.fileManagerCard.visible) {
      this.fileManagerCard.close();
    } else {
      this.ensureAttached(this.fileManagerCard, this.uiStage);
      this.fileManagerCard.openNear(this.workspaceCard);
    }
  }

  private openStandaloneCodeFile(
    file: ProjectFileEntry,
    anchorWorldPoint?: THREE.Vector3
  ): void {
    if (typeof file.textContent !== 'string') return;
    this.ensureAttached(this.codeFileWindowCard, this.uiStage);
    this.codeFileWindowCard.openFile(
      file.id,
      file.name,
      file.textContent,
      this.fileManagerCard,
      anchorWorldPoint
    );
    this.refreshHandOccluderTargets();
  }

  private async saveStandaloneCodeFile(
    fileId: string,
    nextCode: string
  ): Promise<void> {
    const updated = this.fileStore.updateCodeFileContent(fileId, nextCode);
    if (!updated) return;
    if (updated.isMain) {
      this.workspaceCard.updateCodePreservingScroll(nextCode);
      await this.applyEditedCode(nextCode, `Edit ${updated.name}`);
    } else {
      this.workspaceCard.setStatus(`Saved ${updated.name}.`);
    }
  }

  private async insertAssetIntoCurrentApp(
    file: ProjectFileEntry
  ): Promise<void> {
    const assetUrl = file.blobUrl || file.sourceUrl;
    if (!assetUrl) return;

    const varName = sanitizeVarName(file.name);
    let snippet = '';
    if (file.kind === 'model') {
      snippet = [
        `    const ${varName} = new xb.ModelViewer({manipulation: false});`,
        `    ${varName}.name = ${JSON.stringify(file.name)};`,
        `    ${varName}.position.set(0, 1.32, -1.05);`,
        `    this.add(${varName});`,
        `    void ${varName}.load({url: ${JSON.stringify(assetUrl)}});`,
      ].join('\n');
    } else if (file.kind === 'image') {
      snippet = [
        `    const ${varName}Tex = new THREE.TextureLoader().load(${JSON.stringify(assetUrl)});`,
        `    ${varName}Tex.colorSpace = THREE.SRGBColorSpace;`,
        `    const ${varName} = new THREE.Mesh(`,
        `      new THREE.PlaneGeometry(0.55, 0.36),`,
        `      new THREE.MeshBasicMaterial({map: ${varName}Tex, side: THREE.DoubleSide})`,
        `    );`,
        `    ${varName}.name = ${JSON.stringify(file.name)};`,
        `    ${varName}.position.set(0, 1.4, -1.05);`,
        `    this.add(${varName});`,
      ].join('\n');
    } else {
      return;
    }

    const code = this.workspaceCard.getCode();
    const initMatch = code.match(/(?:async\s+)?init\s*\([^)]*\)\s*\{/);
    let nextCode: string;
    if (initMatch && initMatch.index !== undefined) {
      const insertAt = initMatch.index + initMatch[0].length;
      nextCode = `${code.slice(0, insertAt)}\n${snippet}\n${code.slice(insertAt)}`;
    } else {
      nextCode = `${code}\n\n// Imported asset: ${file.name}\n`;
    }

    this.currentApp.code = nextCode;
    this.workspaceCard.updateCodePreservingScroll(nextCode);
    this.fileStore.setMainFile(
      this.currentApp.title,
      nextCode,
      this.currentApp.url
    );
    await this.applyEditedCode(nextCode, `Add ${file.name}`);
    this.workspaceCard.setStatus(`Added ${file.name} into scene.`);
  }

  private updateSingleDragSession(): void {
    const session = this.singleDragSession;
    if (!session || !session.dragging) return;

    const ray = getControllerRay(session.controller, _ray);
    _handDelta.subVectors(ray.origin, session.startHandPos);
    const depthPush = _handDelta.dot(session.startDepthAxis);
    const desiredRayDist = THREE.MathUtils.clamp(
      session.startRayDistance + depthPush * DEPTH_PUSH_GAIN,
      0.25,
      6.0
    );

    _hit.copy(ray.origin).addScaledVector(ray.direction, desiredRayDist);
    _worldPos.copy(_hit).add(session.dragOffsetWorld);

    const targetObj = session.targetEntity.object;
    if (targetObj.parent) {
      targetObj.parent.updateWorldMatrix(true, false);
      targetObj.parent.worldToLocal(_worldPos);
    }
    targetObj.position.copy(_worldPos);
    this.applyGridSnapToObject(targetObj, true, false, false);

    this.sceneIcons.syncAll();
    this.propertiesWindowCard.refreshTransformValues();
  }

  private finishSingleDragSession(): void {
    const session = this.singleDragSession;
    if (!session) return;
    this.singleDragSession = null;

    if (session.dragging) {
      this.gizmo.setSuppressed(false);
      this.sceneIcons.syncAll();
      this.gizmo.syncTransforms(true);
      this.markPausedTransformDirty(session.targetEntity, 'translate');
      this.propertiesWindowCard.refreshTransformValues(true);
      this.commitEntityTransformToCode(session.targetEntity);
    } else if (!session.longPressOpened) {
      this.selectEntity(session.targetEntity);
    }
  }

  /**
   * Physically-pinned Ray Two-Hand ("Multi Grab"):
   * Computes a full 3-DOF orthonormal grab frame from both ray grab points and
   * controller up vectors (including wrist twist/roll) so both rays stay glued
   * to the exact points grabbed!
   */
  private beginTwoHandSession(
    controllerA: xb.Controller,
    hitPointA: THREE.Vector3,
    controllerB: xb.Controller,
    hitPointB: THREE.Vector3,
    entity: EditableEntity
  ): void {
    this.singleDragSession = null;
    delete this.directGrabs.left;
    delete this.directGrabs.right;
    this.hierarchyPopupCard.close();
    this.selectEntity(entity);
    this.gizmo.setSuppressed(true);

    const rayA = getControllerRay(controllerA, _ray);
    const rayB = getControllerRay(controllerB, _rayB);

    const startDistA = Math.max(0.2, rayA.origin.distanceTo(hitPointA));
    const startDistB = Math.max(0.2, rayB.origin.distanceTo(hitPointB));

    _posA.copy(rayA.origin).addScaledVector(rayA.direction, startDistA);
    _posB.copy(rayB.origin).addScaledVector(rayB.direction, startDistB);
    _vec1.subVectors(_posB, _posA);
    const dist = _vec1.length();
    if (dist < 0.015) return;

    controllerA.getWorldQuaternion(_ctrlQuatA);
    controllerB.getWorldQuaternion(_ctrlQuatB);
    _upA.set(0, 1, 0).applyQuaternion(_ctrlQuatA);
    _upB.set(0, 1, 0).applyQuaternion(_ctrlQuatB);
    const initialBasis = new THREE.Quaternion();
    if (!computeTwoHandBasis(_posA, _posB, _upA, _upB, initialBasis)) {
      return;
    }

    entity.object.updateWorldMatrix(true, false);
    this.twoHandSession = {
      controllerA,
      controllerB,
      startOriginA: rayA.origin.clone(),
      startAxisA: rayA.direction.clone().normalize(),
      startDistA,
      startOriginB: rayB.origin.clone(),
      startAxisB: rayB.direction.clone().normalize(),
      startDistB,
      entity,
      initialBasisQuatInv: initialBasis.invert(),
      initialDistance: dist,
      initialMidpoint: _posA.clone().add(_posB).multiplyScalar(0.5),
      initialWorldPos: entity.object.getWorldPosition(new THREE.Vector3()),
      initialWorldQuat: entity.object.getWorldQuaternion(
        new THREE.Quaternion()
      ),
      initialScale: entity.object.scale.clone(),
    };
  }

  private updateTwoHandSession(): void {
    const baseline = this.twoHandSession;
    if (!baseline) return;

    const rayA = getControllerRay(baseline.controllerA, _ray);
    const rayB = getControllerRay(baseline.controllerB, _rayB);

    _handDelta.subVectors(rayA.origin, baseline.startOriginA);
    const distA = THREE.MathUtils.clamp(
      baseline.startDistA + _handDelta.dot(baseline.startAxisA) * DEPTH_PUSH_GAIN,
      0.2,
      6.0
    );
    _handDelta.subVectors(rayB.origin, baseline.startOriginB);
    const distB = THREE.MathUtils.clamp(
      baseline.startDistB + _handDelta.dot(baseline.startAxisB) * DEPTH_PUSH_GAIN,
      0.2,
      6.0
    );

    _posA.copy(rayA.origin).addScaledVector(rayA.direction, distA);
    _posB.copy(rayB.origin).addScaledVector(rayB.direction, distB);

    _vec1.subVectors(_posB, _posA);
    const dist = _vec1.length();
    if (dist <= 1e-4) return;

    const rawFactor = dist / baseline.initialDistance;
    const clampedFactor = THREE.MathUtils.clamp(rawFactor, 0.1, 8.0);

    baseline.controllerA.getWorldQuaternion(_ctrlQuatA);
    baseline.controllerB.getWorldQuaternion(_ctrlQuatB);
    _upA.set(0, 1, 0).applyQuaternion(_ctrlQuatA);
    _upB.set(0, 1, 0).applyQuaternion(_ctrlQuatB);
    if (!computeTwoHandBasis(_posA, _posB, _upA, _upB, _curBasisQuat)) {
      return;
    }

    _deltaQuat
      .copy(_curBasisQuat)
      .multiply(baseline.initialBasisQuatInv)
      .normalize();
    _worldQuat
      .copy(_deltaQuat)
      .multiply(baseline.initialWorldQuat)
      .normalize();

    _mid1.copy(_posA).add(_posB).multiplyScalar(0.5);
    _offset
      .copy(baseline.initialWorldPos)
      .sub(baseline.initialMidpoint)
      .applyQuaternion(_deltaQuat)
      .multiplyScalar(clampedFactor);
    _worldPos.copy(_mid1).add(_offset);

    const obj = baseline.entity.object;
    if (obj.parent) {
      obj.parent.updateWorldMatrix(true, false);
      obj.parent.worldToLocal(_worldPos);
      obj.parent.getWorldQuaternion(_parentQuatInv).invert();
      obj.quaternion.copy(_parentQuatInv).multiply(_worldQuat).normalize();
    } else {
      obj.quaternion.copy(_worldQuat);
    }
    obj.position.copy(_worldPos);
    obj.scale.copy(baseline.initialScale).multiplyScalar(clampedFactor);
    this.applyGridSnapToObject(obj, true, true, true);

    this.sceneIcons.syncAll();
    this.propertiesWindowCard.refreshTransformValues();
  }

  private finishTwoHandSession(): void {
    const session = this.twoHandSession;
    if (!session) return;
    this.twoHandSession = null;
    this.gizmo.setSuppressed(false);
    this.sceneIcons.syncAll();
    this.gizmo.syncTransforms(true);
    this.markPausedTransformDirty(session.entity, 'all');
    this.propertiesWindowCard.refreshTransformValues(true);
    this.commitEntityTransformToCode(session.entity);
  }

  private finishGizmoDrag(): void {
    const dragMode = this.gizmo.getActiveDragMode();
    this.activeGizmoController = null;
    const changed = this.gizmo.endDrag();
    if (changed && this.selectedEntity) {
      this.markPausedTransformDirty(this.selectedEntity, dragMode ?? 'all');
      this.sceneIcons.syncAll();
      this.propertiesWindowCard.refreshTransformValues(true);
      this.commitEntityTransformToCode(this.selectedEntity);
    }
  }

  private markPausedTransformDirty(
    entity: EditableEntity,
    mode: 'translate' | 'rotate' | 'scale' | 'all'
  ): void {
    if (this.mode !== 'play' || !this.sandbox.isPaused) return;
    if (mode === 'translate' || mode === 'all') {
      this.propertiesWindowCard.markPausedVariableDirty(entity.id, 'position');
    }
    if (mode === 'rotate' || mode === 'all') {
      this.propertiesWindowCard.markPausedVariableDirty(entity.id, 'rotation');
    }
    if (mode === 'scale' || mode === 'all') {
      this.propertiesWindowCard.markPausedVariableDirty(entity.id, 'scale');
    }
  }

  private transferPausedVariableToProject(
    req: TransferVariableRequest
  ): boolean {
    let updated = this.currentApp.code;
    if (req.kind === 'transform' && req.transformComponent) {
      updated = syncObjectTransformComponentToCode(
        this.currentApp.code,
        req.entity,
        req.transformComponent,
        this.entities
      );
    } else if (
      req.kind === 'property' &&
      req.propertyPath &&
      req.jsValueExpression !== undefined
    ) {
      updated = syncObjectPropertyToCode(
        this.currentApp.code,
        req.entity,
        req.propertyPath,
        req.jsValueExpression,
        this.entities
      );
    } else {
      return false;
    }

    if (updated !== this.currentApp.code) {
      this.currentApp.code = updated;
      this.workspaceCard.updateCodePreservingScroll(updated);
      this.fileStore.setMainFile(
        this.currentApp.title,
        updated,
        this.currentApp.url
      );
      if (this.currentApp.isLocal) {
        saveLocalApp({
          id: this.currentApp.id,
          title: this.currentApp.title,
          description: 'Saved in XR Blocks Spatial Studio',
          url: this.currentApp.url,
          code: updated,
          isLocal: true,
        });
      }
      this.recordTimelineState(
        updated,
        `Transfer ${req.entity.label}.${req.label}`
      );
      this.workspaceCard.setStatus(
        `Transferred ${req.entity.label}.${req.label} to project.`
      );
    }
    return true;
  }

  private commitEntityTransformToCode(entity: EditableEntity): void {
    // Paused Play Mode edits mutate only the live running instance and NEVER
    // alter the project's source code, timeline, or saved files.
    if (this.mode !== 'edit') return;
    // Player Spawn is an editor-only spawn marker (not part of user JS code),
    // but its pose changes are recorded on the Timeline for full undo/redo.
    if (entity.id === PLAYER_SPAWN_ENTITY_ID) {
      const recorded = this.recordTimelineState(
        this.currentApp.code,
        'Move Player Spawn',
        true
      );
      if (recorded) {
        this.workspaceCard.setStatus('Updated Player Spawn pose.');
      }
      return;
    }
    const updated = syncObjectTransformToCode(
      this.currentApp.code,
      entity,
      this.entities
    );
    if (updated !== this.currentApp.code) {
      this.currentApp.code = updated;
      this.workspaceCard.updateCodePreservingScroll(updated);
      this.fileStore.setMainFile(
        this.currentApp.title,
        updated,
        this.currentApp.url
      );
      this.recordTimelineState(updated, `Move ${entity.label}`);
      this.workspaceCard.setStatus(
        `Synced ${entity.identifier ?? entity.label} transform.`
      );
    }
  }

  private commitEntityPropertyToCode(
    entity: EditableEntity,
    propertyPath: string,
    jsValueExpression: string
  ): void {
    // Paused Play Mode edits mutate only the live running instance and NEVER
    // alter the project's source code, timeline, or saved files.
    if (this.mode !== 'edit' || entity.id === PLAYER_SPAWN_ENTITY_ID) return;
    const updated = syncObjectPropertyToCode(
      this.currentApp.code,
      entity,
      propertyPath,
      jsValueExpression,
      this.entities
    );
    if (updated !== this.currentApp.code) {
      this.currentApp.code = updated;
      this.workspaceCard.updateCodePreservingScroll(updated);
      this.fileStore.setMainFile(
        this.currentApp.title,
        updated,
        this.currentApp.url
      );
      this.recordTimelineState(updated, `Edit ${propertyPath.split('.').pop()}`);
      this.workspaceCard.setStatus(
        `Updated ${entity.label}.${propertyPath} = ${jsValueExpression}`
      );
    }
  }

  private findEntityForTarget(
    target: THREE.Object3D | undefined
  ): EditableEntity | undefined {
    if (!target) return undefined;
    let cursor: THREE.Object3D | null = target;
    while (cursor) {
      if (
        this.isPlayerSpawnInteractable() &&
        cursor === this.playerSpawnAvatar
      ) {
        return this.playerSpawnEntity;
      }
      const found = this.entities.find((item) => item.object === cursor);
      if (found) return found;
      cursor = cursor.parent;
    }
    return undefined;
  }

  private getRootEntity(entity: EditableEntity): EditableEntity {
    return (
      this.entities.find((item) => item.id === entity.rootId) ?? entity
    );
  }

  private getHierarchyNodes(rootEntity: EditableEntity): EditableEntity[] {
    const matched = this.entities.filter(
      (item) => item.rootId === rootEntity.id
    );
    return matched.length > 0 ? matched : [rootEntity];
  }

  private getFavoriteStorageKey(rootEntity: EditableEntity): string {
    return `${this.currentApp.id}::${rootEntity.hierarchyKey}`;
  }

  private getFavoriteForHierarchy(
    rootEntity: EditableEntity
  ): EditableEntity | null {
    const favHierarchyKey =
      this.favoritesByHierarchy[this.getFavoriteStorageKey(rootEntity)];
    if (!favHierarchyKey) return null;
    return (
      this.entities.find(
        (item) =>
          item.rootId === rootEntity.id &&
          item.hierarchyKey === favHierarchyKey
      ) ?? null
    );
  }

  private resolveDefaultSelectionForClick(
    clickedEntity: EditableEntity,
    rootEntity: EditableEntity
  ): EditableEntity {
    if (
      this.selectedEntity &&
      this.selectedEntity.rootId === rootEntity.id &&
      this.selectedEntity !== rootEntity
    ) {
      return this.selectedEntity;
    }

    const favorite = this.getFavoriteForHierarchy(rootEntity);
    if (favorite) return favorite;

    const nodes = this.getHierarchyNodes(rootEntity);
    if (nodes.length > 1) {
      return rootEntity;
    }
    return clickedEntity;
  }

  private openHierarchyPopup(
    rootEntity: EditableEntity,
    anchorWorldPoint?: THREE.Vector3
  ): void {
    if (this.twoHandSession || this.directTwoHand || this.worldTwoHand) {
      return;
    }
    const nodes = this.getHierarchyNodes(rootEntity);
    const fav = this.getFavoriteForHierarchy(rootEntity);
    this.ensureAttached(this.hierarchyPopupCard, this.uiStage);
    this.hierarchyPopupCard.setTextScale(this.editorSettings.uiTextScale);
    this.hierarchyPopupCard.openForHierarchy(
      rootEntity,
      nodes,
      this.selectedEntity?.id ?? null,
      fav?.id ?? null,
      anchorWorldPoint
    );
    this.refreshHandOccluderTargets();
    this.workspaceCard.setStatus(
      nodes.length === 1
        ? `Object menu: ${rootEntity.label}.`
        : `Hierarchy: ${rootEntity.label} (${nodes.length} parts).`
    );
  }

  private toggleFavorite(
    rootEntity: EditableEntity,
    node: EditableEntity
  ): void {
    const storageKey = this.getFavoriteStorageKey(rootEntity);
    const currentFavKey = this.favoritesByHierarchy[storageKey];
    if (currentFavKey === node.hierarchyKey) {
      delete this.favoritesByHierarchy[storageKey];
      this.workspaceCard.setStatus(
        `Cleared default favorite for ${rootEntity.label}.`
      );
    } else {
      this.favoritesByHierarchy[storageKey] = node.hierarchyKey;
      this.workspaceCard.setStatus(
        `Starred ${node.label} as default click target for ${rootEntity.label}.`
      );
    }
    persistSavedFavorites(this.favoritesByHierarchy);
    const fav = this.getFavoriteForHierarchy(rootEntity);
    this.hierarchyPopupCard.refreshState(
      this.selectedEntity?.id ?? null,
      fav?.id ?? null
    );
  }

  private togglePropertiesWindow(): void {
    if (!this.selectedEntity) return;
    if (this.propertiesWindowCard.visible) {
      this.closeColorPickers();
      this.propertiesWindowCard.close();
      this.propertiesTriggerCard.setWindowOpen(false);
    } else {
      this.ensureAttached(this.propertiesWindowCard, this.uiStage);
      this.propertiesWindowCard.openForEntity(
        this.selectedEntity,
        this.propertiesTriggerCard
      );
      this.propertiesTriggerCard.setWindowOpen(true);
    }
  }

  private selectEntity(entity: EditableEntity | null): void {
    if (entity && this.isEntityLocked(entity)) {
      return;
    }
    if (
      entity?.id === PLAYER_SPAWN_ENTITY_ID &&
      !this.isPlayerSpawnInteractable()
    ) {
      return;
    }

    if (this.selectedEntity === entity) {
      if (entity) {
        this.gizmo.syncTransforms();
        this.ensureAttached(this.propertiesTriggerCard, this);
        this.propertiesTriggerCard.visible = true;
        this.propertiesTriggerCard.syncToTarget(
          entity.object,
          this.gizmo.getCurrentScale(),
          this.worldStage.scale.x
        );
      }
      return;
    }

    this.closeColorPickers();
    this.selectedEntity = entity;
    this.gizmo.setTarget(entity?.object ?? null);
    this.sceneIcons.setSelectedEntityId(entity?.id ?? null);

    if (entity) {
      this.ensureAttached(this.propertiesTriggerCard, this);
      this.propertiesTriggerCard.visible = true;
      this.propertiesTriggerCard.syncToTarget(
        entity.object,
        this.gizmo.getCurrentScale(),
        this.worldStage.scale.x
      );
      this.propertiesTriggerCard.setWindowOpen(
        this.propertiesWindowCard.visible
      );
      this.propertiesWindowCard.setEntity(entity);
    } else {
      this.propertiesTriggerCard.visible = false;
      this.propertiesTriggerCard.setWindowOpen(false);
      this.propertiesWindowCard.setEntity(null);
    }

    if (entity && this.hierarchyPopupCard.visible) {
      const root = this.getRootEntity(entity);
      const fav = this.getFavoriteForHierarchy(root);
      this.hierarchyPopupCard.refreshState(entity.id, fav?.id ?? null);
    }
  }

  private resetEntityTransform(entity: EditableEntity): void {
    entity.object.position.copy(entity.initialPose.position);
    entity.object.rotation.copy(entity.initialPose.rotation);
    entity.object.scale.copy(entity.initialPose.scale);
    this.sceneIcons.syncAll();
    this.gizmo.syncTransforms(true);
    this.markPausedTransformDirty(entity, 'all');
    this.propertiesWindowCard.refreshTransformValues(true);
    this.commitEntityTransformToCode(entity);
  }

  private nudgeScale(factor: number): void {
    const entity = this.selectedEntity;
    if (!entity) return;
    entity.object.scale.multiplyScalar(factor);
    entity.object.scale.clampScalar(0.05, 10.0);
    this.applyGridSnapToObject(entity.object, false, false, true);
    this.gizmo.syncTransforms(true);
    this.markPausedTransformDirty(entity, 'scale');
    this.propertiesWindowCard.refreshTransformValues(true);
    this.commitEntityTransformToCode(entity);
  }

  private nudgeRotateY(deltaRad: number): void {
    const entity = this.selectedEntity;
    if (!entity) return;
    const step = this.editorSettings.snapEnabled
      ? THREE.MathUtils.degToRad(Math.max(1, this.editorSettings.angleSnapDeg)) *
        Math.sign(deltaRad)
      : deltaRad;
    entity.object.rotation.y += step;
    this.applyGridSnapToObject(entity.object, false, true, false);
    this.gizmo.syncTransforms(true);
    this.markPausedTransformDirty(entity, 'rotate');
    this.propertiesWindowCard.refreshTransformValues(true);
    this.commitEntityTransformToCode(entity);
  }

  private async loadFromUrl(url: string): Promise<void> {
    this.workspaceCard.setStatus(`Loading ${url}...`);
    try {
      const loaded = await loadAppFromUrl(url);
      this.currentApp = loaded;
      this.worldStage.position.set(0, 0, 0);
      this.worldStage.rotation.set(0, 0, 0);
      this.worldStage.scale.setScalar(1);
      this.uiStage.position.set(0, 0, 0);
      this.uiStage.rotation.set(0, 0, 0);
      this.uiStage.scale.setScalar(1);
      this.playerSpawnAvatar.resetPose();
      this.playerSpawnHiddenByProximity = true;
      this.playerSpawnAvatar.setSpawnVisible(false);
      this.hasSavedEditSpawn = false;
      this.clearAllLocks();
      this.workspaceCard.setAppInfo(loaded.title, loaded.url, loaded.code);
      this.fileStore.setMainFile(loaded.title, loaded.code, loaded.url);
      await this.setMode('edit');
      this.timeline.reset(
        loaded.code,
        'Initial',
        captureEntityLiveStates(this.getTimelineEntities())
      );
      this.wristMenu.setTimelineStatus(
        this.timeline.getCompactCounter(),
        this.timeline.index
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.workspaceCard.setStatus(`Load failed: ${msg}`, true);
    }
  }

  private async reloadCurrentApp(): Promise<void> {
    await this.loadFromUrl(this.currentApp.url);
  }

  private async createFromBlueprint(blueprintId: string): Promise<void> {
    const template =
      BLUEPRINT_TEMPLATES.find((b) => b.id === blueprintId) ??
      BLUEPRINT_TEMPLATES[0];
    const slug = `${template.id}-${Date.now().toString().slice(-4)}`;
    const url = `local://${slug}`;

    this.currentApp = {
      id: slug,
      title: template.title,
      url,
      baseUrl: window.location.origin + '/',
      code: template.code,
      isLocal: true,
    };

    saveLocalApp({
      id: slug,
      title: template.title,
      description: 'Created in XR Blocks Spatial Studio',
      url,
      code: template.code,
      isLocal: true,
    });

    this.worldStage.position.set(0, 0, 0);
    this.worldStage.rotation.set(0, 0, 0);
    this.worldStage.scale.setScalar(1);
    this.uiStage.position.set(0, 0, 0);
    this.uiStage.rotation.set(0, 0, 0);
    this.uiStage.scale.setScalar(1);
    this.playerSpawnAvatar.resetPose();
    this.playerSpawnHiddenByProximity = true;
    this.playerSpawnAvatar.setSpawnVisible(false);
    this.hasSavedEditSpawn = false;
    this.clearAllLocks();
    this.workspaceCard.setAppInfo(
      this.currentApp.title,
      url,
      this.currentApp.code
    );
    this.fileStore.setMainFile(this.currentApp.title, template.code, url);
    await this.setMode('edit');
    this.timeline.reset(
      template.code,
      'New Project',
      captureEntityLiveStates(this.getTimelineEntities())
    );
    this.wristMenu.setTimelineStatus(
      this.timeline.getCompactCounter(),
      this.timeline.index
    );
    this.workspaceCard.setStatus(`Created new project (${url}).`);
  }

  private saveCurrentAsLocal(code: string): void {
    this.currentApp.code = code;
    const isCustomLocal = this.currentApp.url.startsWith('local://');
    const slug = isCustomLocal
      ? this.currentApp.id
      : `${this.currentApp.id}-${Date.now().toString().slice(-4)}`;
    const url = isCustomLocal ? this.currentApp.url : `local://${slug}`;

    this.currentApp = {
      ...this.currentApp,
      id: slug,
      url,
      code,
      isLocal: true,
    };

    saveLocalApp({
      id: slug,
      title: this.currentApp.title,
      description: 'Saved in XR Blocks Spatial Studio',
      url,
      code,
      isLocal: true,
    });

    this.workspaceCard.setAppInfo(this.currentApp.title, url, code);
    this.fileStore.setMainFile(this.currentApp.title, code, url);
    this.workspaceCard.setStatus(`Saved locally at ${url}`);
  }

  private async applyEditedCode(
    code: string,
    timelineLabel = 'Code Edit'
  ): Promise<void> {
    this.currentApp.code = code;
    this.fileStore.setMainFile(this.currentApp.title, code, this.currentApp.url);
    if (this.currentApp.isLocal) {
      saveLocalApp({
        id: this.currentApp.id,
        title: this.currentApp.title,
        description: 'Saved in XR Blocks Spatial Studio',
        url: this.currentApp.url,
        code,
        isLocal: true,
      });
    }
    await this.executeCurrentApp(this.mode);
    this.recordTimelineState(code, timelineLabel);
  }

  private async setMode(nextMode: EditorMode): Promise<void> {
    const prevMode = this.mode;
    this.mode = nextMode;
    const isEdit = nextMode === 'edit';

    this.pendingWorldHand = null;
    this.finishWorldTwoHand();
    this.propertiesWindowCard.setPausedPlayMode(false, true);
    this.wristMenu.setMode(nextMode);
    this.wristMenu.setPaused(false);
    this.playModeHud.setPaused(false);

    this.workspaceCard.setMode(nextMode);
    if (isEdit) {
      this.ensureAttached(this.workspaceCard, this.uiStage);
    }
    this.workspaceCard.visible = isEdit;
    this.sceneIcons.visible = isEdit;
    this.sceneIcons.xb = {pointerEvents: isEdit ? 'auto' : 'none'};
    this.lockedBadgeGroup.visible = isEdit;
    this.editGrid.setGridVisible(isEdit && this.editorSettings.showGrid);

    if (!isEdit) {
      if (prevMode === 'edit') {
        const pose = this.playerSpawnAvatar.getSpawnPose();
        this.savedEditSpawnPos.copy(pose.position);
        this.savedEditSpawnYaw = pose.yaw;
        this.hasSavedEditSpawn = true;
      }
      this.playerSpawnHiddenByProximity = true;
      this.playerSpawnAvatar.setSpawnVisible(false);
      this.freeMove.cancelAim();
      this.freeMove.setEnabled(false);
      this.closeColorPickers();
      this.hoverHighlightBox.visible = false;
      textInputBridge.blur();
      this.hierarchyPopupCard.close();
      this.propertiesWindowCard.close();
      this.fileManagerCard.close();
      this.codeFileWindowCard.close();
      this.playConsoleCard.close();
      this.settingsWindowCard.close();
      this.githubWindowCard.close();
      this.phoneLinkWindowCard.close();
      this.spatialKeyboard.hide();
      this.selectEntity(null);
      this.currentApp.code = this.workspaceCard.getCode();
      // Spawn the player at the Player Spawn mannequin at 1:1 scale!
      this.alignWorldToPlayerSpawn();
    } else {
      if (this.hasSavedEditSpawn) {
        this.playerSpawnAvatar.position.copy(this.savedEditSpawnPos);
        this.playerSpawnAvatar.rotation.set(0, this.savedEditSpawnYaw, 0);
        this.playerSpawnAvatar.scale.set(1, 1, 1);
        this.hasSavedEditSpawn = false;
      }
      this.playConsoleCard.close();
      this.freeMove.setEnabled(this.movementMode === 'teleport');
      this.wristMenu.setMovementMode(this.movementMode);
      const cam = xb.core.renderer?.xr?.isPresenting
        ? xb.core.renderer.xr.getCamera()
        : (xb.core.camera ?? null);
      this.updatePlayerSpawnVisibility(cam);
    }
    this.playModeHud.setVisible(!isEdit, this.currentApp.title);

    await this.executeCurrentApp(nextMode);
  }

  private async executeCurrentApp(
    targetMode: EditorMode,
    _options?: {preserveCrankGrab?: boolean}
  ): Promise<void> {
    this.pendingWorldHand = null;
    this.finishWorldTwoHand();
    this.hierarchyPopupCard.close();
    this.playConsoleCard.close();
    this.closeColorPickers();
    this.activeValueScrub = null;
    if (this.activeFileDrag) {
      this.fileManagerCard.setRowDraggingVisual(this.activeFileDrag.item, false);
      this.fileManagerCard.hideDragPreview();
      this.activeFileDrag = null;
    }
    this.fileManagerCard.clearDropHighlights();
    this.singleDragSession = null;
    this.twoHandSession = null;
    this.directTwoHand = null;
    delete this.directGrabs.left;
    delete this.directGrabs.right;
    this.activeGizmoController = null;
    this.activeColorController = null;
    this.activeColorMoveController = null;
    this.activePaletteColorController = null;
    this.activePaletteColorMoveController = null;
    this.activeEyedropperController = null;
    this.gizmo.setSuppressed(false);
    this.selectEntity(null);
    this.entities = [];
    this.sceneIcons.clearEntries();

    try {
      const result = await this.sandbox.run(this.currentApp.code, {
        mode: targetMode,
        baseUrl: this.currentApp.baseUrl,
      });

      if (targetMode === 'edit') {
        this.entities = result.entities;
        for (const entity of this.entities) {
          entity.identifier = resolveEntityIdentifier(
            this.currentApp.code,
            entity,
            this.entities
          );
          if (
            !entity.object.name &&
            entity.identifier &&
            /^(Mesh|Group|Light|Camera|Transform) #\d+$/.test(entity.label)
          ) {
            entity.label = entity.identifier.replace(/^this\./, '');
          }
        }
        this.sceneIcons.setEntities(this.entities);
        this.timeline.updateCurrentEntityStates(
          captureEntityLiveStates(this.getTimelineEntities())
        );

        for (const id of Array.from(this.lockedEntityIds)) {
          if (!this.entities.some((e) => e.id === id)) {
            this.lockedEntityIds.delete(id);
            const badge = this.lockedBadges.get(id);
            if (badge) {
              this.lockedBadgeGroup.remove(badge);
              this.lockedBadges.delete(id);
            }
          }
        }
        this.syncLockedBadges();
        this.refreshHandOccluderTargets();

        if (this.entities.length > 0) {
          const defaultRoot =
            this.entities.find(
              (e) => e.depth === 0 && e.hasModel && !this.isEntityLocked(e)
            ) ??
            this.entities.find((e) => !this.isEntityLocked(e)) ??
            null;
          if (defaultRoot) {
            const fav = this.getFavoriteForHierarchy(defaultRoot);
            this.selectEntity(
              fav && !this.isEntityLocked(fav) ? fav : defaultRoot
            );
          }
        }

        const iconCount = this.entities.filter(
          (e) => !e.hasModel && e.iconKind
        ).length;
        const envNote = result.usedVRTransition ? 'VR backdrop' : 'AR';
        this.workspaceCard.setStatus(
          `Edit - ${this.entities.length} nodes (${iconCount} icon${iconCount === 1 ? '' : 's'}) - ${envNote}`
        );
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.workspaceCard.setStatus(`Runtime error: ${msg}`, true);
      if (targetMode === 'play') {
        console.error('Play Mode runtime error:', error);
      }
    }
  }

  dispose(): void {
    if (
      this.origRendererRender &&
      xb.core.renderer instanceof THREE.WebGLRenderer
    ) {
      xb.core.renderer.render = this.origRendererRender;
      this.origRendererRender = null;
    }
    if (this.origInputGetFrame && xb.core.input) {
      (xb.core.input as unknown as {getFrame: () => unknown}).getFrame =
        this.origInputGetFrame;
      this.origInputGetFrame = null;
    }
    if (this.timelineCodeFlushTimer !== null) {
      window.clearTimeout(this.timelineCodeFlushTimer);
      this.timelineCodeFlushTimer = null;
    }
    if (this.wheelListener) {
      window.removeEventListener('wheel', this.wheelListener);
      this.wheelListener = undefined;
    }
    this.hoverHighlightGeo.dispose();
    this.hoverHighlightMat.dispose();
    this.fingertipDotGeo.dispose();
    this.fingertipDotMat.dispose();
    this.eyedropperBeamGeo.dispose();
    this.eyedropperBeamMat.dispose();
    this.eyedropperTipGeo.dispose();
    this.eyedropperTipMat.dispose();
    if (this.envRT) {
      if (xb.core.scene?.environment === this.envRT.texture) {
        xb.core.scene.environment = null;
      }
      this.envRT.dispose();
      this.envRT = null;
    }
    this.unsubSandboxConsole?.();
    this.phoneHost.dispose();
    this.assetImporter.dispose();
    textInputBridge.blur();
    this.workspaceCard.dispose();
    this.fileManagerCard.dispose();
    this.codeFileWindowCard.dispose();
    this.githubWindowCard.dispose();
    this.phoneLinkWindowCard.dispose();
    this.hierarchyPopupCard.dispose();
    this.propertiesWindowCard.dispose();
    this.colorPicker3D.dispose();
    this.paletteSwatchPicker3D.dispose();
    this.editGrid.dispose();
    this.playerSpawnAvatar.dispose();
    this.fovHud.dispose();
    this.wristMenu.dispose();
    this.fingerUI.dispose();
    this.freeMove.dispose();
    this.handOccluder.dispose();
    this.fileStore.dispose();
    this.sceneIcons.dispose();
    this.gizmo.dispose();
    void this.sandbox.dispose();
  }
}
