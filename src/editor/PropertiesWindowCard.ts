import * as THREE from 'three';
import * as xb from 'xrblocks';

import type {EditableEntity} from '../types';
import {STUDIO_COLORS} from './StudioTheme';
import {StudioButton, StudioWindowCard} from './StudioWindow';
import {
  SpatialField,
  textInputBridge,
  type TextInputTarget,
} from './TextInputBridge';
import {placeWindowNearAnchor} from './WindowPlacement';

export interface TransferVariableRequest {
  entity: EditableEntity;
  varKey: string;
  label: string;
  kind: 'transform' | 'property';
  transformComponent?: 'position' | 'rotation' | 'scale';
  propertyPath?: string;
  jsValueExpression?: string;
}

export interface PropertiesWindowCallbacks {
  onTransformChanged: (entity: EditableEntity) => void;
  onResetTransform: (entity: EditableEntity) => void;
  onPropertyChanged: (
    entity: EditableEntity,
    propertyPath: string,
    jsValueExpression: string
  ) => void;
  onTransferPausedVariable?: (req: TransferVariableRequest) => boolean;
  onOpenColorPicker: (req: {
    label: string;
    initialHex: number;
    onLiveChange: (hexInt: number) => void;
    onCommit: (hexInt: number) => void;
    anchorWorldPos: THREE.Vector3;
  }) => void;
  onValueScrubStart?: (
    controller: xb.Controller,
    scrubber: LiveValueScrubber
  ) => void;
  onClose: () => void;
}

export interface ObjectActionBarCallbacks {
  onToggleProperties: () => void;
  onLockObject: () => void;
}

export interface LiveValueScrubber {
  field?: SpatialField;
  step: number;
  sensitivity: number; // units per meter of horizontal drag
  min?: number;
  max?: number;
  getValue: () => number;
  applyLive: (nextVal: number) => void;
  commit: (finalVal: number) => void;
  setScrubbing: (active: boolean) => void;
}

const _worldPos = new THREE.Vector3();
const _camPos = new THREE.Vector3();
const _box = new THREE.Box3();
const _boxCenter = new THREE.Vector3();
const _boxSize = new THREE.Vector3();

function formatCompact(v: number): string {
  const rounded = Math.abs(v) < 0.0005 ? 0 : v;
  return Number(rounded.toFixed(3)).toString();
}

function formatDeg(rad: number): string {
  const deg = THREE.MathUtils.radToDeg(rad);
  const rounded = Math.abs(deg) < 0.05 ? 0 : deg;
  return Number(rounded.toFixed(1)).toString();
}

function parseHexColor(input: string): number | null {
  const cleaned = input.trim().replace(/^#/, '').replace(/^0x/i, '');
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return null;
  return parseInt(cleaned, 16);
}

function toHexLabel(color: THREE.Color): string {
  return `#${color.getHexString()}`;
}

function toJsHexLiteral(hexInt: number): string {
  return `0x${hexInt.toString(16).padStart(6, '0')}`;
}

const _sliderInvMat = new THREE.Matrix4();
const _sliderRay = new THREE.Ray();
const _sliderLocalRay = new THREE.Ray();
const _sliderHit = new THREE.Vector3();
const _sliderQuat = new THREE.Quaternion();
const _sliderPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);

function quantizeSlider(
  val: number,
  min: number,
  max: number,
  step: number
): number {
  const clamped = THREE.MathUtils.clamp(val, min, max);
  if (step <= 0) return clamped;
  const steps = Math.round((clamped - min) / step);
  return THREE.MathUtils.clamp(min + steps * step, min, max);
}

export interface StudioSliderOptions {
  ariaLabel: string;
  min: number;
  max: number;
  step: number;
  value: number;
  style?: Record<string, unknown>;
  onLiveInput: (value: number) => void;
  onCommit: (value: number) => void;
  onDragStateChange?: (dragging: boolean) => void;
}

/**
 * Reliable spatial slider extending `xb.UISlider` (kept exported for shared
 * UI controls and `DirectFingerUIInteractor`).
 */
export class StudioSlider extends xb.UISlider {
  private readonly liveCb: (value: number) => void;
  private readonly commitCb: (value: number) => void;
  private readonly dragStateCb?: (dragging: boolean) => void;

  private dragController: xb.Controller | null = null;
  private directDragging = false;
  private activeValue: number;
  private dragDirty = false;

  constructor(options: StudioSliderOptions) {
    const initial = quantizeSlider(
      options.value,
      options.min,
      options.max,
      options.step
    );
    super({
      ariaLabel: options.ariaLabel,
      min: options.min,
      max: options.max,
      step: options.step,
      value: initial,
      style: {
        width: '100%',
        height: 34,
        minHeight: 34,
        flexShrink: 0,
        borderRadius: 10,
        backgroundColor: 'rgba(255, 255, 255, 0.001)',
        ...(options.style ?? {}),
      },
    });
    this.liveCb = options.onLiveInput;
    this.commitCb = options.onCommit;
    this.dragStateCb = options.onDragStateChange;
    this.activeValue = initial;
    this.userData.studioSlider = this;
  }

  get isDragging(): boolean {
    return this.dragController !== null || this.directDragging;
  }

  syncExternalValue(val: number): void {
    if (this.isDragging) return;
    const next = quantizeSlider(val, this.min, this.max, this.step);
    if (Math.abs(next - this.activeValue) > 1e-5) {
      this.activeValue = next;
      this.value = next;
    }
  }

  applyDirectRatio(ratio: number): void {
    if (!this.directDragging) {
      this.directDragging = true;
      this.dragDirty = false;
      this.style.backgroundColor = 'rgba(255, 255, 255, 0.07)';
      this.dragStateCb?.(true);
    }
    this.applyRatio(ratio);
  }

  endDirectDrag(): void {
    if (!this.directDragging) return;
    this.directDragging = false;
    this.style.backgroundColor = 'rgba(255, 255, 255, 0.001)';
    this.dragStateCb?.(false);
    if (this.dragDirty) {
      this.dragDirty = false;
      this.commitCb(this.activeValue);
    }
  }

  private applyRatio(rawRatio: number): void {
    const ratio = THREE.MathUtils.clamp(rawRatio, 0, 1);
    const rawVal = this.min + ratio * (this.max - this.min);
    const next = quantizeSlider(rawVal, this.min, this.max, this.step);
    this.value = next;
    if (Math.abs(next - this.activeValue) > 1e-5 || !this.dragDirty) {
      this.activeValue = next;
      this.dragDirty = true;
      this.liveCb(next);
    }
  }

  private projectRayToRatio(ray: THREE.Ray): number | null {
    const pres = xb.getUIPresentationObject(this);
    if (!pres) return null;
    pres.updateWorldMatrix(true, false);
    if (Math.abs(pres.matrixWorld.determinant()) < 1e-12) return null;
    _sliderInvMat.copy(pres.matrixWorld).invert();
    _sliderLocalRay.copy(ray).applyMatrix4(_sliderInvMat);
    if (!_sliderLocalRay.intersectPlane(_sliderPlane, _sliderHit)) return null;
    return THREE.MathUtils.clamp(_sliderHit.x + 0.5, 0, 1);
  }

  private applyControllerRay(controller: xb.Controller): void {
    controller.updateWorldMatrix(true, false);
    controller.getWorldPosition(_sliderRay.origin);
    controller.getWorldQuaternion(_sliderQuat);
    _sliderRay.direction.set(0, 0, -1).applyQuaternion(_sliderQuat).normalize();
    const ratio = this.projectRayToRatio(_sliderRay);
    if (ratio !== null) {
      this.applyRatio(ratio);
    }
  }

  private finishRayDrag(): void {
    if (!this.dragController) return;
    this.dragController = null;
    this.style.backgroundColor = 'rgba(255, 255, 255, 0.001)';
    this.dragStateCb?.(false);
    if (this.dragDirty) {
      this.dragDirty = false;
      this.commitCb(this.activeValue);
    }
  }

  onObjectSelectStart(event: xb.SelectEvent): void {
    event.stopPropagation();
    const controller = event.source.controller;
    if (!controller) return;
    this.dragController = controller;
    this.dragDirty = false;
    this.style.backgroundColor = 'rgba(255, 255, 255, 0.07)';
    this.dragStateCb?.(true);

    if (event.intersection?.uv) {
      this.applyRatio(event.intersection.uv.x);
    } else {
      this.applyControllerRay(controller);
    }
  }

  onSelecting(event: xb.SelectEvent): void {
    if (this.dragController && event.source.controller === this.dragController) {
      this.applyControllerRay(this.dragController);
    }
  }

  onObjectSelectEnd(event: xb.SelectEvent): void {
    if (this.dragController && event.source.controller === this.dragController) {
      event.stopPropagation();
      this.finishRayDrag();
    }
  }

  onSelectEnd(event: xb.SelectEvent): void {
    if (this.dragController && event.source.controller === this.dragController) {
      this.finishRayDrag();
    }
  }

  update(): void {
    super.update();
    if (!this.dragController) return;
    const ud = this.dragController.userData as {selected?: boolean} | undefined;
    if (ud && ud.selected === false) {
      this.finishRayDrag();
      return;
    }
    this.applyControllerRay(this.dragController);
  }
}

const FLOATING_PILL_BG = STUDIO_COLORS.surface;
const FLOATING_PILL_HOVER = 'rgba(48, 52, 62, 0.94)';
const FLOATING_LOCKED_BG = 'rgba(54, 42, 16, 0.92)';
const FLOATING_LOCKED_HOVER = 'rgba(78, 58, 20, 0.96)';

/**
 * Compact world-anchored Object Action Bar floating directly above the
 * selected object with `Vars` and `Lock` actions.
 *
 * Uses `appearance: 'none'` and `size: {width: 'auto', height: 'auto'}` so
 * there is zero outer container box behind the two self-contained pill buttons.
 */
export class PropertiesTriggerCard extends xb.UICard {
  private readonly propsButton: StudioButton;
  private readonly lockButton: StudioButton;
  private readonly lastTargetMatrix = new THREE.Matrix4();
  private lastTargetRef: THREE.Object3D | null = null;
  private lastGizmoScale = Number.NaN;
  private lastWorldScale = Number.NaN;
  private cachedAnchorPos = new THREE.Vector3();
  private lastLookYaw = Number.NaN;

  constructor(callbacks: ObjectActionBarCallbacks) {
    const pillButtonStyle = {
      flexShrink: 0,
      height: 28,
      minHeight: 28,
      paddingLeft: 9,
      paddingRight: 10,
      gap: 5,
      borderRadius: 14,
      backgroundColor: FLOATING_PILL_BG,
      ':hover': {
        backgroundColor: FLOATING_PILL_HOVER,
        color: '#ffffff',
      },
      ':active': {
        backgroundColor: FLOATING_PILL_HOVER,
        color: '#ffffff',
      },
    };

    const propsButton = new StudioButton({
      label: 'Vars',
      icon: 'tune',
      variant: 'secondary',
      compact: true,
      iconSize: 13,
      fontSize: 11,
      style: pillButtonStyle,
      onClick: () => callbacks.onToggleProperties(),
    });

    const lockButton = new StudioButton({
      label: 'Lock',
      icon: 'lock',
      variant: 'secondary',
      compact: true,
      iconSize: 13,
      fontSize: 11,
      style: pillButtonStyle,
      onClick: () => callbacks.onLockObject(),
    });

    super({
      size: {width: 'auto', height: 'auto'},
      appearance: 'none',
      visible: false,
      style: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        padding: 0,
      },
      children: [propsButton, lockButton],
    });

    this.name = 'PropertiesTriggerCard';
    this.propsButton = propsButton;
    this.lockButton = lockButton;
  }

  setWindowOpen(open: boolean): void {
    this.propsButton.setLabel('Vars');
    if (open) {
      this.propsButton.setVariant('primary');
    } else {
      this.propsButton.setVariant('secondary');
      this.propsButton.style.backgroundColor = FLOATING_PILL_BG;
      this.propsButton.style[':hover'] = {
        backgroundColor: FLOATING_PILL_HOVER,
        color: '#ffffff',
      };
      this.propsButton.style[':active'] = {
        backgroundColor: FLOATING_PILL_HOVER,
        color: '#ffffff',
      };
    }
  }

  syncToTarget(
    target: THREE.Object3D,
    gizmoScale: number,
    worldScale = 1
  ): void {
    target.updateWorldMatrix(true, false);
    const s = THREE.MathUtils.clamp(
      Number.isFinite(worldScale) ? worldScale : 1,
      0.05,
      10
    );

    if (
      this.lastTargetRef !== target ||
      !this.lastTargetMatrix.equals(target.matrixWorld) ||
      Math.abs(gizmoScale - this.lastGizmoScale) > 1e-4 ||
      Math.abs(s - this.lastWorldScale) > 1e-4
    ) {
      this.lastTargetRef = target;
      this.lastTargetMatrix.copy(target.matrixWorld);
      this.lastGizmoScale = gizmoScale;
      this.lastWorldScale = s;
      target.getWorldPosition(_worldPos);

      let halfHeight = Math.max(0.03 * s, gizmoScale * 0.54);
      _boxCenter.copy(_worldPos);

      if (target instanceof xb.UICard) {
        const h =
          (typeof target.size.height === 'number'
            ? target.size.height
            : 0.36) * Math.abs(target.scale.y);
        halfHeight = Math.max(halfHeight, h * 0.5);
      } else if (!(target instanceof xb.UIElement)) {
        _box.makeEmpty();
        const singleMesh = target as THREE.Mesh;
        if (
          singleMesh.isMesh &&
          singleMesh.geometry &&
          singleMesh.children.length === 0
        ) {
          if (!singleMesh.geometry.boundingBox) {
            singleMesh.geometry.computeBoundingBox();
          }
          if (singleMesh.geometry.boundingBox) {
            _box
              .copy(singleMesh.geometry.boundingBox)
              .applyMatrix4(singleMesh.matrixWorld);
          }
        } else {
          try {
            target.updateWorldMatrix(false, true);
            _box.setFromObject(target);
          } catch {
            _box.makeEmpty();
          }
        }
        if (!_box.isEmpty()) {
          _box.getCenter(_boxCenter);
          _box.getSize(_boxSize);
          halfHeight = Math.max(halfHeight, _boxSize.y * 0.5);
        }
      }

      // Scale vertical clearance proportionally with Free Form world scale
      // while preserving a small 2.4cm floor for the pill's own half-height.
      const clearance = 0.024 + 0.105 * s;
      this.cachedAnchorPos.set(
        _boxCenter.x,
        _boxCenter.y + halfHeight + clearance,
        _boxCenter.z
      );
      this.position.copy(this.cachedAnchorPos);
      this.lastLookYaw = Number.NaN;
    }

    const camera = xb.core.renderer?.xr?.isPresenting
      ? xb.core.renderer.xr.getCamera()
      : xb.core.camera;
    if (camera) {
      camera.getWorldPosition(_camPos);
      const yaw = Math.atan2(
        _camPos.x - this.position.x,
        _camPos.z - this.position.z
      );
      if (
        !Number.isFinite(this.lastLookYaw) ||
        Math.abs(
          Math.atan2(
            Math.sin(yaw - this.lastLookYaw),
            Math.cos(yaw - this.lastLookYaw)
          )
        ) > 0.018
      ) {
        this.lastLookYaw = yaw;
        this.lookAt(_camPos.x, this.position.y, _camPos.z);
      }
    }
  }
}

/**
 * Minimal floating Unlock button rendered above a locked object in Edit Mode.
 */
export class LockedObjectBadgeCard extends xb.UICard {
  readonly entityId: string;
  private readonly lastTargetMatrix = new THREE.Matrix4();
  private lastWorldScale = Number.NaN;
  private hasSyncedOnce = false;
  private lastLookYaw = Number.NaN;

  constructor(entityId: string, onUnlock: (id: string) => void) {
    const unlockBtn = new StudioButton({
      label: 'Unlock',
      icon: 'lock_open',
      variant: 'warning',
      compact: true,
      iconSize: 13,
      fontSize: 11,
      style: {
        flexShrink: 0,
        height: 28,
        minHeight: 28,
        paddingLeft: 10,
        paddingRight: 11,
        gap: 5,
        borderRadius: 14,
        backgroundColor: FLOATING_LOCKED_BG,
        ':hover': {
          backgroundColor: FLOATING_LOCKED_HOVER,
          color: '#ffffff',
        },
        ':active': {
          backgroundColor: FLOATING_LOCKED_HOVER,
          color: '#ffffff',
        },
      },
      onClick: () => onUnlock(entityId),
    });

    super({
      size: {width: 'auto', height: 'auto'},
      appearance: 'none',
      visible: true,
      style: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 0,
      },
      children: [unlockBtn],
    });

    this.name = `LockedObjectBadge_${entityId}`;
    this.entityId = entityId;
  }

  syncToObject(target: THREE.Object3D, worldScale = 1): void {
    target.updateWorldMatrix(true, false);
    const s = THREE.MathUtils.clamp(
      Number.isFinite(worldScale) ? worldScale : 1,
      0.05,
      10
    );
    if (
      !this.hasSyncedOnce ||
      !this.lastTargetMatrix.equals(target.matrixWorld) ||
      Math.abs(s - this.lastWorldScale) > 1e-4
    ) {
      this.hasSyncedOnce = true;
      this.lastTargetMatrix.copy(target.matrixWorld);
      this.lastWorldScale = s;
      target.getWorldPosition(_worldPos);

      let halfHeight = 0.04 * s;
      _boxCenter.copy(_worldPos);
      if (!(target instanceof xb.UIElement)) {
        _box.makeEmpty();
        const singleMesh = target as THREE.Mesh;
        if (
          singleMesh.isMesh &&
          singleMesh.geometry &&
          singleMesh.children.length === 0
        ) {
          if (!singleMesh.geometry.boundingBox) {
            singleMesh.geometry.computeBoundingBox();
          }
          if (singleMesh.geometry.boundingBox) {
            _box
              .copy(singleMesh.geometry.boundingBox)
              .applyMatrix4(singleMesh.matrixWorld);
          }
        } else {
          try {
            target.updateWorldMatrix(false, true);
            _box.setFromObject(target);
          } catch {
            _box.makeEmpty();
          }
        }
        if (!_box.isEmpty()) {
          _box.getCenter(_boxCenter);
          _box.getSize(_boxSize);
          halfHeight = Math.max(0.03 * s, _boxSize.y * 0.5);
        }
      }

      const clearance = 0.024 + 0.095 * s;
      this.position.set(
        _boxCenter.x,
        _boxCenter.y + halfHeight + clearance,
        _boxCenter.z
      );
      this.lastLookYaw = Number.NaN;
    }

    const camera = xb.core.renderer?.xr?.isPresenting
      ? xb.core.renderer.xr.getCamera()
      : xb.core.camera;
    if (camera) {
      camera.getWorldPosition(_camPos);
      const yaw = Math.atan2(
        _camPos.x - this.position.x,
        _camPos.z - this.position.z
      );
      if (
        !Number.isFinite(this.lastLookYaw) ||
        Math.abs(
          Math.atan2(
            Math.sin(yaw - this.lastLookYaw),
            Math.cos(yaw - this.lastLookYaw)
          )
        ) > 0.018
      ) {
        this.lastLookYaw = yaw;
        this.lookAt(_camPos.x, this.position.y, _camPos.z);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Single-Draw-Call Canvas-Backed Vars Inspector Surface
// ---------------------------------------------------------------------------

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface VarsFieldScrubSpec {
  step: number;
  sensitivity: number;
  min?: number;
  max?: number;
  format?: (n: number) => string;
  getNumValue: () => number;
  onLiveNum: (n: number) => void;
  onCommitNum: (n: number) => void;
}

interface VarsFieldModel {
  id: string;
  ariaLabel: string;
  placeholder: string;
  value: string;
  getText: () => string;
  onCommitText: (raw: string) => void;
  scrub?: VarsFieldScrubSpec;
  scrubber?: LiveValueScrubber;
  rect: Rect;
}

interface VarsTransferMeta {
  varKey?: string;
  transferRect?: Rect;
  onTransfer?: () => void;
}

interface VarsTextRow extends VarsTransferMeta {
  kind: 'textRow';
  label: string;
  labelWidth: number;
  field: VarsFieldModel;
  rowRect: Rect;
}

interface VarsToggleRow extends VarsTransferMeta {
  kind: 'toggleRow';
  id: string;
  label: string;
  value: boolean;
  getValue: () => boolean;
  onChange: (next: boolean) => void;
  rowRect: Rect;
  toggleRect: Rect;
}

interface VarsVec3Row extends VarsTransferMeta {
  kind: 'vec3Row';
  label: string;
  fields: [VarsFieldModel, VarsFieldModel, VarsFieldModel];
  rowRect: Rect;
  axisXPositions: [number, number, number];
}

interface VarsColorRow extends VarsTransferMeta {
  kind: 'colorRow';
  id: string;
  label: string;
  colorObj: THREE.Color;
  hexText: string;
  field: VarsFieldModel;
  onOpenPicker: (anchorWorldPos: THREE.Vector3) => void;
  rowRect: Rect;
  swatchRect: Rect;
}

interface VarsSliderRow extends VarsTransferMeta {
  kind: 'sliderRow';
  id: string;
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  getValue: () => number;
  onLiveInput: (v: number) => void;
  onCommit: (v: number) => void;
  rowRect: Rect;
  trackRect: Rect;
  hitRect: Rect;
}

interface VarsButtonRow extends VarsTransferMeta {
  kind: 'buttonRow';
  id: string;
  label: string;
  onClick: () => void;
  rowRect: Rect;
  btnRect: Rect;
}

type VarsRow =
  | VarsTextRow
  | VarsToggleRow
  | VarsVec3Row
  | VarsColorRow
  | VarsSliderRow
  | VarsButtonRow;

interface VarsSection {
  title: string;
  headerY: number;
  rows: VarsRow[];
}

type VarsHitResult =
  | {kind: 'scrollbar'}
  | {kind: 'transfer'; row: VarsRow}
  | {kind: 'slider'; row: VarsSliderRow}
  | {kind: 'swatch'; row: VarsColorRow}
  | {kind: 'field'; field: VarsFieldModel}
  | {kind: 'toggle'; row: VarsToggleRow}
  | {kind: 'button'; row: VarsButtonRow}
  | {kind: 'empty'};

type VarsPressMode =
  | 'none'
  | 'scrollbar'
  | 'slider'
  | 'scroll'
  | 'scrubbing'
  | 'pendingTransfer'
  | 'pendingField'
  | 'pendingToggle'
  | 'pendingSwatch'
  | 'pendingButton'
  | 'pendingEmpty';

const DEFAULT_LOGICAL_W = 444;
const DEFAULT_LOGICAL_H = 500;
const DPI_SCALE = 2.25;
const MAX_CONTENT_TEX_H = 1800;
const LIVE_ROW_CANVAS_H = 76;
const ACTIVE_ROW_REPAINT_INTERVAL_MS = 45;
const SCROLLBAR_W = 6;
const SCROLLBAR_GUTTER = 12;
const SCROLLBAR_HIT_W = 24;
const SECTION_RADIUS = 14;
const INNER_RADIUS = 4;
const SCROLL_DRAG_THRESHOLD_PX = 10;
const FINGER_SCRUB_THRESHOLD_PX = 10;
const UI_FONT_FAMILY =
  'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

const _varsInvMat = new THREE.Matrix4();
const _varsRelMat = new THREE.Matrix4();
const _varsFinalMat = new THREE.Matrix4();
const _varsLocalPt = new THREE.Vector3();
const _varsRay = new THREE.Ray();
const _varsLocalRay = new THREE.Ray();
const _varsQuat = new THREE.Quaternion();
const _varsPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
const _ovPos = new THREE.Vector3();
const _ovQuat = new THREE.Quaternion();
const _ovScale = new THREE.Vector3();
const _ovPresPos = new THREE.Vector3();
const _ovPresQuat = new THREE.Quaternion();
const _ovPresScale = new THREE.Vector3();
const _ovNormal = new THREE.Vector3();
const NOOP_RAYCAST = (): void => {};

function emptyRect(): Rect {
  return {x: 0, y: 0, w: 0, h: 0};
}

function pointInRect(px: number, py: number, r: Rect, pad = 0): boolean {
  return (
    px >= r.x - pad &&
    px <= r.x + r.w + pad &&
    py >= r.y - pad &&
    py <= r.y + r.h + pad
  );
}

function createVarsCanvasTexture(
  canvas: HTMLCanvasElement,
  withMipmaps = true
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = withMipmaps;
  tex.minFilter = withMipmaps
    ? THREE.LinearMipmapLinearFilter
    : THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  const renderer = xb.core.renderer as THREE.WebGLRenderer | undefined;
  const maxAniso = renderer?.capabilities?.getMaxAnisotropy?.() ?? 4;
  tex.anisotropy = Math.min(4, maxAniso);
  tex.needsUpdate = true;
  return tex;
}

function traceRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  tl: number,
  tr: number,
  br: number,
  bl: number
): void {
  const maxR = Math.min(w * 0.5, h * 0.5);
  const rTL = Math.min(tl, maxR);
  const rTR = Math.min(tr, maxR);
  const rBR = Math.min(br, maxR);
  const rBL = Math.min(bl, maxR);

  ctx.beginPath();
  ctx.moveTo(x + rTL, y);
  ctx.lineTo(x + w - rTR, y);
  if (rTR > 0) ctx.quadraticCurveTo(x + w, y, x + w, y + rTR);
  ctx.lineTo(x + w, y + h - rBR);
  if (rBR > 0) ctx.quadraticCurveTo(x + w, y + h, x + w - rBR, y + h);
  ctx.lineTo(x + rBL, y + h);
  if (rBL > 0) ctx.quadraticCurveTo(x, y + h, x, y + h - rBL);
  ctx.lineTo(x, y + rTL);
  if (rTL > 0) ctx.quadraticCurveTo(x, y, x + rTL, y);
  ctx.closePath();
}

/**
 * Zero-GPU-upload UV-scrolled inspector surface for `PropertiesWindowCard`.
 *
 * - Keeps ONE empty `xb.UIPanel` strictly for Yoga layout + ray/finger hit-testing.
 * - Renders the full scrollable inspector sheet onto `contentMesh` inside
 *   `renderOverlayGroup` (mounted on the world root to respect `UICard`'s
 *   `validateUIChild` contract).
 * - Scrolling ONLY adjusts `contentTexture.offset.y` + `scrollbarThumbMesh`
 *   position (**0 GPU texture uploads, 0 canvas blits during scroll -> locked 72 FPS**).
 * - Continuous slider dragging & numeric scrubbing render ONLY the active row
 *   into a compact 444x76 `liveRowMesh` (~130 KB at 22Hz instead of 1.5+ MB),
 *   baking once back into `contentCanvas` upon release.
 */
export class VarsInspectorSurface extends xb.UIPanel {
  readonly renderOverlayGroup = new THREE.Group();

  private readonly contentCanvas: HTMLCanvasElement;
  private readonly contentCtx: CanvasRenderingContext2D;
  private contentTexture: THREE.CanvasTexture;
  private readonly contentGeo: THREE.PlaneGeometry;
  private readonly contentMat: THREE.MeshBasicMaterial;
  private readonly contentMesh: THREE.Mesh;

  private readonly liveRowCanvas: HTMLCanvasElement;
  private readonly liveRowCtx: CanvasRenderingContext2D;
  private liveRowTexture: THREE.CanvasTexture;
  private readonly liveRowGeo: THREE.PlaneGeometry;
  private readonly liveRowMat: THREE.MeshBasicMaterial;
  private readonly liveRowMesh: THREE.Mesh;

  private readonly scrollbarGeo: THREE.PlaneGeometry;
  private readonly scrollbarTrackMat: THREE.MeshBasicMaterial;
  private readonly scrollbarTrackMesh: THREE.Mesh;
  private readonly scrollbarThumbMat: THREE.MeshBasicMaterial;
  private readonly scrollbarThumbMesh: THREE.Mesh;

  private readonly onValueScrubStart?: (
    controller: xb.Controller,
    scrubber: LiveValueScrubber
  ) => void;

  private logicalW = DEFAULT_LOGICAL_W;
  private logicalH = DEFAULT_LOGICAL_H;
  private renderedContentH = DEFAULT_LOGICAL_H;
  private sections: VarsSection[] = [];
  private allFields: VarsFieldModel[] = [];
  private allSliders: VarsSliderRow[] = [];
  private allToggles: VarsToggleRow[] = [];
  private allColors: VarsColorRow[] = [];
  private readonly rowLayoutMeta = new Map<
    VarsRow,
    {rIdx: number; rowCount: number}
  >();
  private readonly fieldToRow = new Map<VarsFieldModel, VarsRow>();
  private totalContentH = 0;
  private scrollTopPx = 0;

  private hovered = false;
  private contentDirty = true;
  private liveRowDirty = false;
  private activeLiveRow: VarsRow | null = null;
  private lastLiveRowRepaintMs = 0;
  private pausedPlayMode = false;
  private dirtyVarKeys: Set<string> = new Set();
  private lastPausedSig = '';
  private textScale = 1.0;

  // Focus & text editing state
  private focusedField: VarsFieldModel | null = null;
  private editBuffer = '';
  private preEditValue = '';
  private selStart = 0;
  private selEnd = 0;
  private lastTypingRepaintMs = 0;
  private readonly targetImpl: TextInputTarget;

  // Active interaction state (ray or direct finger)
  private pressMode: VarsPressMode = 'none';
  private dragController: xb.Controller | null = null;
  private directTouchActive = false;
  private pressStartX = 0;
  private pressStartY = 0;
  private pressStartScrollTop = 0;
  private activeSlider: VarsSliderRow | null = null;
  private activeSliderDirty = false;
  private pendingTransferRow: VarsRow | null = null;
  private pendingField: VarsFieldModel | null = null;
  private pendingToggle: VarsToggleRow | null = null;
  private pendingSwatch: VarsColorRow | null = null;
  private pendingButton: VarsButtonRow | null = null;

  // Numeric scrub state (shared by ray via SpatialEditorApp and direct finger)
  private scrubbingFieldId: string | null = null;
  private directScrubField: VarsFieldModel | null = null;
  private directScrubStartVal = 0;
  private directScrubCurrentVal = 0;

  private readonly handleWindowWheel: (e: WheelEvent) => void;

  constructor(
    onValueScrubStart?: (
      controller: xb.Controller,
      scrubber: LiveValueScrubber
    ) => void
  ) {
    // CRITICAL: Non-transparent `backgroundColor` is required so XR Blocks
    // `UIKitBackend.setHitEnabled()` keeps ray hit-testing enabled on this panel!
    super({
      style: {
        position: 'relative',
        width: '100%',
        flexGrow: 1,
        flexBasis: 0,
        minHeight: 220,
        overflow: 'hidden',
        borderRadius: 12,
        backgroundColor: '#15161b',
      },
      children: [],
    });

    const contentCanvas = document.createElement('canvas');
    contentCanvas.width = Math.round(DEFAULT_LOGICAL_W * DPI_SCALE);
    contentCanvas.height = Math.round(DEFAULT_LOGICAL_H * DPI_SCALE);
    const contentCtx = contentCanvas.getContext('2d');
    if (!contentCtx) {
      throw new Error('Could not create 2D context for VarsInspectorSurface.');
    }
    const contentTexture = createVarsCanvasTexture(contentCanvas, true);

    const liveRowCanvas = document.createElement('canvas');
    liveRowCanvas.width = Math.round(DEFAULT_LOGICAL_W * DPI_SCALE);
    liveRowCanvas.height = Math.round(LIVE_ROW_CANVAS_H * DPI_SCALE);
    const liveRowCtx = liveRowCanvas.getContext('2d');
    if (!liveRowCtx) {
      throw new Error('Could not create live-row 2D context for VarsInspectorSurface.');
    }
    const liveRowTexture = createVarsCanvasTexture(liveRowCanvas, false);

    this.renderOverlayGroup.name = 'VarsInspectorRenderOverlay';
    this.renderOverlayGroup.matrixAutoUpdate = false;
    this.renderOverlayGroup.visible = false;
    this.renderOverlayGroup.xb = {pointerEvents: 'none'};

    this.contentGeo = new THREE.PlaneGeometry(1, 1);
    this.contentMat = new THREE.MeshBasicMaterial({
      map: contentTexture,
      transparent: true,
      depthTest: true,
      depthWrite: true,
      toneMapped: false,
    });
    this.contentMesh = new THREE.Mesh(this.contentGeo, this.contentMat);
    this.contentMesh.name = 'VarsInspectorContentMesh';
    this.contentMesh.renderOrder = 20;
    this.contentMesh.xb = {pointerEvents: 'none'};

    this.liveRowGeo = new THREE.PlaneGeometry(1, 1);
    this.liveRowMat = new THREE.MeshBasicMaterial({
      map: liveRowTexture,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      toneMapped: false,
    });
    this.liveRowMesh = new THREE.Mesh(this.liveRowGeo, this.liveRowMat);
    this.liveRowMesh.name = 'VarsInspectorLiveRowMesh';
    this.liveRowMesh.visible = false;
    this.liveRowMesh.renderOrder = 21;
    this.liveRowMesh.xb = {pointerEvents: 'none'};

    this.scrollbarGeo = new THREE.PlaneGeometry(1, 1);
    this.scrollbarTrackMat = new THREE.MeshBasicMaterial({
      color: 0x2a2d37,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      toneMapped: false,
    });
    this.scrollbarTrackMesh = new THREE.Mesh(
      this.scrollbarGeo,
      this.scrollbarTrackMat
    );
    this.scrollbarTrackMesh.visible = false;
    this.scrollbarTrackMesh.renderOrder = 21;
    this.scrollbarTrackMesh.xb = {pointerEvents: 'none'};

    this.scrollbarThumbMat = new THREE.MeshBasicMaterial({
      color: 0x6b7280,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      toneMapped: false,
    });
    this.scrollbarThumbMesh = new THREE.Mesh(
      this.scrollbarGeo,
      this.scrollbarThumbMat
    );
    this.scrollbarThumbMesh.visible = false;
    this.scrollbarThumbMesh.renderOrder = 22;
    this.scrollbarThumbMesh.xb = {pointerEvents: 'none'};

    this.renderOverlayGroup.add(
      this.contentMesh,
      this.liveRowMesh,
      this.scrollbarTrackMesh,
      this.scrollbarThumbMesh
    );
    this.contentMesh.raycast = NOOP_RAYCAST;
    this.liveRowMesh.raycast = NOOP_RAYCAST;
    this.scrollbarTrackMesh.raycast = NOOP_RAYCAST;
    this.scrollbarThumbMesh.raycast = NOOP_RAYCAST;

    this.name = 'VarsInspectorSurface';
    this.xb = {manipulation: false};
    this.contentCanvas = contentCanvas;
    this.contentCtx = contentCtx;
    this.contentTexture = contentTexture;
    this.liveRowCanvas = liveRowCanvas;
    this.liveRowCtx = liveRowCtx;
    this.liveRowTexture = liveRowTexture;
    this.onValueScrubStart = onValueScrubStart;

    const selfRef = this;
    this.targetImpl = {
      multiline: false,
      get label() {
        return selfRef.focusedField?.ariaLabel ?? 'Property';
      },
      get ownerCard() {
        let cursor: THREE.Object3D | null = selfRef;
        while (cursor) {
          if (cursor instanceof xb.UICard) return cursor;
          cursor = cursor.parent;
        }
        return null;
      },
      getText: () => this.editBuffer,
      getSelection: () => ({start: this.selStart, end: this.selEnd}),
      applyExternalText: (nextText, s, e) => {
        if (!this.focusedField) return;
        const clean = nextText.replace(/[\r\n]+/g, '');
        this.editBuffer = clean;
        this.selStart = THREE.MathUtils.clamp(s, 0, clean.length);
        this.selEnd = THREE.MathUtils.clamp(e, 0, clean.length);
        this.markDirty();
      },
      insertText: (text) => {
        if (!this.focusedField) return;
        const clean = text.replace(/[\r\n]+/g, '');
        const a = Math.min(this.selStart, this.selEnd);
        const b = Math.max(this.selStart, this.selEnd);
        this.editBuffer =
          this.editBuffer.slice(0, a) + clean + this.editBuffer.slice(b);
        this.selStart = a + clean.length;
        this.selEnd = this.selStart;
        textInputBridge.syncDomFromTarget();
        this.markDirty();
      },
      handleSpecialKey: (key) => this.handleFieldSpecialKey(key),
      onBridgeBlur: () => {
        const field = this.focusedField;
        if (!field) return;
        const finalText = this.editBuffer;
        this.focusedField = null;
        this.editBuffer = '';
        field.value = finalText;
        field.onCommitText(finalText);
        field.value = field.getText();
        this.clearLiveRow();
        this.markDirty();
      },
    };

    this.handleWindowWheel = (e: WheelEvent) => {
      if (!this.hovered && !this.focusedField) return;
      if (!this.isEffectivelyVisible()) return;
      e.preventDefault();
      this.scrollBy(e.deltaY * 0.65);
    };
    window.addEventListener('wheel', this.handleWindowWheel, {passive: false});
  }

  setSections(sections: VarsSection[], resetScroll = false): void {
    this.blurFocusedField(false);
    this.cancelActiveInteraction();

    this.sections = sections;
    this.allFields = [];
    this.allSliders = [];
    this.allToggles = [];
    this.allColors = [];
    this.rowLayoutMeta.clear();
    this.fieldToRow.clear();

    for (const sec of sections) {
      const rowCount = sec.rows.length;
      for (let rIdx = 0; rIdx < rowCount; rIdx++) {
        const row = sec.rows[rIdx];
        this.rowLayoutMeta.set(row, {rIdx, rowCount});
        if (row.kind === 'textRow') {
          this.registerField(row.field, row);
        } else if (row.kind === 'vec3Row') {
          this.registerField(row.fields[0], row);
          this.registerField(row.fields[1], row);
          this.registerField(row.fields[2], row);
        } else if (row.kind === 'colorRow') {
          this.registerField(row.field, row);
          this.allColors.push(row);
        } else if (row.kind === 'sliderRow') {
          this.allSliders.push(row);
        } else if (row.kind === 'toggleRow') {
          this.allToggles.push(row);
        }
      }
    }

    this.computeLayout();
    if (resetScroll) {
      this.scrollTopPx = 0;
    } else {
      this.scrollTopPx = THREE.MathUtils.clamp(
        this.scrollTopPx,
        0,
        this.getMaxScrollTop()
      );
    }
    this.markDirty();
  }

  setPausedTransferState(
    pausedPlayMode: boolean,
    dirtyVarKeys: Set<string>
  ): void {
    const sig = `${pausedPlayMode ? '1' : '0'}:${Array.from(dirtyVarKeys).sort().join(',')}`;
    if (sig === this.lastPausedSig) return;
    this.lastPausedSig = sig;
    this.pausedPlayMode = pausedPlayMode;
    this.dirtyVarKeys = dirtyVarKeys;
    this.computeLayout();
    if (this.activeLiveRow) {
      this.liveRowDirty = true;
    } else {
      this.contentDirty = true;
    }
  }

  private isRowTransferable(row: VarsRow): boolean {
    return (
      this.pausedPlayMode &&
      Boolean(row.varKey) &&
      Boolean(row.onTransfer) &&
      this.dirtyVarKeys.has(row.varKey!)
    );
  }

  private registerField(field: VarsFieldModel, ownerRow: VarsRow): void {
    if (field.scrub) {
      const scrub = field.scrub;
      const fmt = scrub.format ?? formatCompact;
      const applyQuantized = (raw: number): number => {
        let v = raw;
        if (scrub.min !== undefined) v = Math.max(scrub.min, v);
        if (scrub.max !== undefined) v = Math.min(scrub.max, v);
        if (scrub.step > 0) {
          v = Math.round(v / scrub.step) * scrub.step;
        }
        return v;
      };
      field.scrubber = {
        step: scrub.step,
        sensitivity: scrub.sensitivity,
        min: scrub.min,
        max: scrub.max,
        getValue: scrub.getNumValue,
        applyLive: (nextVal: number) => {
          const v = applyQuantized(nextVal);
          field.value = fmt(v);
          scrub.onLiveNum(v);
          this.markLiveRowDirty(ownerRow);
        },
        commit: (finalVal: number) => {
          const v = applyQuantized(finalVal);
          field.value = fmt(v);
          scrub.onCommitNum(v);
          field.value = field.getText();
          this.clearLiveRow();
          this.markDirty();
        },
        setScrubbing: (active: boolean) => {
          this.scrubbingFieldId = active ? field.id : null;
          if (active && this.pressMode === 'pendingField') {
            this.pressMode = 'scrubbing';
          }
          if (active) {
            this.activateLiveRow(ownerRow);
          } else {
            this.clearLiveRow();
            this.markDirty();
          }
        },
      };
    }
    this.fieldToRow.set(field, ownerRow);
    this.allFields.push(field);
  }

  private activateLiveRow(row: VarsRow): void {
    this.activeLiveRow = row;
    this.liveRowDirty = true;
    this.lastLiveRowRepaintMs = 0;
  }

  private markLiveRowDirty(row: VarsRow): void {
    if (this.activeLiveRow === row) {
      this.liveRowDirty = true;
    } else {
      this.markDirty();
    }
  }

  private clearLiveRow(): void {
    this.activeLiveRow = null;
    this.liveRowDirty = false;
    this.liveRowMesh.visible = false;
  }

  getScrollTop(): number {
    return this.scrollTopPx;
  }

  setScrollTop(offset: number): void {
    const next = THREE.MathUtils.clamp(offset, 0, this.getMaxScrollTop());
    if (Math.abs(next - this.scrollTopPx) > 0.25) {
      this.scrollTopPx = next;
      // Zero GPU texture upload! Just shift UV offset + scrollbar thumb mesh.
      this.syncScrollUVAndScrollbar();
    }
  }

  scrollBy(deltaY: number): void {
    this.setScrollTop(this.scrollTopPx + deltaY);
  }

  syncAllLiveValues(): void {
    let changed = false;

    for (let i = 0; i < this.allFields.length; i++) {
      const f = this.allFields[i];
      if (this.focusedField === f || this.scrubbingFieldId === f.id) continue;
      const fresh = f.getText();
      if (fresh !== f.value) {
        f.value = fresh;
        changed = true;
      }
    }

    for (let i = 0; i < this.allSliders.length; i++) {
      const s = this.allSliders[i];
      if (this.activeSlider === s) continue;
      const fresh = quantizeSlider(s.getValue(), s.min, s.max, s.step);
      if (Math.abs(fresh - s.value) > 1e-5) {
        s.value = fresh;
        changed = true;
      }
    }

    for (let i = 0; i < this.allToggles.length; i++) {
      const t = this.allToggles[i];
      const fresh = t.getValue();
      if (fresh !== t.value) {
        t.value = fresh;
        changed = true;
      }
    }

    for (let i = 0; i < this.allColors.length; i++) {
      const c = this.allColors[i];
      const freshHex = toHexLabel(c.colorObj);
      if (freshHex !== c.hexText) {
        c.hexText = freshHex;
        if (this.focusedField !== c.field) {
          c.field.value = freshHex;
        }
        changed = true;
      }
    }

    if (changed) {
      this.markDirty();
    }
  }

  setTextScale(scale: number): void {
    const clamped = THREE.MathUtils.clamp(scale, 0.75, 1.45);
    if (Math.abs(clamped - this.textScale) < 1e-4) return;
    this.textScale = clamped;
    this.contentDirty = true;
    if (this.activeLiveRow) this.liveRowDirty = true;
  }

  private fontPx(base: number): number {
    return Math.max(8, Math.round(base * this.textScale));
  }

  markDirty(): void {
    if (this.activeLiveRow) {
      this.liveRowDirty = true;
      return;
    }
    this.contentDirty = true;
  }

  blurFocusedField(commit = true): void {
    if (!this.focusedField) return;
    if (!commit) {
      this.editBuffer = this.preEditValue;
    }
    textInputBridge.blur(this.targetImpl);
  }

  private focusField(field: VarsFieldModel): void {
    if (this.focusedField === field) {
      this.selStart = 0;
      this.selEnd = this.editBuffer.length;
      textInputBridge.focus(this.targetImpl);
      textInputBridge.syncDomFromTarget();
      this.markDirty();
      return;
    }
    if (this.focusedField) {
      textInputBridge.blur(this.targetImpl);
    }
    this.focusedField = field;
    this.preEditValue = field.value;
    this.editBuffer = field.value;
    this.selStart = 0;
    this.selEnd = this.editBuffer.length;
    this.ensureRectVisible(field.rect);
    const ownerRow = this.fieldToRow.get(field);
    if (ownerRow) {
      this.activateLiveRow(ownerRow);
    }
    textInputBridge.focus(this.targetImpl);
    textInputBridge.syncDomFromTarget();
    this.markDirty();
  }

  private handleFieldSpecialKey(key: string): boolean {
    if (!this.focusedField) return false;
    const a = Math.min(this.selStart, this.selEnd);
    const b = Math.max(this.selStart, this.selEnd);
    const hasSel = a !== b;

    if (key === 'SelectAll') {
      this.selStart = 0;
      this.selEnd = this.editBuffer.length;
      this.markDirty();
      return true;
    }
    if (key === 'Enter' || key === 'Tab') {
      textInputBridge.blur(this.targetImpl);
      return true;
    }
    if (key === 'Backspace') {
      if (hasSel) {
        this.editBuffer = this.editBuffer.slice(0, a) + this.editBuffer.slice(b);
        this.selStart = a;
        this.selEnd = a;
      } else if (a > 0) {
        this.editBuffer =
          this.editBuffer.slice(0, a - 1) + this.editBuffer.slice(a);
        this.selStart = a - 1;
        this.selEnd = a - 1;
      }
      this.markDirty();
      return true;
    }
    if (key === 'Delete') {
      if (hasSel) {
        this.editBuffer = this.editBuffer.slice(0, a) + this.editBuffer.slice(b);
        this.selStart = a;
        this.selEnd = a;
      } else if (b < this.editBuffer.length) {
        this.editBuffer =
          this.editBuffer.slice(0, b) + this.editBuffer.slice(b + 1);
      }
      this.markDirty();
      return true;
    }
    if (key === 'ArrowLeft') {
      const next = hasSel ? a : Math.max(0, this.selEnd - 1);
      this.selStart = next;
      this.selEnd = next;
      this.markDirty();
      return true;
    }
    if (key === 'ArrowRight') {
      const next = hasSel ? b : Math.min(this.editBuffer.length, this.selEnd + 1);
      this.selStart = next;
      this.selEnd = next;
      this.markDirty();
      return true;
    }
    if (key === 'Home') {
      this.selStart = 0;
      this.selEnd = 0;
      this.markDirty();
      return true;
    }
    if (key === 'End') {
      this.selStart = this.editBuffer.length;
      this.selEnd = this.editBuffer.length;
      this.markDirty();
      return true;
    }
    return false;
  }

  private ensureRectVisible(rect: Rect): void {
    const pad = 14;
    if (rect.y - pad < this.scrollTopPx) {
      this.setScrollTop(rect.y - pad);
    } else if (rect.y + rect.h + pad > this.scrollTopPx + this.logicalH) {
      this.setScrollTop(rect.y + rect.h + pad - this.logicalH);
    }
  }

  private getMaxScrollTop(): number {
    return Math.max(0, this.totalContentH - this.logicalH);
  }

  private computeLayout(): void {
    const padX = 2;
    const rightReserve = SCROLLBAR_GUTTER;
    const contentW = Math.max(200, this.logicalW - padX * 2 - rightReserve);
    const TRANSFER_W = 64;
    const TRANSFER_GAP = 6;

    let y = 2;
    for (let sIdx = 0; sIdx < this.sections.length; sIdx++) {
      const sec = this.sections[sIdx];
      if (sIdx > 0) y += 14;
      sec.headerY = y;
      y += 20;

      for (let rIdx = 0; rIdx < sec.rows.length; rIdx++) {
        const row = sec.rows[rIdx];
        if (rIdx > 0) y += 3;
        const showTransfer = this.isRowTransferable(row);
        row.transferRect = undefined;

        if (row.kind === 'textRow') {
          const h = 48;
          row.rowRect = {x: padX, y, w: contentW, h};
          const innerPad = 12;
          const fieldX = padX + innerPad + row.labelWidth + 8;
          const rightLimit = showTransfer
            ? padX + contentW - innerPad - TRANSFER_W - TRANSFER_GAP
            : padX + contentW - innerPad;
          const fieldW = Math.max(52, rightLimit - fieldX);
          row.field.rect = {x: fieldX, y: y + 8, w: fieldW, h: 32};
          if (showTransfer) {
            row.transferRect = {
              x: padX + contentW - innerPad - TRANSFER_W,
              y: y + 12,
              w: TRANSFER_W,
              h: 24,
            };
          }
          y += h;
        } else if (row.kind === 'toggleRow') {
          const h = 46;
          row.rowRect = {x: padX, y, w: contentW, h};
          const toggleW = 46;
          const toggleH = 26;
          row.toggleRect = {
            x: padX + contentW - 12 - toggleW,
            y: y + Math.round((h - toggleH) * 0.5),
            w: toggleW,
            h: toggleH,
          };
          if (showTransfer) {
            row.transferRect = {
              x: row.toggleRect.x - TRANSFER_W - 8,
              y: y + 11,
              w: TRANSFER_W,
              h: 24,
            };
          }
          y += h;
        } else if (row.kind === 'vec3Row') {
          const h = 70;
          row.rowRect = {x: padX, y, w: contentW, h};
          const innerPad = 12;
          const rowInnerW = contentW - innerPad * 2;
          const axisLabelW = 14;
          const groupGap = 8;
          const labelInputGap = 4;
          const inputW = Math.max(
            42,
            (rowInnerW - groupGap * 2 - (axisLabelW + labelInputGap) * 3) / 3
          );
          const inputY = y + 31;
          let cx = padX + innerPad;
          for (let a = 0; a < 3; a++) {
            row.axisXPositions[a] = cx;
            cx += axisLabelW + labelInputGap;
            row.fields[a].rect = {x: cx, y: inputY, w: inputW, h: 30};
            cx += inputW + groupGap;
          }
          if (showTransfer) {
            row.transferRect = {
              x: padX + contentW - innerPad - TRANSFER_W,
              y: y + 5,
              w: TRANSFER_W,
              h: 21,
            };
          }
          y += h;
        } else if (row.kind === 'colorRow') {
          const h = 48;
          row.rowRect = {x: padX, y, w: contentW, h};
          const innerPad = 12;
          const labelW = 74;
          const swatchSize = 28;
          const swatchX = padX + innerPad + labelW + 6;
          row.swatchRect = {
            x: swatchX,
            y: y + Math.round((h - swatchSize) * 0.5),
            w: swatchSize,
            h: swatchSize,
          };
          const fieldX = swatchX + swatchSize + 10;
          const rightLimit = showTransfer
            ? padX + contentW - innerPad - TRANSFER_W - TRANSFER_GAP
            : padX + contentW - innerPad;
          const fieldW = Math.max(54, rightLimit - fieldX);
          row.field.rect = {x: fieldX, y: y + 8, w: fieldW, h: 32};
          if (showTransfer) {
            row.transferRect = {
              x: padX + contentW - innerPad - TRANSFER_W,
              y: y + 12,
              w: TRANSFER_W,
              h: 24,
            };
          }
          y += h;
        } else if (row.kind === 'sliderRow') {
          const h = 64;
          row.rowRect = {x: padX, y, w: contentW, h};
          const innerPad = 14;
          const trackX = padX + innerPad;
          const trackW = contentW - innerPad * 2;
          const trackCenterY = y + 45;
          row.trackRect = {x: trackX, y: trackCenterY - 3, w: trackW, h: 6};
          row.hitRect = {x: padX + 4, y: y + 26, w: contentW - 8, h: 36};
          if (showTransfer) {
            row.transferRect = {
              x: padX + contentW - innerPad - TRANSFER_W,
              y: y + 6,
              w: TRANSFER_W,
              h: 21,
            };
          }
          y += h;
        } else if (row.kind === 'buttonRow') {
          const h = 52;
          row.rowRect = {x: padX, y, w: contentW, h};
          row.btnRect = {
            x: padX + 10,
            y: y + 8,
            w: contentW - 20,
            h: 36,
          };
          y += h;
        }
      }
    }

    this.totalContentH = y + 6;
  }

  private hitTest(viewX: number, viewY: number): VarsHitResult {
    if (
      this.getMaxScrollTop() > 0 &&
      viewX >= this.logicalW - SCROLLBAR_HIT_W
    ) {
      return {kind: 'scrollbar'};
    }

    const cy = viewY + this.scrollTopPx;

    for (let sIdx = 0; sIdx < this.sections.length; sIdx++) {
      const rows = this.sections[sIdx].rows;
      for (let rIdx = 0; rIdx < rows.length; rIdx++) {
        const row = rows[rIdx];
        if (
          cy < row.rowRect.y - 6 ||
          cy > row.rowRect.y + row.rowRect.h + 6
        ) {
          continue;
        }

        // Priority: Paused Play Mode "-> Proj" transfer button next to changed variable
        if (row.transferRect && pointInRect(viewX, cy, row.transferRect, 4)) {
          return {kind: 'transfer', row};
        }

        if (row.kind === 'sliderRow') {
          if (pointInRect(viewX, cy, row.hitRect, 3)) {
            return {kind: 'slider', row};
          }
        } else if (row.kind === 'colorRow') {
          if (pointInRect(viewX, cy, row.swatchRect, 7)) {
            return {kind: 'swatch', row};
          }
          if (pointInRect(viewX, cy, row.field.rect, 3)) {
            return {kind: 'field', field: row.field};
          }
        } else if (row.kind === 'textRow') {
          if (pointInRect(viewX, cy, row.field.rect, 3)) {
            return {kind: 'field', field: row.field};
          }
        } else if (row.kind === 'vec3Row') {
          for (let a = 0; a < 3; a++) {
            if (pointInRect(viewX, cy, row.fields[a].rect, 3)) {
              return {kind: 'field', field: row.fields[a]};
            }
          }
        } else if (row.kind === 'toggleRow') {
          if (pointInRect(viewX, cy, row.rowRect, 2)) {
            return {kind: 'toggle', row};
          }
        } else if (row.kind === 'buttonRow') {
          if (pointInRect(viewX, cy, row.btnRect, 4)) {
            return {kind: 'button', row};
          }
        }
      }
    }

    return {kind: 'empty'};
  }

  private applySliderAtViewX(row: VarsSliderRow, viewX: number): void {
    const ratio = THREE.MathUtils.clamp(
      (viewX - row.trackRect.x) / Math.max(1, row.trackRect.w),
      0,
      1
    );
    const raw = row.min + ratio * (row.max - row.min);
    const next = quantizeSlider(raw, row.min, row.max, row.step);
    if (Math.abs(next - row.value) > 1e-5 || !this.activeSliderDirty) {
      row.value = next;
      this.activeSliderDirty = true;
      row.onLiveInput(next);
      this.markLiveRowDirty(row);
    }
  }

  private setScrollFromViewY(viewY: number): void {
    const maxScroll = this.getMaxScrollTop();
    if (maxScroll <= 0) return;
    const trackTop = 8;
    const trackH = Math.max(40, this.logicalH - 16);
    const ratio = THREE.MathUtils.clamp((viewY - trackTop) / trackH, 0, 1);
    this.setScrollTop(ratio * maxScroll);
  }

  private localLogicalToWorld(viewX: number, viewY: number): THREE.Vector3 {
    const out = new THREE.Vector3();
    const pres = xb.getUIPresentationObject(this);
    if (!pres) {
      this.getWorldPosition(out);
      return out;
    }
    pres.updateWorldMatrix(true, false);
    const u = THREE.MathUtils.clamp(viewX / Math.max(1, this.logicalW), 0, 1);
    const v =
      1 - THREE.MathUtils.clamp(viewY / Math.max(1, this.logicalH), 0, 1);
    out.set(u - 0.5, v - 0.5, 0).applyMatrix4(pres.matrixWorld);
    return out;
  }

  private beginPointerAtLogical(
    px: {x: number; y: number},
    _controller: xb.Controller | null,
    _isDirectFinger: boolean
  ): void {
    this.pressStartX = px.x;
    this.pressStartY = px.y;
    this.pressStartScrollTop = this.scrollTopPx;
    this.activeSlider = null;
    this.activeSliderDirty = false;
    this.pendingTransferRow = null;
    this.pendingField = null;
    this.pendingToggle = null;
    this.pendingSwatch = null;
    this.pendingButton = null;
    this.directScrubField = null;

    const hit = this.hitTest(px.x, px.y);

    if (hit.kind === 'scrollbar') {
      this.blurFocusedField(true);
      this.pressMode = 'scrollbar';
      this.scrollbarThumbMat.color.setHex(0xb8bcc8);
      this.setScrollFromViewY(px.y);
      return;
    }

    if (hit.kind === 'transfer') {
      this.blurFocusedField(true);
      this.pressMode = 'pendingTransfer';
      this.pendingTransferRow = hit.row;
      this.markDirty();
      return;
    }

    if (hit.kind === 'slider') {
      this.blurFocusedField(true);
      this.pressMode = 'slider';
      this.activeSlider = hit.row;
      this.activeSliderDirty = false;
      this.activateLiveRow(hit.row);
      this.applySliderAtViewX(hit.row, px.x);
      return;
    }

    if (hit.kind === 'swatch') {
      this.blurFocusedField(true);
      this.pressMode = 'pendingSwatch';
      this.pendingSwatch = hit.row;
      this.markDirty();
      return;
    }

    if (hit.kind === 'toggle') {
      this.blurFocusedField(true);
      this.pressMode = 'pendingToggle';
      this.pendingToggle = hit.row;
      this.markDirty();
      return;
    }

    if (hit.kind === 'button') {
      this.blurFocusedField(true);
      this.pressMode = 'pendingButton';
      this.pendingButton = hit.row;
      this.markDirty();
      return;
    }

    if (hit.kind === 'field') {
      this.pressMode = 'pendingField';
      this.pendingField = hit.field;
      if (hit.field.scrubber) {
        this.directScrubField = hit.field;
        this.directScrubStartVal = hit.field.scrubber.getValue();
        this.directScrubCurrentVal = this.directScrubStartVal;
      }
      return;
    }

    this.pressMode = 'pendingEmpty';
  }

  private movePointerAtLogical(px: {x: number; y: number}): void {
    if (this.pressMode === 'none') return;

    if (this.pressMode === 'scrollbar') {
      this.setScrollFromViewY(px.y);
      return;
    }

    if (this.pressMode === 'slider' && this.activeSlider) {
      this.applySliderAtViewX(this.activeSlider, px.x);
      return;
    }

    const dx = px.x - this.pressStartX;
    const dy = px.y - this.pressStartY;
    const absDx = Math.abs(dx);
    const absDy = Math.abs(dy);

    // Unified horizontal numeric scrubbing (works identically for both rays and direct fingers!)
    if (this.directScrubField && this.directScrubField.scrubber) {
      const scrubber = this.directScrubField.scrubber;
      if (
        this.pressMode === 'pendingField' &&
        absDx >= FINGER_SCRUB_THRESHOLD_PX &&
        absDx >= absDy * 1.1
      ) {
        this.pressMode = 'scrubbing';
        this.blurFocusedField(false);
        scrubber.setScrubbing(true);
      }
      if (this.pressMode === 'scrubbing') {
        const effDxPx =
          dx > 0
            ? dx - FINGER_SCRUB_THRESHOLD_PX
            : dx + FINGER_SCRUB_THRESHOLD_PX;
        // Convert logical pixels (~1mm per logical px on a 0.48m/444px panel) to meters
        const effDxMeters = effDxPx * 0.001;
        let nextVal =
          this.directScrubStartVal + effDxMeters * scrubber.sensitivity;
        if (scrubber.step > 0) {
          nextVal = Math.round(nextVal / scrubber.step) * scrubber.step;
        }
        if (typeof scrubber.min === 'number') {
          nextVal = Math.max(scrubber.min, nextVal);
        }
        if (typeof scrubber.max === 'number') {
          nextVal = Math.min(scrubber.max, nextVal);
        }
        nextVal = Number(nextVal.toFixed(4));
        if (Math.abs(nextVal - this.directScrubCurrentVal) > 1e-5) {
          this.directScrubCurrentVal = nextVal;
          scrubber.applyLive(nextVal);
        }
        return;
      }
    }

    if (
      this.pressMode === 'pendingEmpty' ||
      this.pressMode === 'pendingTransfer' ||
      this.pressMode === 'pendingToggle' ||
      this.pressMode === 'pendingSwatch' ||
      this.pressMode === 'pendingButton' ||
      this.pressMode === 'pendingField'
    ) {
      const threshold =
        this.pressMode === 'pendingEmpty' ? 6 : SCROLL_DRAG_THRESHOLD_PX;
      if (
        this.getMaxScrollTop() > 0 &&
        absDy >= threshold &&
        absDy > absDx * 1.15
      ) {
        this.pressMode = 'scroll';
        this.pendingTransferRow = null;
        this.pendingField = null;
        this.pendingToggle = null;
        this.pendingSwatch = null;
        this.pendingButton = null;
        this.directScrubField = null;
        this.markDirty();
      } else {
        return;
      }
    }

    if (this.pressMode === 'scroll') {
      this.setScrollTop(this.pressStartScrollTop - dy);
    }
  }

  private finishPointer(allowClick = true): void {
    const mode = this.pressMode;
    const slider = this.activeSlider;
    const sliderDirty = this.activeSliderDirty;
    const transferRow = this.pendingTransferRow;
    const field = this.pendingField;
    const toggle = this.pendingToggle;
    const swatch = this.pendingSwatch;
    const button = this.pendingButton;
    const directScrubField = this.directScrubField;
    const directScrubFinal = this.directScrubCurrentVal;

    this.pressMode = 'none';
    this.dragController = null;
    this.directTouchActive = false;
    this.activeSlider = null;
    this.activeSliderDirty = false;
    this.pendingTransferRow = null;
    this.pendingField = null;
    this.pendingToggle = null;
    this.pendingSwatch = null;
    this.pendingButton = null;
    this.directScrubField = null;

    if (mode === 'slider' && slider) {
      this.clearLiveRow();
      if (sliderDirty) {
        slider.onLiveInput(slider.value);
        slider.onCommit(slider.value);
      }
      this.contentDirty = true;
      return;
    }

    if (mode === 'scrubbing') {
      this.clearLiveRow();
      if (directScrubField?.scrubber) {
        directScrubField.scrubber.setScrubbing(false);
        directScrubField.scrubber.commit(directScrubFinal);
      }
      this.contentDirty = true;
      return;
    }

    if (mode === 'scrollbar' || mode === 'scroll') {
      this.scrollbarThumbMat.color.setHex(0x6b7280);
      this.syncScrollUVAndScrollbar();
      return;
    }

    if (!allowClick) {
      this.markDirty();
      return;
    }

    if (mode === 'pendingTransfer' && transferRow) {
      transferRow.onTransfer?.();
      this.markDirty();
      return;
    }

    if (mode === 'pendingField' && field) {
      if (this.scrubbingFieldId !== field.id) {
        this.focusField(field);
      }
      return;
    }

    if (mode === 'pendingToggle' && toggle) {
      const next = !toggle.value;
      toggle.value = next;
      toggle.onChange(next);
      this.markDirty();
      return;
    }

    if (mode === 'pendingSwatch' && swatch) {
      const cx = swatch.swatchRect.x + swatch.swatchRect.w * 0.5;
      const cy =
        swatch.swatchRect.y + swatch.swatchRect.h * 0.5 - this.scrollTopPx;
      const anchor = this.localLogicalToWorld(cx, cy);
      swatch.onOpenPicker(anchor);
      this.markDirty();
      return;
    }

    if (mode === 'pendingButton' && button) {
      button.onClick();
      this.markDirty();
      return;
    }

    if (mode === 'pendingEmpty') {
      this.blurFocusedField(true);
    }
  }

  private cancelActiveInteraction(): void {
    if (this.pressMode === 'none') return;
    this.finishPointer(false);
  }

  // --- Direct Finger Touch Hooks (called by DirectFingerUIInteractor) ---

  handleDirectFingerDown(worldPoint: THREE.Vector3): boolean {
    const px = this.worldPointToLogicalCoords(worldPoint);
    if (!px) return false;
    this.directTouchActive = true;
    this.dragController = null;
    this.beginPointerAtLogical(px, null, true);
    return true;
  }

  handleDirectFingerMove(worldPoint: THREE.Vector3): void {
    if (!this.directTouchActive || this.pressMode === 'none') return;
    const px = this.worldPointToLogicalCoords(worldPoint);
    if (px) {
      this.movePointerAtLogical(px);
    }
  }

  handleDirectFingerUp(allowClick = true): void {
    if (!this.directTouchActive) return;
    this.finishPointer(allowClick);
  }

  // --- XR Blocks Ray Interaction Hooks ---

  onHoverEnter(): void {
    this.hovered = true;
  }

  onHoverExit(): void {
    this.hovered = false;
  }

  onObjectSelectStart(event: xb.SelectEvent): void {
    event.stopPropagation();
    event.stopGlobalPropagation();
    const px = this.getLogicalCoordsFromEvent(event);
    if (!px) return;
    this.directTouchActive = false;
    this.dragController = event.source.controller;
    this.beginPointerAtLogical(px, event.source.controller, false);
  }

  onSelecting(_event: xb.SelectEvent): void {
    // Ray drag/scroll/scrub tracking runs once per frame inside update() to
    // avoid duplicate movePointerAtLogical work and texture uploads.
  }

  onObjectSelectEnd(event: xb.SelectEvent): void {
    if (
      this.pressMode !== 'none' &&
      (!this.dragController || event.source.controller === this.dragController)
    ) {
      event.stopPropagation();
      this.finishPointer(true);
    }
  }

  onSelectEnd(event: xb.SelectEvent): void {
    if (
      this.dragController &&
      event.source.controller === this.dragController
    ) {
      this.finishPointer(true);
    }
  }

  private worldPointToLogicalCoords(
    worldPoint: THREE.Vector3
  ): {x: number; y: number} | null {
    const pres = xb.getUIPresentationObject(this);
    if (!pres) return null;
    pres.updateWorldMatrix(true, false);
    if (Math.abs(pres.matrixWorld.determinant()) < 1e-12) return null;
    _varsInvMat.copy(pres.matrixWorld).invert();
    _varsLocalPt.copy(worldPoint).applyMatrix4(_varsInvMat);
    const u = THREE.MathUtils.clamp(_varsLocalPt.x + 0.5, 0, 1);
    const v = THREE.MathUtils.clamp(_varsLocalPt.y + 0.5, 0, 1);
    return {
      x: u * this.logicalW,
      y: (1 - v) * this.logicalH,
    };
  }

  private getLogicalCoordsFromController(
    controller: xb.Controller
  ): {x: number; y: number} | null {
    const pres = xb.getUIPresentationObject(this);
    if (!pres) return null;
    pres.updateWorldMatrix(true, false);
    if (Math.abs(pres.matrixWorld.determinant()) < 1e-12) return null;
    controller.updateWorldMatrix(true, false);
    controller.getWorldPosition(_varsRay.origin);
    controller.getWorldQuaternion(_varsQuat);
    _varsRay.direction.set(0, 0, -1).applyQuaternion(_varsQuat).normalize();
    _varsInvMat.copy(pres.matrixWorld).invert();
    _varsLocalRay.copy(_varsRay).applyMatrix4(_varsInvMat);
    if (!_varsLocalRay.intersectPlane(_varsPlane, _varsLocalPt)) return null;
    const u = THREE.MathUtils.clamp(_varsLocalPt.x + 0.5, 0, 1);
    const v = THREE.MathUtils.clamp(_varsLocalPt.y + 0.5, 0, 1);
    return {
      x: u * this.logicalW,
      y: (1 - v) * this.logicalH,
    };
  }

  private getLogicalCoordsFromEvent(
    event: xb.SelectEvent
  ): {x: number; y: number} | null {
    if (event.intersection?.point) {
      const fromPt = this.worldPointToLogicalCoords(event.intersection.point);
      if (fromPt) return fromPt;
    }
    if (event.source.controller) {
      const fromCtrl = this.getLogicalCoordsFromController(
        event.source.controller
      );
      if (fromCtrl) return fromCtrl;
    }
    const uv = event.intersection?.uv;
    if (uv) {
      return {
        x: THREE.MathUtils.clamp(uv.x, 0, 1) * this.logicalW,
        y: (1 - THREE.MathUtils.clamp(uv.y, 0, 1)) * this.logicalH,
      };
    }
    return null;
  }

  private isEffectivelyVisible(): boolean {
    let cur: THREE.Object3D | null = this;
    while (cur) {
      if (!cur.visible) return false;
      cur = cur.parent;
    }
    return true;
  }

  /**
   * Aligns `renderOverlayGroup` with zero 1-frame lag during Free Form
   * rotation/panning by advancing `pres.matrixWorld` using the rigid delta
   * between `ownerCard.matrixWorld` and UIKit's detached `Private <Card>`
   * mount group (`cardPres.parent`, unit scale) — NEVER inverting `cardPres`
   * itself which carries UIKit's `(width, height, pixelSize)` scale.
   */
  syncOverlayTransform(): void {
    const visible = this.isEffectivelyVisible();
    if (!visible) {
      this.renderOverlayGroup.visible = false;
      return;
    }
    const pres = xb.getUIPresentationObject(this);
    if (!pres) {
      this.renderOverlayGroup.visible = false;
      return;
    }
    pres.updateWorldMatrix(true, false);
    pres.matrixWorld.decompose(_ovPresPos, _ovPresQuat, _ovPresScale);

    _ovPos.copy(_ovPresPos);
    _ovQuat.copy(_ovPresQuat);
    _ovScale.copy(_ovPresScale);

    let ownerCard: THREE.Object3D | null = this.parent;
    while (ownerCard && !(ownerCard instanceof xb.UICard)) {
      ownerCard = ownerCard.parent;
    }
    const cardPres = ownerCard ? xb.getUIPresentationObject(ownerCard) : null;
    const renderRoot =
      cardPres?.parent && cardPres.parent.name.startsWith('Private ')
        ? cardPres.parent
        : null;

    if (ownerCard && renderRoot) {
      renderRoot.updateWorldMatrix(true, false);
      if (Math.abs(renderRoot.matrixWorld.determinant()) > 1e-12) {
        _varsInvMat.copy(renderRoot.matrixWorld).invert();
        _varsRelMat.multiplyMatrices(_varsInvMat, pres.matrixWorld);
        ownerCard.updateWorldMatrix(true, false);
        _varsFinalMat.multiplyMatrices(ownerCard.matrixWorld, _varsRelMat);
        _varsFinalMat.decompose(_ovPos, _ovQuat, _ovScale);

        // Sanity guard: rigid 1-frame delta must preserve panel scale
        const scaleMismatchX =
          Math.abs(_ovScale.x - _ovPresScale.x) >
          Math.max(0.01, _ovPresScale.x * 0.05);
        const scaleMismatchY =
          Math.abs(_ovScale.y - _ovPresScale.y) >
          Math.max(0.01, _ovPresScale.y * 0.05);
        if (scaleMismatchX || scaleMismatchY) {
          _ovPos.copy(_ovPresPos);
          _ovQuat.copy(_ovPresQuat);
          _ovScale.copy(_ovPresScale);
        }
      }
    }

    if (_ovScale.x < 1e-4 || _ovScale.y < 1e-4) {
      this.renderOverlayGroup.visible = false;
      return;
    }
    _ovNormal.set(0, 0, 1).applyQuaternion(_ovQuat).normalize();
    _ovPos.addScaledVector(_ovNormal, 0.0014);
    _ovScale.z = 1;
    this.renderOverlayGroup.matrix.compose(_ovPos, _ovQuat, _ovScale);
    this.renderOverlayGroup.matrixWorldNeedsUpdate = true;
    this.renderOverlayGroup.visible = true;
    this.renderOverlayGroup.updateMatrixWorld(true);
  }

  private syncCanvasResolutionToLayout(): void {
    const pres = xb.getUIPresentationObject(this) as
      | {size?: {peek?: () => [number, number] | undefined}}
      | undefined;
    const layoutSize = pres?.size?.peek?.();
    if (
      !layoutSize ||
      !Number.isFinite(layoutSize[0]) ||
      !Number.isFinite(layoutSize[1])
    ) {
      return;
    }
    const targetLogicalW = THREE.MathUtils.clamp(
      Math.round(layoutSize[0]),
      240,
      780
    );
    const targetLogicalH = THREE.MathUtils.clamp(
      Math.round(layoutSize[1]),
      180,
      900
    );
    if (
      Math.abs(targetLogicalW - this.logicalW) < 8 &&
      Math.abs(targetLogicalH - this.logicalH) < 8
    ) {
      return;
    }

    this.logicalW = targetLogicalW;
    this.logicalH = targetLogicalH;
    this.computeLayout();
    this.scrollTopPx = THREE.MathUtils.clamp(
      this.scrollTopPx,
      0,
      this.getMaxScrollTop()
    );
    this.contentDirty = true;
    if (this.activeLiveRow) {
      this.liveRowDirty = true;
    }
  }

  private syncScrollUVAndScrollbar(): void {
    const contentH = Math.max(this.logicalH, this.renderedContentH);
    const repeatY = THREE.MathUtils.clamp(this.logicalH / contentH, 0.01, 1);
    const offsetY = THREE.MathUtils.clamp(
      1 - (this.scrollTopPx + this.logicalH) / contentH,
      0,
      1 - repeatY
    );
    this.contentTexture.repeat.set(1, repeatY);
    this.contentTexture.offset.set(0, offsetY);

    const maxScroll = this.getMaxScrollTop();
    if (maxScroll > 0) {
      const W = Math.max(1, this.logicalW);
      const H = Math.max(1, this.logicalH);
      const trackX = W - SCROLLBAR_W - 2;
      const trackY = 6;
      const trackH = Math.max(20, H - 12);

      const cx = (trackX + SCROLLBAR_W * 0.5) / W - 0.5;
      const cyTrack = 0.5 - (trackY + trackH * 0.5) / H;
      this.scrollbarTrackMesh.visible = true;
      this.scrollbarTrackMesh.position.set(cx, cyTrack, 0.0004);
      this.scrollbarTrackMesh.scale.set(SCROLLBAR_W / W, trackH / H, 1);

      const thumbH = Math.max(36, (H / Math.max(H, this.totalContentH)) * trackH);
      const thumbY =
        trackY + (this.scrollTopPx / maxScroll) * Math.max(0, trackH - thumbH);
      const cyThumb = 0.5 - (thumbY + thumbH * 0.5) / H;
      this.scrollbarThumbMesh.visible = true;
      this.scrollbarThumbMesh.position.set(cx, cyThumb, 0.0007);
      this.scrollbarThumbMesh.scale.set(SCROLLBAR_W / W, thumbH / H, 1);
    } else {
      this.scrollbarTrackMesh.visible = false;
      this.scrollbarThumbMesh.visible = false;
    }

    if (this.activeLiveRow && this.liveRowMesh.visible) {
      this.positionLiveRowMesh(this.activeLiveRow);
    }
  }

  private positionLiveRowMesh(row: VarsRow): void {
    const r = row.rowRect;
    const viewTop = r.y - this.scrollTopPx;
    const viewBot = viewTop + r.h;
    const clipTop = Math.max(0, viewTop);
    const clipBot = Math.min(this.logicalH, viewBot);
    const visH = clipBot - clipTop;
    if (visH <= 1) {
      this.liveRowMesh.visible = false;
      return;
    }

    const H = Math.max(1, this.logicalH);
    const canvasH = Math.max(1, this.liveRowCanvas.height / DPI_SCALE);
    const srcTop = clipTop - viewTop;
    const repeatY = THREE.MathUtils.clamp(visH / canvasH, 0.001, 1);
    const offsetY = THREE.MathUtils.clamp(
      1 - (srcTop + visH) / canvasH,
      0,
      1 - repeatY
    );
    this.liveRowTexture.repeat.set(1, repeatY);
    this.liveRowTexture.offset.set(0, offsetY);

    const cy = 0.5 - (clipTop + visH * 0.5) / H;
    this.liveRowMesh.position.set(0, cy, 0.0009);
    this.liveRowMesh.scale.set(1, visH / H, 1);
    this.liveRowMesh.visible = true;
  }

  update(): void {
    super.update();

    if (this.dragController && this.pressMode !== 'none') {
      const ud = this.dragController.userData as {selected?: boolean} | undefined;
      if (ud && ud.selected === false) {
        this.finishPointer(true);
      } else {
        const px = this.getLogicalCoordsFromController(this.dragController);
        if (px) {
          this.movePointerAtLogical(px);
        }
      }
    }

    if (!this.isEffectivelyVisible()) {
      this.renderOverlayGroup.visible = false;
      return;
    }

    this.syncCanvasResolutionToLayout();
    this.syncOverlayTransform();

    if (this.contentDirty) {
      const now = performance.now();
      if (
        !this.focusedField ||
        !textInputBridge.isHardwareTypingRecently(150) ||
        now - this.lastTypingRepaintMs >= 33
      ) {
        this.contentDirty = false;
        this.lastTypingRepaintMs = now;
        this.repaintContent();
      }
    }

    if (this.liveRowDirty && this.activeLiveRow) {
      const now = performance.now();
      if (now - this.lastLiveRowRepaintMs >= ACTIVE_ROW_REPAINT_INTERVAL_MS) {
        this.liveRowDirty = false;
        this.lastLiveRowRepaintMs = now;
        this.repaintLiveRow(this.activeLiveRow);
      }
    }
  }

  // --- Full Content Sheet Renderer (uploaded ONLY on data/layout changes, NEVER on scroll!) ---

  private drawSingleRow(
    ctx: CanvasRenderingContext2D,
    row: VarsRow,
    rIdx: number,
    rowCount: number
  ): void {
    const r = row.rowRect;
    const topR = rIdx === 0 ? SECTION_RADIUS : INNER_RADIUS;
    const botR = rIdx === rowCount - 1 ? SECTION_RADIUS : INNER_RADIUS;

    traceRoundedRect(ctx, r.x, r.y, r.w, r.h, topR, topR, botR, botR);
    ctx.fillStyle = STUDIO_COLORS.subSurface;
    ctx.fill();

    if (row.kind === 'textRow') {
      ctx.font = `400 ${this.fontPx(14)}px ${UI_FONT_FAMILY}`;
      ctx.fillStyle = STUDIO_COLORS.text;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(row.label, r.x + 12, r.y + r.h * 0.5);
      this.drawField(ctx, row.field);
    } else if (row.kind === 'toggleRow') {
      ctx.font = `400 ${this.fontPx(14)}px ${UI_FONT_FAMILY}`;
      ctx.fillStyle = STUDIO_COLORS.text;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(row.label, r.x + 12, r.y + r.h * 0.5);
      this.drawToggle(ctx, row.toggleRect, row.value, this.pendingToggle === row);
    } else if (row.kind === 'vec3Row') {
      ctx.font = `400 ${this.fontPx(13)}px ${UI_FONT_FAMILY}`;
      ctx.fillStyle = STUDIO_COLORS.secondaryText;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(row.label, r.x + 12, r.y + 9);

      const axisLabels = ['X', 'Y', 'Z'] as const;
      const axisColors = ['#f87171', '#4ade80', '#60a5fa'] as const;
      ctx.font = `600 ${this.fontPx(12)}px ${UI_FONT_FAMILY}`;
      ctx.textBaseline = 'middle';
      for (let a = 0; a < 3; a++) {
        const f = row.fields[a];
        ctx.fillStyle = axisColors[a];
        ctx.fillText(
          axisLabels[a],
          row.axisXPositions[a],
          f.rect.y + f.rect.h * 0.5
        );
        this.drawField(ctx, f);
      }
    } else if (row.kind === 'colorRow') {
      ctx.font = `400 ${this.fontPx(14)}px ${UI_FONT_FAMILY}`;
      ctx.fillStyle = STUDIO_COLORS.text;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(row.label, r.x + 12, r.y + r.h * 0.5);

      const sr = row.swatchRect;
      const cx = sr.x + sr.w * 0.5;
      const cy = sr.y + sr.h * 0.5;
      const radius = sr.w * 0.5 - 1;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.fillStyle = row.hexText;
      ctx.fill();
      ctx.lineWidth = this.pendingSwatch === row ? 2.5 : 2;
      ctx.strokeStyle =
        this.pendingSwatch === row ? '#ffffff' : 'rgba(255, 255, 255, 0.72)';
      ctx.stroke();

      this.drawField(ctx, row.field);
    } else if (row.kind === 'sliderRow') {
      const isActive = this.activeSlider === row;
      ctx.font = `400 ${this.fontPx(14)}px ${UI_FONT_FAMILY}`;
      ctx.fillStyle = STUDIO_COLORS.text;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(row.label, r.x + 14, r.y + 10);

      ctx.font = `500 ${this.fontPx(13)}px ${UI_FONT_FAMILY}`;
      ctx.fillStyle = isActive ? '#93c5fd' : STUDIO_COLORS.secondaryText;
      ctx.textAlign = 'right';
      const readoutX = row.transferRect
        ? row.transferRect.x - 8
        : r.x + r.w - 14;
      ctx.fillText(
        Number(row.value.toFixed(2)).toString(),
        readoutX,
        r.y + 10
      );

      const tr = row.trackRect;
      const ratio = THREE.MathUtils.clamp(
        (row.value - row.min) / Math.max(1e-5, row.max - row.min),
        0,
        1
      );
      const fillW = Math.max(6, tr.w * ratio);

      traceRoundedRect(ctx, tr.x, tr.y, tr.w, tr.h, 3, 3, 3, 3);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
      ctx.fill();

      traceRoundedRect(ctx, tr.x, tr.y, fillW, tr.h, 3, 3, 3, 3);
      ctx.fillStyle = isActive ? '#60a5fa' : '#e1e2e8';
      ctx.fill();

      const thumbX = tr.x + tr.w * ratio;
      const thumbY = tr.y + tr.h * 0.5;
      if (isActive) {
        ctx.beginPath();
        ctx.arc(thumbX, thumbY, 13, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(96, 165, 250, 0.28)';
        ctx.fill();
      }
      ctx.beginPath();
      ctx.arc(thumbX, thumbY, isActive ? 9.5 : 8.5, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = isActive ? '#3b82f6' : 'rgba(17, 19, 24, 0.45)';
      ctx.stroke();
    } else if (row.kind === 'buttonRow') {
      const br = row.btnRect;
      const pressed = this.pendingButton === row;
      traceRoundedRect(ctx, br.x, br.y, br.w, br.h, 18, 18, 18, 18);
      ctx.fillStyle = pressed
        ? STUDIO_COLORS.secondaryHover
        : STUDIO_COLORS.secondary;
      ctx.fill();

      ctx.font = `500 ${this.fontPx(13)}px ${UI_FONT_FAMILY}`;
      ctx.fillStyle = pressed ? '#ffffff' : STUDIO_COLORS.text;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(row.label, br.x + br.w * 0.5, br.y + br.h * 0.5);
    }

    if (row.transferRect) {
      this.drawTransferPill(
        ctx,
        row.transferRect,
        this.pendingTransferRow === row
      );
    }
  }

  private repaintLiveRow(row: VarsRow): void {
    const W = this.logicalW;
    const rowH = Math.max(LIVE_ROW_CANVAS_H, Math.ceil(row.rowRect.h));
    const targetPxW = Math.round(W * DPI_SCALE);
    const targetPxH = Math.round(rowH * DPI_SCALE);
    if (
      this.liveRowCanvas.width !== targetPxW ||
      this.liveRowCanvas.height !== targetPxH
    ) {
      this.liveRowCanvas.width = targetPxW;
      this.liveRowCanvas.height = targetPxH;
      const oldTex = this.liveRowTexture;
      this.liveRowTexture = createVarsCanvasTexture(this.liveRowCanvas, false);
      this.liveRowMat.map = this.liveRowTexture;
      this.liveRowMat.needsUpdate = true;
      oldTex.dispose();
    }

    const ctx = this.liveRowCtx;
    ctx.save();
    ctx.setTransform(DPI_SCALE, 0, 0, DPI_SCALE, 0, 0);
    ctx.fillStyle = '#15161b';
    ctx.fillRect(0, 0, W, rowH);
    ctx.translate(0, -row.rowRect.y);

    const meta = this.rowLayoutMeta.get(row) ?? {rIdx: 0, rowCount: 1};
    this.drawSingleRow(ctx, row, meta.rIdx, meta.rowCount);
    ctx.restore();

    this.liveRowTexture.needsUpdate = true;
    this.positionLiveRowMesh(row);
  }

  private repaintContent(): void {
    const W = this.logicalW;
    const totalH = Math.min(
      MAX_CONTENT_TEX_H,
      Math.max(this.logicalH, Math.ceil(this.totalContentH + 8))
    );
    this.renderedContentH = totalH;

    const targetPxW = Math.round(W * DPI_SCALE);
    const targetPxH = Math.round(totalH * DPI_SCALE);
    if (
      this.contentCanvas.width !== targetPxW ||
      this.contentCanvas.height !== targetPxH
    ) {
      this.contentCanvas.width = targetPxW;
      this.contentCanvas.height = targetPxH;
      const oldTex = this.contentTexture;
      this.contentTexture = createVarsCanvasTexture(this.contentCanvas);
      this.contentMat.map = this.contentTexture;
      this.contentMat.needsUpdate = true;
      oldTex.dispose();
    }

    const ctx = this.contentCtx;
    ctx.save();
    ctx.setTransform(DPI_SCALE, 0, 0, DPI_SCALE, 0, 0);
    ctx.fillStyle = '#15161b';
    ctx.fillRect(0, 0, W, totalH);

    for (let sIdx = 0; sIdx < this.sections.length; sIdx++) {
      const sec = this.sections[sIdx];
      if (sec.headerY <= totalH) {
        ctx.font = `500 ${this.fontPx(12)}px ${UI_FONT_FAMILY}`;
        ctx.fillStyle = STUDIO_COLORS.mutedText;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(sec.title, 4, sec.headerY + 2);
      }

      const rowCount = sec.rows.length;
      for (let rIdx = 0; rIdx < rowCount; rIdx++) {
        const row = sec.rows[rIdx];
        if (row.rowRect.y > totalH) continue;
        this.drawSingleRow(ctx, row, rIdx, rowCount);
      }
    }

    ctx.restore();
    this.contentTexture.needsUpdate = true;
    this.syncScrollUVAndScrollbar();
  }

  private drawField(ctx: CanvasRenderingContext2D, field: VarsFieldModel): void {
    const r = field.rect;
    const isFocused = this.focusedField === field;
    const isScrubbing = this.scrubbingFieldId === field.id;

    traceRoundedRect(ctx, r.x, r.y, r.w, r.h, 8, 8, 8, 8);
    ctx.fillStyle = isScrubbing
      ? 'rgba(56, 189, 248, 0.24)'
      : isFocused
        ? STUDIO_COLORS.inputFocusBg
        : STUDIO_COLORS.inputBg;
    ctx.fill();

    ctx.lineWidth = isFocused || isScrubbing ? 1.5 : 1;
    ctx.strokeStyle = isScrubbing
      ? '#60a5fa'
      : isFocused
        ? STUDIO_COLORS.borderStrong
        : STUDIO_COLORS.border;
    ctx.stroke();

    const text = isFocused ? this.editBuffer : field.value;
    const showPlaceholder = !isFocused && text.length === 0;
    const displayText = showPlaceholder ? field.placeholder : text;

    ctx.save();
    ctx.beginPath();
    ctx.rect(r.x + 6, r.y + 2, Math.max(4, r.w - 12), r.h - 4);
    ctx.clip();

    ctx.font = `500 ${this.fontPx(13)}px ${UI_FONT_FAMILY}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    const innerPad = 8;
    const innerW = Math.max(8, r.w - innerPad * 2);
    let scrollX = 0;

    if (isFocused) {
      const caretXRaw = ctx.measureText(
        this.editBuffer.slice(0, this.selEnd)
      ).width;
      if (caretXRaw > innerW - 4) {
        scrollX = caretXRaw - (innerW - 4);
      }

      const a = Math.min(this.selStart, this.selEnd);
      const b = Math.max(this.selStart, this.selEnd);
      if (a !== b) {
        const sx =
          r.x +
          innerPad +
          ctx.measureText(this.editBuffer.slice(0, a)).width -
          scrollX;
        const ex =
          r.x +
          innerPad +
          ctx.measureText(this.editBuffer.slice(0, b)).width -
          scrollX;
        ctx.fillStyle = 'rgba(96, 165, 250, 0.34)';
        ctx.fillRect(sx, r.y + 5, Math.max(2, ex - sx), r.h - 10);
      }
    }

    ctx.fillStyle = showPlaceholder
      ? STUDIO_COLORS.mutedText
      : STUDIO_COLORS.text;
    ctx.fillText(displayText, r.x + innerPad - scrollX, r.y + r.h * 0.5);

    if (isFocused) {
      const caretX =
        r.x +
        innerPad +
        ctx.measureText(this.editBuffer.slice(0, this.selEnd)).width -
        scrollX;
      ctx.fillStyle = '#e1e2e8';
      ctx.fillRect(caretX, r.y + 6, 1.8, r.h - 12);
    }

    ctx.restore();
  }

  private drawToggle(
    ctx: CanvasRenderingContext2D,
    r: Rect,
    checked: boolean,
    pressed: boolean
  ): void {
    const rad = r.h * 0.5;
    traceRoundedRect(ctx, r.x, r.y, r.w, r.h, rad, rad, rad, rad);
    ctx.fillStyle = checked
      ? pressed
        ? '#ffffff'
        : '#e1e2e8'
      : pressed
        ? 'rgba(225, 226, 232, 0.24)'
        : 'rgba(225, 226, 232, 0.14)';
    ctx.fill();

    const knobR = rad - 3.5;
    const knobX = checked ? r.x + r.w - rad : r.x + rad;
    const knobY = r.y + rad;
    ctx.beginPath();
    ctx.arc(knobX, knobY, knobR, 0, Math.PI * 2);
    ctx.fillStyle = checked ? '#111318' : '#c4c6cc';
    ctx.fill();
  }

  private drawTransferPill(
    ctx: CanvasRenderingContext2D,
    r: Rect,
    pressed: boolean
  ): void {
    const rad = Math.min(10, r.h * 0.5);
    traceRoundedRect(ctx, r.x, r.y, r.w, r.h, rad, rad, rad, rad);
    ctx.fillStyle = pressed ? '#3b82f6' : 'rgba(56, 189, 248, 0.22)';
    ctx.fill();
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = pressed ? '#93c5fd' : '#38bdf8';
    ctx.stroke();

    ctx.font = `600 ${this.fontPx(11)}px ${UI_FONT_FAMILY}`;
    ctx.fillStyle = pressed ? '#ffffff' : '#bae6fd';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('-> Proj', r.x + r.w * 0.5, r.y + r.h * 0.5 + 0.5);
  }

  dispose(): void {
    this.blurFocusedField(false);
    this.cancelActiveInteraction();
    window.removeEventListener('wheel', this.handleWindowWheel);
    this.contentTexture.dispose();
    this.contentGeo.dispose();
    this.contentMat.dispose();
    this.liveRowTexture.dispose();
    this.liveRowGeo.dispose();
    this.liveRowMat.dispose();
    this.scrollbarGeo.dispose();
    this.scrollbarTrackMat.dispose();
    this.scrollbarThumbMat.dispose();
  }
}

// ---------------------------------------------------------------------------
// PropertiesWindowCard
// ---------------------------------------------------------------------------

const INTERNAL_USERDATA_PREFIXES = [
  '_',
  'xr',
  'xb',
  'gizmo',
  'sceneIcon',
  'initialTransform',
];

/**
 * Spatial Vars Inspector window (`PropertiesWindowCard`).
 *
 * Uses a single-draw-call `VarsInspectorSurface` so opening the Vars inspector
 * stays locked at 72 FPS in stereo WebXR while preserving every interactive
 * feature (live sliders, numeric scrubbing, keyboard editing, color swatches,
 * toggles, transform reset, and smooth ray + direct-finger scrolling).
 */
export class PropertiesWindowCard extends StudioWindowCard {
  private readonly surface: VarsInspectorSurface;
  private readonly callbacks: PropertiesWindowCallbacks;
  private entity: EditableEntity | null = null;
  private fieldSeq = 0;
  private pausedPlayMode = false;
  private readonly pausedDirtyByEntity = new Map<string, Set<string>>();
  private lastTransformRefreshMs = 0;

  constructor(callbacks: PropertiesWindowCallbacks) {
    const surface = new VarsInspectorSurface(callbacks.onValueScrubStart);

    super({
      name: 'PropertiesWindowCard',
      icon: 'tune',
      title: 'Vars',
      subtitle: 'No object selected',
      size: {width: 0.48, height: 0.64},
      visible: false,
      closable: true,
      onClose: () => {
        surface.blurFocusedField(true);
        callbacks.onClose();
      },
      closeAriaLabel: 'Close vars window',
      body: [surface],
      footerText: 'Drag sliders or numbers smoothly, or tap the color circle.',
    });

    this.callbacks = callbacks;
    this.surface = surface;

    this.position.set(-0.48, 1.38, -1.06);
    this.rotation.y = 0.2;
  }

  get renderOverlayGroup(): THREE.Group {
    return this.surface.renderOverlayGroup;
  }

  syncOverlayTransform(): void {
    this.surface.syncOverlayTransform();
  }

  setPausedPlayMode(active: boolean, clearDirty = false): void {
    this.pausedPlayMode = active;
    if (clearDirty) {
      this.pausedDirtyByEntity.clear();
    }
    this.syncSurfacePausedState();
    this.setStatus(
      active
        ? 'Paused live tweaks: tap -> Proj next to any changed var to save it.'
        : 'Drag sliders or numbers smoothly, or tap the color circle.'
    );
  }

  markPausedVariableDirty(entityId: string, varKey: string): void {
    if (!this.pausedPlayMode) return;
    let set = this.pausedDirtyByEntity.get(entityId);
    if (!set) {
      set = new Set<string>();
      this.pausedDirtyByEntity.set(entityId, set);
    }
    if (!set.has(varKey)) {
      set.add(varKey);
      if (this.entity?.id === entityId) {
        this.syncSurfacePausedState();
      }
    }
  }

  clearPausedDirty(): void {
    if (this.pausedDirtyByEntity.size === 0) return;
    this.pausedDirtyByEntity.clear();
    this.syncSurfacePausedState();
  }

  private getDirtySetForEntity(entityId: string | undefined): Set<string> {
    if (!entityId) return new Set();
    let set = this.pausedDirtyByEntity.get(entityId);
    if (!set) {
      set = new Set<string>();
      this.pausedDirtyByEntity.set(entityId, set);
    }
    return set;
  }

  private syncSurfacePausedState(): void {
    this.surface.setPausedTransferState(
      this.pausedPlayMode,
      this.getDirtySetForEntity(this.entity?.id)
    );
  }

  private triggerTransferVariable(req: TransferVariableRequest): void {
    const ok = this.callbacks.onTransferPausedVariable?.(req) ?? false;
    if (ok) {
      const set = this.pausedDirtyByEntity.get(req.entity.id);
      set?.delete(req.varKey);
      this.syncSurfacePausedState();
      this.setStatus(`Transferred ${req.label} to project.`);
    } else {
      this.setStatus(`Could not transfer ${req.label} to project.`, true);
    }
  }

  openForEntity(
    entity: EditableEntity,
    anchorObj?: THREE.Object3D | null
  ): void {
    const isSameEntity = this.entity?.id === entity.id;
    this.entity = entity;
    this.rebuildForEntity(entity, !isSameEntity);
    if (anchorObj) {
      placeWindowNearAnchor(this, anchorObj, {
        side: 'right',
        gapM: 0.06,
        forwardPopM: 0.05,
        yOffsetM: -0.06,
      });
    }
    this.visible = true;
  }

  setEntity(entity: EditableEntity | null): void {
    const isSameEntity = this.entity?.id === entity?.id;
    this.entity = entity;
    if (!entity) {
      this.surface.blurFocusedField(true);
      this.visible = false;
      return;
    }
    if (this.visible) {
      this.rebuildForEntity(entity, !isSameEntity);
    }
  }

  getScrollTop(): number {
    return this.surface.getScrollTop();
  }

  setScrollTop(offset: number): void {
    this.surface.setScrollTop(offset);
  }

  refreshTransformValues(immediate = false): void {
    if (!this.visible || !this.entity) return;
    if (!immediate) {
      const now = performance.now();
      if (now - this.lastTransformRefreshMs < 90) return;
      this.lastTransformRefreshMs = now;
    } else {
      this.lastTransformRefreshMs = performance.now();
    }
    this.surface.syncAllLiveValues();
  }

  refreshLiveValues(): void {
    if (!this.visible || !this.entity) return;
    this.surface.syncAllLiveValues();
  }

  private nextId(prefix: string): string {
    return `${prefix}_${++this.fieldSeq}`;
  }

  private makeNumericField(
    ariaLabel: string,
    getText: () => string,
    onCommitNum: (num: number) => void,
    scrub?: Omit<VarsFieldScrubSpec, 'onCommitNum'>
  ): VarsFieldModel {
    return {
      id: this.nextId('num'),
      ariaLabel,
      placeholder: '0',
      value: getText(),
      getText,
      onCommitText: (raw: string) => {
        const parsed = Number(raw.trim());
        if (Number.isFinite(parsed)) {
          onCommitNum(parsed);
        }
      },
      scrub: scrub ? {...scrub, onCommitNum} : undefined,
      rect: emptyRect(),
    };
  }

  private makeTextField(
    ariaLabel: string,
    placeholder: string,
    getText: () => string,
    onCommitText: (val: string) => void
  ): VarsFieldModel {
    return {
      id: this.nextId('txt'),
      ariaLabel,
      placeholder,
      value: getText(),
      getText,
      onCommitText,
      rect: emptyRect(),
    };
  }

  private makeVec3Row(
    label: string,
    getAxisText: (axis: 'x' | 'y' | 'z') => string,
    onCommitAxis: (axis: 'x' | 'y' | 'z', num: number) => void,
    scrubConfig: {
      step: number;
      sensitivity: number;
      min?: number;
      max?: number;
      format?: (n: number) => string;
      getAxis: (axis: 'x' | 'y' | 'z') => number;
      onLiveAxis: (axis: 'x' | 'y' | 'z', num: number) => void;
    },
    transfer?: {varKey: string; onTransfer: () => void}
  ): VarsVec3Row {
    const makeAxis = (axis: 'x' | 'y' | 'z') =>
      this.makeNumericField(
        `${label} ${axis.toUpperCase()}`,
        () => getAxisText(axis),
        (n) => onCommitAxis(axis, n),
        {
          step: scrubConfig.step,
          sensitivity: scrubConfig.sensitivity,
          min: scrubConfig.min,
          max: scrubConfig.max,
          format: scrubConfig.format,
          getNumValue: () => scrubConfig.getAxis(axis),
          onLiveNum: (n) => scrubConfig.onLiveAxis(axis, n),
        }
      );

    return {
      kind: 'vec3Row',
      label,
      fields: [makeAxis('x'), makeAxis('y'), makeAxis('z')],
      rowRect: emptyRect(),
      axisXPositions: [0, 0, 0],
      varKey: transfer?.varKey,
      onTransfer: transfer?.onTransfer,
    };
  }

  private makeColorRow(
    label: string,
    colorObj: THREE.Color,
    propertyPath: string,
    entity: EditableEntity
  ): VarsColorRow {
    let rowRef: VarsColorRow | null = null;

    const setColorHex = (hex: number, commit: boolean) => {
      colorObj.setHex(hex);
      const formatted = toHexLabel(colorObj);
      if (rowRef) {
        rowRef.hexText = formatted;
        rowRef.field.value = formatted;
      }
      this.markPausedVariableDirty(entity.id, propertyPath);
      this.surface.markDirty();
      if (commit) {
        this.callbacks.onPropertyChanged(
          entity,
          propertyPath,
          toJsHexLiteral(hex)
        );
      }
    };

    const field = this.makeTextField(
      label,
      '#d8dce6',
      () => toHexLabel(colorObj),
      (raw) => {
        const hex = parseHexColor(raw);
        if (hex === null) return;
        setColorHex(hex, true);
      }
    );

    const row: VarsColorRow = {
      kind: 'colorRow',
      id: this.nextId('col'),
      label,
      colorObj,
      hexText: toHexLabel(colorObj),
      field,
      onOpenPicker: (anchorWorldPos) => {
        this.callbacks.onOpenColorPicker({
          label: `${entity.label} ${label}`,
          initialHex: colorObj.getHex(),
          onLiveChange: (hex) => setColorHex(hex, false),
          onCommit: (hex) => setColorHex(hex, true),
          anchorWorldPos,
        });
      },
      rowRect: emptyRect(),
      swatchRect: emptyRect(),
      varKey: propertyPath,
      onTransfer: () =>
        this.triggerTransferVariable({
          entity,
          varKey: propertyPath,
          label,
          kind: 'property',
          propertyPath,
          jsValueExpression: toJsHexLiteral(colorObj.getHex()),
        }),
    };
    rowRef = row;
    return row;
  }

  private makeSliderRow(
    label: string,
    min: number,
    max: number,
    step: number,
    getValue: () => number,
    onLiveInput: (value: number) => void,
    onCommit: (value: number) => void,
    transfer?: {varKey: string; onTransfer: () => void}
  ): VarsSliderRow {
    return {
      kind: 'sliderRow',
      id: this.nextId('sld'),
      label,
      min,
      max,
      step,
      value: quantizeSlider(getValue(), min, max, step),
      getValue,
      onLiveInput,
      onCommit,
      rowRect: emptyRect(),
      trackRect: emptyRect(),
      hitRect: emptyRect(),
      varKey: transfer?.varKey,
      onTransfer: transfer?.onTransfer,
    };
  }

  private makeToggleRow(
    label: string,
    getValue: () => boolean,
    onChange: (next: boolean) => void,
    transfer?: {varKey: string; onTransfer: () => void}
  ): VarsToggleRow {
    return {
      kind: 'toggleRow',
      id: this.nextId('tog'),
      label,
      value: getValue(),
      getValue,
      onChange,
      rowRect: emptyRect(),
      toggleRect: emptyRect(),
      varKey: transfer?.varKey,
      onTransfer: transfer?.onTransfer,
    };
  }

  private rebuildForEntity(entity: EditableEntity, resetScroll: boolean): void {
    const obj = entity.object;

    const typeLabel = obj.type || 'Object3D';
    this.setWindowTitle(entity.label);
    this.setWindowSubtitle(
      `${typeLabel}${entity.identifier ? ` - ${entity.identifier}` : ''}`
    );

    const sections: VarsSection[] = [];

    // 1. General Object properties
    const nameField = this.makeTextField(
      'Object name',
      'Object name',
      () => obj.name || entity.label,
      (val) => {
        const trimmed = val.trim();
        if (!trimmed || trimmed === obj.name) return;
        obj.name = trimmed;
        entity.label = trimmed;
        this.setWindowTitle(trimmed);
        this.markPausedVariableDirty(entity.id, 'name');
        this.callbacks.onPropertyChanged(entity, 'name', JSON.stringify(trimmed));
      }
    );

    sections.push({
      title: 'Object',
      headerY: 0,
      rows: [
        {
          kind: 'textRow',
          label: 'Name',
          labelWidth: 58,
          field: nameField,
          rowRect: emptyRect(),
          varKey: 'name',
          onTransfer: () =>
            this.triggerTransferVariable({
              entity,
              varKey: 'name',
              label: 'Name',
              kind: 'property',
              propertyPath: 'name',
              jsValueExpression: JSON.stringify(obj.name || entity.label),
            }),
        },
        this.makeToggleRow(
          'Visible',
          () => obj.visible,
          (checked) => {
            obj.visible = checked;
            this.markPausedVariableDirty(entity.id, 'visible');
            this.callbacks.onPropertyChanged(entity, 'visible', String(checked));
          },
          {
            varKey: 'visible',
            onTransfer: () =>
              this.triggerTransferVariable({
                entity,
                varKey: 'visible',
                label: 'Visible',
                kind: 'property',
                propertyPath: 'visible',
                jsValueExpression: String(obj.visible),
              }),
          }
        ),
      ],
    });

    // 2. Transform properties
    const posRow = this.makeVec3Row(
      'Position (m)',
      (axis) => formatCompact(obj.position[axis]),
      (axis, num) => {
        obj.position[axis] = num;
        this.markPausedVariableDirty(entity.id, 'position');
        this.callbacks.onTransformChanged(entity);
      },
      {
        step: 0.01,
        sensitivity: 2.2,
        getAxis: (axis) => obj.position[axis],
        onLiveAxis: (axis, num) => {
          obj.position[axis] = num;
          this.markPausedVariableDirty(entity.id, 'position');
        },
      },
      {
        varKey: 'position',
        onTransfer: () =>
          this.triggerTransferVariable({
            entity,
            varKey: 'position',
            label: 'Position',
            kind: 'transform',
            transformComponent: 'position',
          }),
      }
    );

    const rotRow = this.makeVec3Row(
      'Rotation (deg)',
      (axis) => formatDeg(obj.rotation[axis]),
      (axis, deg) => {
        obj.rotation[axis] = THREE.MathUtils.degToRad(deg);
        this.markPausedVariableDirty(entity.id, 'rotation');
        this.callbacks.onTransformChanged(entity);
      },
      {
        step: 1,
        sensitivity: 240,
        format: (deg) => Number(deg.toFixed(1)).toString(),
        getAxis: (axis) => THREE.MathUtils.radToDeg(obj.rotation[axis]),
        onLiveAxis: (axis, deg) => {
          obj.rotation[axis] = THREE.MathUtils.degToRad(deg);
          this.markPausedVariableDirty(entity.id, 'rotation');
        },
      },
      {
        varKey: 'rotation',
        onTransfer: () =>
          this.triggerTransferVariable({
            entity,
            varKey: 'rotation',
            label: 'Rotation',
            kind: 'transform',
            transformComponent: 'rotation',
          }),
      }
    );

    const sclRow = this.makeVec3Row(
      'Scale',
      (axis) => formatCompact(obj.scale[axis]),
      (axis, num) => {
        obj.scale[axis] = THREE.MathUtils.clamp(num, 0.05, 10);
        this.markPausedVariableDirty(entity.id, 'scale');
        this.callbacks.onTransformChanged(entity);
      },
      {
        step: 0.02,
        sensitivity: 3.0,
        min: 0.05,
        max: 10,
        getAxis: (axis) => obj.scale[axis],
        onLiveAxis: (axis, num) => {
          obj.scale[axis] = THREE.MathUtils.clamp(num, 0.05, 10);
          this.markPausedVariableDirty(entity.id, 'scale');
        },
      },
      {
        varKey: 'scale',
        onTransfer: () =>
          this.triggerTransferVariable({
            entity,
            varKey: 'scale',
            label: 'Scale',
            kind: 'transform',
            transformComponent: 'scale',
          }),
      }
    );

    const resetRow: VarsButtonRow = {
      kind: 'buttonRow',
      id: this.nextId('btn'),
      label: 'Reset Transform',
      onClick: () => {
        this.callbacks.onResetTransform(entity);
        this.markPausedVariableDirty(entity.id, 'position');
        this.markPausedVariableDirty(entity.id, 'rotation');
        this.markPausedVariableDirty(entity.id, 'scale');
        this.refreshTransformValues(true);
      },
      rowRect: emptyRect(),
      btnRect: emptyRect(),
    };

    sections.push({
      title: 'Transform',
      headerY: 0,
      rows: [posRow, rotRow, sclRow, resetRow],
    });

    // 3. Mesh Material properties
    const mesh = obj as THREE.Mesh;
    const rawMat = mesh.isMesh
      ? Array.isArray(mesh.material)
        ? mesh.material[0]
        : mesh.material
      : null;

    if (rawMat) {
      const matRows: VarsRow[] = [];
      const matAny = rawMat as unknown as Record<string, unknown>;

      if (matAny.color instanceof THREE.Color) {
        matRows.push(
          this.makeColorRow('Color', matAny.color, 'material.color', entity)
        );
      }
      if (matAny.emissive instanceof THREE.Color) {
        matRows.push(
          this.makeColorRow(
            'Emissive',
            matAny.emissive,
            'material.emissive',
            entity
          )
        );
      }
      if (typeof matAny.roughness === 'number') {
        matRows.push(
          this.makeSliderRow(
            'Roughness',
            0,
            1,
            0.02,
            () => (typeof matAny.roughness === 'number' ? matAny.roughness : 0.5),
            (val) => {
              matAny.roughness = val;
              this.markPausedVariableDirty(entity.id, 'material.roughness');
            },
            (val) => {
              this.markPausedVariableDirty(entity.id, 'material.roughness');
              this.callbacks.onPropertyChanged(
                entity,
                'material.roughness',
                Number(val.toFixed(2)).toString()
              );
            },
            {
              varKey: 'material.roughness',
              onTransfer: () =>
                this.triggerTransferVariable({
                  entity,
                  varKey: 'material.roughness',
                  label: 'Roughness',
                  kind: 'property',
                  propertyPath: 'material.roughness',
                  jsValueExpression: Number(
                    (typeof matAny.roughness === 'number'
                      ? matAny.roughness
                      : 0.5
                    ).toFixed(2)
                  ).toString(),
                }),
            }
          )
        );
      }
      if (typeof matAny.metalness === 'number') {
        matRows.push(
          this.makeSliderRow(
            'Metalness',
            0,
            1,
            0.02,
            () => (typeof matAny.metalness === 'number' ? matAny.metalness : 0),
            (val) => {
              matAny.metalness = val;
              this.markPausedVariableDirty(entity.id, 'material.metalness');
            },
            (val) => {
              this.markPausedVariableDirty(entity.id, 'material.metalness');
              this.callbacks.onPropertyChanged(
                entity,
                'material.metalness',
                Number(val.toFixed(2)).toString()
              );
            },
            {
              varKey: 'material.metalness',
              onTransfer: () =>
                this.triggerTransferVariable({
                  entity,
                  varKey: 'material.metalness',
                  label: 'Metalness',
                  kind: 'property',
                  propertyPath: 'material.metalness',
                  jsValueExpression: Number(
                    (typeof matAny.metalness === 'number'
                      ? matAny.metalness
                      : 0
                    ).toFixed(2)
                  ).toString(),
                }),
            }
          )
        );
      }
      matRows.push(
        this.makeSliderRow(
          'Opacity',
          0.05,
          1,
          0.02,
          () => rawMat.opacity,
          (val) => {
            const nextTransparent = val < 0.99;
            if (rawMat.transparent !== nextTransparent) {
              rawMat.transparent = nextTransparent;
              rawMat.needsUpdate = true;
            }
            rawMat.opacity = val;
            this.markPausedVariableDirty(entity.id, 'material.opacity');
          },
          (val) => {
            this.markPausedVariableDirty(entity.id, 'material.opacity');
            this.callbacks.onPropertyChanged(
              entity,
              'material.opacity',
              Number(val.toFixed(2)).toString()
            );
          },
          {
            varKey: 'material.opacity',
            onTransfer: () =>
              this.triggerTransferVariable({
                entity,
                varKey: 'material.opacity',
                label: 'Opacity',
                kind: 'property',
                propertyPath: 'material.opacity',
                jsValueExpression: Number(rawMat.opacity.toFixed(2)).toString(),
              }),
          }
        )
      );
      if (typeof matAny.wireframe === 'boolean') {
        matRows.push(
          this.makeToggleRow(
            'Wireframe',
            () => Boolean(matAny.wireframe),
            (checked) => {
              matAny.wireframe = checked;
              this.markPausedVariableDirty(entity.id, 'material.wireframe');
              this.callbacks.onPropertyChanged(
                entity,
                'material.wireframe',
                String(checked)
              );
            },
            {
              varKey: 'material.wireframe',
              onTransfer: () =>
                this.triggerTransferVariable({
                  entity,
                  varKey: 'material.wireframe',
                  label: 'Wireframe',
                  kind: 'property',
                  propertyPath: 'material.wireframe',
                  jsValueExpression: String(Boolean(matAny.wireframe)),
                }),
            }
          )
        );
      }
      sections.push({
        title: `Material (${rawMat.type})`,
        headerY: 0,
        rows: matRows,
      });
    }

    // 4. Light properties
    if ((obj as THREE.Light).isLight) {
      const light = obj as THREE.Light;
      const lightRows: VarsRow[] = [
        this.makeColorRow('Color', light.color, 'color', entity),
        this.makeSliderRow(
          'Intensity',
          0,
          10,
          0.1,
          () => light.intensity,
          (val) => {
            light.intensity = val;
            this.markPausedVariableDirty(entity.id, 'intensity');
          },
          (val) => {
            this.markPausedVariableDirty(entity.id, 'intensity');
            this.callbacks.onPropertyChanged(
              entity,
              'intensity',
              Number(val.toFixed(2)).toString()
            );
          },
          {
            varKey: 'intensity',
            onTransfer: () =>
              this.triggerTransferVariable({
                entity,
                varKey: 'intensity',
                label: 'Intensity',
                kind: 'property',
                propertyPath: 'intensity',
                jsValueExpression: Number(light.intensity.toFixed(2)).toString(),
              }),
          }
        ),
      ];
      if ((light as THREE.HemisphereLight).isHemisphereLight) {
        const hemi = light as THREE.HemisphereLight;
        lightRows.push(
          this.makeColorRow('Ground', hemi.groundColor, 'groundColor', entity)
        );
      }
      if (
        (light as THREE.PointLight).isPointLight ||
        (light as THREE.SpotLight).isSpotLight
      ) {
        const distLight = light as THREE.PointLight | THREE.SpotLight;
        lightRows.push(
          this.makeSliderRow(
            'Distance',
            0,
            25,
            0.25,
            () => distLight.distance,
            (val) => {
              distLight.distance = val;
              this.markPausedVariableDirty(entity.id, 'distance');
            },
            (val) => {
              this.markPausedVariableDirty(entity.id, 'distance');
              this.callbacks.onPropertyChanged(
                entity,
                'distance',
                Number(val.toFixed(2)).toString()
              );
            },
            {
              varKey: 'distance',
              onTransfer: () =>
                this.triggerTransferVariable({
                  entity,
                  varKey: 'distance',
                  label: 'Distance',
                  kind: 'property',
                  propertyPath: 'distance',
                  jsValueExpression: Number(
                    distLight.distance.toFixed(2)
                  ).toString(),
                }),
            }
          )
        );
      }
      sections.push({
        title: `Light (${light.type})`,
        headerY: 0,
        rows: lightRows,
      });
    }

    // 5. UICard dimensions (when applicable)
    if (obj instanceof xb.UICard && typeof obj.size.width === 'number') {
      const wField = this.makeNumericField(
        'Card width',
        () =>
          typeof obj.size.width === 'number'
            ? formatCompact(obj.size.width)
            : '0.5',
        (n) => {
          const clamped = THREE.MathUtils.clamp(n, 0.12, 2.5);
          obj.size.width = clamped;
          this.markPausedVariableDirty(entity.id, 'size.width');
          this.callbacks.onPropertyChanged(
            entity,
            'size.width',
            formatCompact(clamped)
          );
        },
        {
          step: 0.02,
          sensitivity: 1.5,
          min: 0.12,
          max: 2.5,
          getNumValue: () =>
            typeof obj.size.width === 'number' ? obj.size.width : 0.5,
          onLiveNum: (n) => {
            obj.size.width = THREE.MathUtils.clamp(n, 0.12, 2.5);
            this.markPausedVariableDirty(entity.id, 'size.width');
          },
        }
      );
      sections.push({
        title: 'Spatial Card',
        headerY: 0,
        rows: [
          {
            kind: 'textRow',
            label: 'Width (m)',
            labelWidth: 78,
            field: wField,
            rowRect: emptyRect(),
            varKey: 'size.width',
            onTransfer: () =>
              this.triggerTransferVariable({
                entity,
                varKey: 'size.width',
                label: 'Width',
                kind: 'property',
                propertyPath: 'size.width',
                jsValueExpression: formatCompact(
                  typeof obj.size.width === 'number' ? obj.size.width : 0.5
                ),
              }),
          },
        ],
      });
    }

    // 6. Exposed custom userData primitive properties
    const customEntries = Object.entries(obj.userData ?? {}).filter(([k, v]) => {
      if (INTERNAL_USERDATA_PREFIXES.some((p) => k.startsWith(p))) return false;
      return (
        typeof v === 'number' ||
        typeof v === 'string' ||
        typeof v === 'boolean'
      );
    });
    if (customEntries.length > 0) {
      const customRows: VarsRow[] = [];
      for (const [key, value] of customEntries) {
        const varKey = `userData.${key}`;
        if (typeof value === 'boolean') {
          customRows.push(
            this.makeToggleRow(
              key,
              () => Boolean(obj.userData[key]),
              (checked) => {
                obj.userData[key] = checked;
                this.markPausedVariableDirty(entity.id, varKey);
                this.callbacks.onPropertyChanged(
                  entity,
                  varKey,
                  String(checked)
                );
              },
              {
                varKey,
                onTransfer: () =>
                  this.triggerTransferVariable({
                    entity,
                    varKey,
                    label: key,
                    kind: 'property',
                    propertyPath: varKey,
                    jsValueExpression: String(Boolean(obj.userData[key])),
                  }),
              }
            )
          );
        } else if (typeof value === 'number') {
          const numField = this.makeNumericField(
            key,
            () =>
              formatCompact(
                typeof obj.userData[key] === 'number'
                  ? (obj.userData[key] as number)
                  : value
              ),
            (n) => {
              obj.userData[key] = n;
              this.markPausedVariableDirty(entity.id, varKey);
              this.callbacks.onPropertyChanged(
                entity,
                varKey,
                formatCompact(n)
              );
            },
            {
              step: 0.05,
              sensitivity: 4.0,
              getNumValue: () =>
                typeof obj.userData[key] === 'number'
                  ? (obj.userData[key] as number)
                  : value,
              onLiveNum: (n) => {
                obj.userData[key] = n;
                this.markPausedVariableDirty(entity.id, varKey);
              },
            }
          );
          customRows.push({
            kind: 'textRow',
            label: key,
            labelWidth: 82,
            field: numField,
            rowRect: emptyRect(),
            varKey,
            onTransfer: () =>
              this.triggerTransferVariable({
                entity,
                varKey,
                label: key,
                kind: 'property',
                propertyPath: varKey,
                jsValueExpression: formatCompact(
                  typeof obj.userData[key] === 'number'
                    ? (obj.userData[key] as number)
                    : value
                ),
              }),
          });
        } else {
          const strField = this.makeTextField(
            key,
            key,
            () => String(obj.userData[key] ?? value),
            (next) => {
              obj.userData[key] = next;
              this.markPausedVariableDirty(entity.id, varKey);
              this.callbacks.onPropertyChanged(
                entity,
                varKey,
                JSON.stringify(next)
              );
            }
          );
          customRows.push({
            kind: 'textRow',
            label: key,
            labelWidth: 82,
            field: strField,
            rowRect: emptyRect(),
            varKey,
            onTransfer: () =>
              this.triggerTransferVariable({
                entity,
                varKey,
                label: key,
                kind: 'property',
                propertyPath: varKey,
                jsValueExpression: JSON.stringify(
                  String(obj.userData[key] ?? value)
                ),
              }),
          });
        }
      }
      sections.push({
        title: 'Exposed Data',
        headerY: 0,
        rows: customRows,
      });
    }

    this.surface.setPausedTransferState(
      this.pausedPlayMode,
      this.getDirtySetForEntity(entity.id)
    );
    this.surface.setSections(sections, resetScroll);
  }

  setTextScale(scale: number): void {
    this.applyTextScale(scale);
    this.surface.setTextScale(scale);
  }

  dispose(): void {
    this.surface.dispose();
  }
}
