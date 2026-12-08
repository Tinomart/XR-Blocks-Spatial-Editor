import * as THREE from 'three';
import * as xb from 'xrblocks';

import {STUDIO_COLORS} from './StudioTheme';
import type {HandPinchState, HandSide} from './XRHandOccluder';

export interface ColorPickerSession {
  label: string;
  initialHex: number;
  onLiveChange: (hexInt: number) => void;
  onCommit: (hexInt: number) => void;
}

export interface ColorPicker3DOptions {
  enablePaletteAndEyedropper?: boolean;
  onEditPaletteSwatch?: (
    index: number,
    initialHex: number,
    anchorWorldPos: THREE.Vector3
  ) => void;
  onStartEyedropper?: (controller: xb.Controller) => void;
  onEndEyedropper?: (controller: xb.Controller) => void;
  onStartWheelRay?: (controller: xb.Controller) => void;
  onStartMoveRay?: (controller: xb.Controller) => void;
}

const PALETTE_STORAGE_KEY = 'xb_spatial_studio_color_palette_v1';
const DEFAULT_PALETTE_HEX = [
  0xf4f5f8,
  0xef4444,
  0xf59e0b,
  0x22c55e,
  0x3b82f6,
  0xa855f7,
];

const WHEEL_RADIUS = 0.125;
const DEPTH_HALF = 0.085; // -DEPTH_HALF = dark, +DEPTH_HALF = bright
const FOOTER_DPI = 3.0;
const UI_FONT =
  'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

const QUICK_PULL_ARMS_REACH_M = 0.46;
const QUICK_PULL_MIN_START_DIST_M = 0.55;
const QUICK_PUSH_AWAY_DIST_M = 1.28;
const QUICK_PUSH_MAX_START_DIST_M = 1.05;
const QUICK_PULL_SPEED_MID_DRAG_MPS = 0.85;
const QUICK_PULL_SPEED_RELEASE_MPS = 0.50;
const QUICK_PULL_MIN_DELTA_M = 0.075;
const QUICK_PULL_ANIM_MS = 240;

interface FooterRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

type FooterHitKind =
  | {kind: 'swatch'; index: number}
  | {kind: 'pick'}
  | {kind: 'done'}
  | {kind: 'background'};

const _camPos = new THREE.Vector3();
const _camRight = new THREE.Vector3();
const _camDir = new THREE.Vector3();
const _camFwd = new THREE.Vector3();
const _localPt = new THREE.Vector3();
const _localRay = new THREE.Ray();
const _invMat = new THREE.Matrix4();
const _lookMat = new THREE.Matrix4();
const _lookEye = new THREE.Vector3();
const _upVec = new THREE.Vector3(0, 1, 0);
const _worldQuat = new THREE.Quaternion();
const _parentQuatInv = new THREE.Quaternion();
const _rayHit = new THREE.Vector3();
const _planeNormal = new THREE.Vector3();
const _planeOrigin = new THREE.Vector3();
const _plane = new THREE.Plane();
const _quat = new THREE.Quaternion();
const _handDelta = new THREE.Vector3();
const _spawnWorld = new THREE.Vector3();
const _unitZ = new THREE.Vector3(0, 0, 1);
const _unitPlaneZ = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
const _topGrabBox = new THREE.Box3(
  new THREE.Vector3(-0.105, WHEEL_RADIUS + 0.008, -0.028),
  new THREE.Vector3(0.105, WHEEL_RADIUS + 0.052, 0.028)
);

let sharedHsvWheelTexture: THREE.CanvasTexture | null = null;

function getSharedHsvWheelTexture(): THREE.CanvasTexture {
  if (sharedHsvWheelTexture) return sharedHsvWheelTexture;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const img = ctx.createImageData(size, size);
    const data = img.data;
    const half = size * 0.5;
    const tmp = new THREE.Color();
    for (let y = 0; y < size; y++) {
      // Canvas Y=0 is top (+1 in UV/local Y), Canvas Y=size is bottom (-1)
      const ny = -(y - half + 0.5) / half;
      for (let x = 0; x < size; x++) {
        const nx = (x - half + 0.5) / half;
        const r = Math.min(1, Math.hypot(nx, ny));
        let h = Math.atan2(ny, nx) / (Math.PI * 2);
        if (h < 0) h += 1;
        hsvToThreeColor(h, r, 1.0, tmp);
        const idx = (y * size + x) * 4;
        data[idx] = Math.round(tmp.r * 255);
        data[idx + 1] = Math.round(tmp.g * 255);
        data[idx + 2] = Math.round(tmp.b * 255);
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  sharedHsvWheelTexture = tex;
  return tex;
}

function loadSavedPalette(): number[] {
  try {
    const raw = localStorage.getItem(PALETTE_STORAGE_KEY);
    if (!raw) return [...DEFAULT_PALETTE_HEX];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length === DEFAULT_PALETTE_HEX.length) {
      return parsed.map((v, i) =>
        typeof v === 'number' && Number.isFinite(v)
          ? v & 0xffffff
          : DEFAULT_PALETTE_HEX[i]
      );
    }
  } catch {
    // Ignore storage read errors.
  }
  return [...DEFAULT_PALETTE_HEX];
}

function savePalette(colors: number[]): void {
  try {
    localStorage.setItem(PALETTE_STORAGE_KEY, JSON.stringify(colors));
  } catch {
    // Ignore storage quota errors.
  }
}

function hexIntToCss(hexInt: number): string {
  return `#${(hexInt & 0xffffff).toString(16).padStart(6, '0')}`;
}

function pointInRect(px: number, py: number, r: FooterRect, pad = 0): boolean {
  return (
    px >= r.x - pad &&
    px <= r.x + r.w + pad &&
    py >= r.y - pad &&
    py <= r.y + r.h + pad
  );
}

function tracePill(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function hsvToThreeColor(
  h: number,
  s: number,
  v: number,
  out: THREE.Color
): THREE.Color {
  const hh = ((h % 1) + 1) % 1;
  const c = v * s;
  const x = c * (1 - Math.abs(((hh * 6) % 2) - 1));
  const m = v - c;
  let r = 0;
  let g = 0;
  let b = 0;
  const sector = Math.floor(hh * 6);
  if (sector === 0) {
    r = c;
    g = x;
  } else if (sector === 1) {
    r = x;
    g = c;
  } else if (sector === 2) {
    g = c;
    b = x;
  } else if (sector === 3) {
    g = x;
    b = c;
  } else if (sector === 4) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }
  return out.setRGB(r + m, g + m, b + m);
}

function threeColorToHsv(color: THREE.Color): {h: number; s: number; v: number} {
  const r = color.r;
  const g = color.g;
  const b = color.b;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const v = max;
  const s = max === 0 ? 0 : d / max;
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  return {h, s, v};
}

/**
 * Ultra-lightweight Spatial 3D HSV Color Wheel Picker (`xb.Script`).
 *
 * Zero-UIKit Architecture (~0.1ms GPU, 0 FPS drop):
 * - No `xb.UICard` / UIKit root mount or Yoga layout passes!
 * - Footer is ONE plain opaque-alphaTest `THREE.Mesh` (`PlaneGeometry` + `CanvasTexture`).
 * - HSV wheel disc uses a shared pre-baked `CanvasTexture` + `MeshBasicMaterial.color` brightness.
 * - `wheelMesh`, `grabBarMesh`, `bottomGrabBarMesh`, and `footerMesh` are ALL directly
 *   ray-hittable so XR Blocks' reticle stops cleanly on the picker and background panels
 *   never steal clicks.
 * - Supports quick-pull toward the user to fly cleanly to arm's reach.
 */
export class ColorPicker3D extends xb.Script {
  private readonly options: ColorPicker3DOptions;
  private readonly wheelMesh: THREE.Mesh;
  private readonly wheelMat: THREE.MeshBasicMaterial;
  private readonly orbGroup = new THREE.Group();
  private readonly orbMesh: THREE.Mesh;
  private readonly orbMat: THREE.MeshBasicMaterial;
  private readonly haloMat: THREE.MeshBasicMaterial;
  private readonly grabBarMesh: THREE.Mesh;
  private readonly bottomGrabBarMesh: THREE.Mesh;
  private readonly grabBarMat: THREE.MeshBasicMaterial;
  private readonly footerMesh: THREE.Mesh;
  private readonly footerCanvas: HTMLCanvasElement;
  private readonly footerCtx: CanvasRenderingContext2D;
  private readonly footerTexture: THREE.CanvasTexture;
  private readonly disposableGeos: THREE.BufferGeometry[] = [];
  private readonly disposableMats: THREE.Material[] = [];

  private readonly showPaletteAndPick: boolean;
  private readonly paletteHex: number[] = loadSavedPalette();
  private readonly footerLogicalW: number;
  private readonly footerLogicalH: number;
  private readonly footerWidthM: number;
  private readonly footerHeightM: number;
  private readonly footerCenterY: number;
  private readonly bottomBarY: number;
  private readonly bottomGrabBox: THREE.Box3;
  private readonly wheelHitBox: THREE.Box3;

  private readonly swatchRects: FooterRect[] = [];
  private readonly pickRect: FooterRect = {x: 0, y: 0, w: 0, h: 0};
  private readonly doneRect: FooterRect = {x: 0, y: 0, w: 0, h: 0};

  private defaultTitle = 'Color Wheel';
  private titleStr = 'Color Wheel';
  private hexStr = '#ffffff  100%';
  private activePaletteIdx = -1;
  private eyedropperActive = false;
  private pressedButton: 'done' | 'pick' | number | null = null;
  private textScale = 1.0;
  private footerDirty = true;
  private lastFooterRepaintMs = 0;

  private pendingRayAction: FooterHitKind | null = null;
  private pendingRayController: xb.Controller | null = null;
  private activePickController: xb.Controller | null = null;
  private fingerPressedAction: Record<HandSide, FooterHitKind | null> = {
    left: null,
    right: null,
  };

  private session: ColorPickerSession | null = null;
  private hue = 0.58;
  private saturation = 0.6;
  private brightness = 0.9;
  private readonly liveColor = new THREE.Color();

  private grabbing = false;
  private hovered = false;
  private grabBarHovered = false;
  private grabMode: 'point' | 'ray' = 'point';
  private rayStartHandPos = new THREE.Vector3();
  private rayStartBrightness = 0.9;
  private changedDuringGrab = false;

  // Window reposition drag state + Quick-Pull velocity tracking
  private movingWindow = false;
  private moveMode: 'point' | 'ray' = 'ray';
  private moveStartHandPos = new THREE.Vector3();
  private moveStartDepthAxis = new THREE.Vector3();
  private moveStartRayDist = 0.7;
  private moveOffsetWorld = new THREE.Vector3();
  private moveStartCamDist = 0;
  private moveStartHandCamDist = 0;
  private readonly pullSamples: Array<{t: number; handDist: number}> = [];
  private quickPullTriggeredDuringMove = false;

  // Smooth fly-to-arm's-reach animation state
  private flyAnimActive = false;
  private flyAnimStartMs = 0;
  private readonly flyStartPos = new THREE.Vector3();
  private readonly flyStartQuat = new THREE.Quaternion();
  private readonly flyTargetPos = new THREE.Vector3();
  private readonly flyTargetQuat = new THREE.Quaternion();
  private gazeInteractable = true;

  constructor(options: ColorPicker3DOptions = {}) {
    super();
    this.options = options;
    const enablePaletteAndEyedropper =
      options.enablePaletteAndEyedropper !== false;
    this.showPaletteAndPick = enablePaletteAndEyedropper;

    this.name = enablePaletteAndEyedropper
      ? 'SpatialColorPicker3D'
      : 'SpatialPaletteSwatchPicker3D';
    this.visible = false;

    // 1. Pre-baked HSV Wheel Disc (plain opaque MeshBasicMaterial, 0 custom shaders!)
    const wheelGeo = new THREE.CircleGeometry(WHEEL_RADIUS, 40);
    this.wheelMat = new THREE.MeshBasicMaterial({
      map: getSharedHsvWheelTexture(),
      color: 0xffffff,
      side: THREE.DoubleSide,
    });
    this.wheelMesh = new THREE.Mesh(wheelGeo, this.wheelMat);
    this.wheelMesh.name = 'ColorWheelDisc';
    // Directly ray-hittable so XR Blocks reticle lands cleanly on the wheel!
    this.wheelMesh.xb = {pointerEvents: 'auto'};
    this.add(this.wheelMesh);

    // 2. Lean 3D Brightness Depth Rings (opaque MeshBasicMaterial)
    const ringGeo = new THREE.TorusGeometry(WHEEL_RADIUS + 0.004, 0.0028, 6, 28);
    const backRingMat = new THREE.MeshBasicMaterial({color: 0x3f4350});
    const midRingMat = new THREE.MeshBasicMaterial({color: 0x8b92a3});
    const frontRingMat = new THREE.MeshBasicMaterial({color: 0xe5e7eb});

    const backRing = new THREE.Mesh(ringGeo, backRingMat);
    backRing.position.z = -DEPTH_HALF;
    backRing.xb = {pointerEvents: 'none'};
    const midRing = new THREE.Mesh(ringGeo, midRingMat);
    midRing.position.z = 0;
    midRing.xb = {pointerEvents: 'none'};
    const frontRing = new THREE.Mesh(ringGeo, frontRingMat);
    frontRing.position.z = DEPTH_HALF;
    frontRing.xb = {pointerEvents: 'none'};
    this.add(backRing, midRing, frontRing);

    const axisGeo = new THREE.CylinderGeometry(0.0016, 0.0016, DEPTH_HALF * 2, 6);
    axisGeo.rotateX(Math.PI / 2);
    const axisMat = new THREE.MeshBasicMaterial({color: 0x6b7280});
    const axisRod = new THREE.Mesh(axisGeo, axisMat);
    axisRod.xb = {pointerEvents: 'none'};
    this.add(axisRod);

    // 3. Live 3D Color Picker Orb + halo ring
    const orbGeo = new THREE.SphereGeometry(0.017, 14, 12);
    this.orbMat = new THREE.MeshBasicMaterial({color: 0xffffff});
    this.orbMesh = new THREE.Mesh(orbGeo, this.orbMat);
    this.orbMesh.name = 'ColorPickerOrb';
    this.orbMesh.xb = {pointerEvents: 'none'};

    const haloGeo = new THREE.TorusGeometry(0.021, 0.0024, 6, 20);
    this.haloMat = new THREE.MeshBasicMaterial({color: 0xe1e2e8});
    const halo = new THREE.Mesh(haloGeo, this.haloMat);
    halo.xb = {pointerEvents: 'none'};
    this.orbGroup.add(this.orbMesh, halo);
    this.add(this.orbGroup);

    // 4. Plain 2-Triangle Footer Mesh (ZERO xb.UICard / UIKit root overhead!)
    this.footerLogicalW = enablePaletteAndEyedropper ? 340 : 270;
    this.footerLogicalH = enablePaletteAndEyedropper ? 122 : 82;
    this.footerWidthM = enablePaletteAndEyedropper ? 0.35 : 0.28;
    this.footerHeightM =
      this.footerWidthM * (this.footerLogicalH / this.footerLogicalW);
    this.footerCenterY = -(
      WHEEL_RADIUS +
      0.024 +
      this.footerHeightM * 0.5
    );
    this.bottomBarY = this.footerCenterY - this.footerHeightM * 0.5 - 0.022;

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(this.footerLogicalW * FOOTER_DPI);
    canvas.height = Math.round(this.footerLogicalH * FOOTER_DPI);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not create 2D canvas context for ColorPicker3D footer.');
    }
    this.footerCanvas = canvas;
    this.footerCtx = ctx;

    const footerTex = new THREE.CanvasTexture(canvas);
    footerTex.colorSpace = THREE.SRGBColorSpace;
    footerTex.generateMipmaps = true;
    footerTex.minFilter = THREE.LinearMipmapLinearFilter;
    footerTex.magFilter = THREE.LinearFilter;
    const renderer = xb.core.renderer as THREE.WebGLRenderer | undefined;
    const maxAniso = renderer?.capabilities?.getMaxAnisotropy?.() ?? 4;
    footerTex.anisotropy = Math.min(4, maxAniso);
    this.footerTexture = footerTex;

    const footerGeo = new THREE.PlaneGeometry(
      this.footerWidthM,
      this.footerHeightM
    );
    const footerMat = new THREE.MeshBasicMaterial({
      map: footerTex,
      alphaTest: 0.45,
      side: THREE.DoubleSide,
    });
    this.footerMesh = new THREE.Mesh(footerGeo, footerMat);
    this.footerMesh.name = enablePaletteAndEyedropper
      ? 'ColorPickerFooterMesh'
      : 'PaletteSwatchFooterMesh';
    this.footerMesh.position.set(0, this.footerCenterY, 0);
    // Directly ray-hittable so XR Blocks reticle stops cleanly on swatches/Pick/Done!
    this.footerMesh.xb = {pointerEvents: 'auto'};
    this.add(this.footerMesh);

    // 5. Sleek top AND bottom spatial grab handle pills (ray-hittable!)
    const grabBarGeo = new THREE.CapsuleGeometry(0.0085, 0.11, 4, 10);
    grabBarGeo.rotateZ(Math.PI / 2);
    this.grabBarMat = new THREE.MeshBasicMaterial({color: 0xc2c8d4});
    this.grabBarMesh = new THREE.Mesh(grabBarGeo, this.grabBarMat);
    this.grabBarMesh.name = 'ColorPickerGrabBar';
    this.grabBarMesh.position.set(0, WHEEL_RADIUS + 0.028, 0);
    this.grabBarMesh.xb = {pointerEvents: 'auto'};
    this.add(this.grabBarMesh);

    this.bottomGrabBarMesh = new THREE.Mesh(grabBarGeo, this.grabBarMat);
    this.bottomGrabBarMesh.name = 'ColorPickerBottomGrabBar';
    this.bottomGrabBarMesh.position.set(0, this.bottomBarY, 0);
    this.bottomGrabBarMesh.xb = {pointerEvents: 'auto'};
    this.add(this.bottomGrabBarMesh);

    this.bottomGrabBox = new THREE.Box3(
      new THREE.Vector3(-0.11, this.bottomBarY - 0.024, -0.028),
      new THREE.Vector3(0.11, this.bottomBarY + 0.024, 0.028)
    );
    const hr = WHEEL_RADIUS + 0.014;
    const hz = DEPTH_HALF + 0.014;
    this.wheelHitBox = new THREE.Box3(
      new THREE.Vector3(-hr, -hr, -hz),
      new THREE.Vector3(hr, hr, hz)
    );

    this.disposableGeos.push(
      wheelGeo,
      ringGeo,
      axisGeo,
      orbGeo,
      haloGeo,
      footerGeo,
      grabBarGeo
    );
    this.disposableMats.push(
      this.wheelMat,
      backRingMat,
      midRingMat,
      frontRingMat,
      axisMat,
      this.orbMat,
      this.haloMat,
      footerMat,
      this.grabBarMat
    );

    this.computeFooterLayout();
    this.repaintFooterNow();
  }

  private computeFooterLayout(): void {
    const W = this.footerLogicalW;
    const padX = 14;
    this.swatchRects.length = 0;

    if (this.showPaletteAndPick) {
      const count = this.paletteHex.length;
      const swatchSize = 30;
      const availW = W - padX * 2;
      const gap = count > 1 ? (availW - count * swatchSize) / (count - 1) : 0;
      const swatchY = 36;
      for (let i = 0; i < count; i++) {
        this.swatchRects.push({
          x: padX + i * (swatchSize + gap),
          y: swatchY,
          w: swatchSize,
          h: swatchSize,
        });
      }
      const actionY = 78;
      const btnH = 32;
      const doneW = 74;
      const pickW = 70;
      this.doneRect.x = W - padX - doneW;
      this.doneRect.y = actionY;
      this.doneRect.w = doneW;
      this.doneRect.h = btnH;

      this.pickRect.x = this.doneRect.x - 8 - pickW;
      this.pickRect.y = actionY;
      this.pickRect.w = pickW;
      this.pickRect.h = btnH;
    } else {
      const actionY = 38;
      const btnH = 32;
      const doneW = 78;
      this.doneRect.x = W - padX - doneW;
      this.doneRect.y = actionY;
      this.doneRect.w = doneW;
      this.doneRect.h = btnH;
      this.pickRect.w = 0;
      this.pickRect.h = 0;
    }
  }

  private hitTestFooter(x: number, y: number): FooterHitKind {
    if (pointInRect(x, y, this.doneRect, 5)) {
      return {kind: 'done'};
    }
    if (this.showPaletteAndPick && pointInRect(x, y, this.pickRect, 5)) {
      return {kind: 'pick'};
    }
    for (let i = 0; i < this.swatchRects.length; i++) {
      if (pointInRect(x, y, this.swatchRects[i], 4)) {
        return {kind: 'swatch', index: i};
      }
    }
    return {kind: 'background'};
  }

  private worldPointToFooterLogical(
    worldPoint: THREE.Vector3
  ): {x: number; y: number; localZ: number; inside: boolean} {
    this.footerMesh.updateWorldMatrix(true, false);
    _localPt.copy(worldPoint);
    this.footerMesh.worldToLocal(_localPt);
    const halfW = this.footerWidthM * 0.5;
    const halfH = this.footerHeightM * 0.5;
    const inside =
      Math.abs(_localPt.x) <= halfW + 0.008 &&
      Math.abs(_localPt.y) <= halfH + 0.008;
    const u = THREE.MathUtils.clamp((_localPt.x + halfW) / this.footerWidthM, 0, 1);
    const v = THREE.MathUtils.clamp((_localPt.y + halfH) / this.footerHeightM, 0, 1);
    return {
      x: u * this.footerLogicalW,
      y: (1 - v) * this.footerLogicalH,
      localZ: _localPt.z,
      inside,
    };
  }

  private rayToFooterLogical(ray: THREE.Ray): {x: number; y: number} | null {
    this.footerMesh.updateWorldMatrix(true, false);
    if (Math.abs(this.footerMesh.matrixWorld.determinant()) < 1e-12) return null;
    _invMat.copy(this.footerMesh.matrixWorld).invert();
    _localRay.copy(ray).applyMatrix4(_invMat);
    if (!_localRay.intersectPlane(_unitPlaneZ, _localPt)) return null;
    const halfW = this.footerWidthM * 0.5;
    const halfH = this.footerHeightM * 0.5;
    const u = THREE.MathUtils.clamp((_localPt.x + halfW) / this.footerWidthM, 0, 1);
    const v = THREE.MathUtils.clamp((_localPt.y + halfH) / this.footerHeightM, 0, 1);
    return {
      x: u * this.footerLogicalW,
      y: (1 - v) * this.footerLogicalH,
    };
  }

  // --- XR Blocks Direct Ray Hooks (rays NEVER pass through ColorPicker3D!) ---

  onHoverEnter(event: xb.HoverEvent): void {
    if (!this.visible) return;
    event.stopPropagation();
    const hitObj = event.intersection?.object ?? event.target;
    if (hitObj === this.grabBarMesh || hitObj === this.bottomGrabBarMesh) {
      this.setGrabBarHovered(true);
    } else if (hitObj === this.wheelMesh) {
      this.setHovered(true);
    }
  }

  onHoverExit(event: xb.HoverEvent): void {
    event.stopPropagation();
    if (!this.grabbing) this.setHovered(false);
    if (!this.movingWindow) this.setGrabBarHovered(false);
  }

  onObjectSelectStart(event: xb.SelectEvent): void {
    if (!this.visible) return;
    const controller = event.source.controller;
    if (!controller) return;
    event.stopPropagation();
    event.stopGlobalPropagation();

    const hitObj = event.intersection?.object ?? event.target;

    if (hitObj === this.footerMesh) {
      let px: {x: number; y: number} | null = null;
      if (event.intersection?.uv) {
        px = {
          x: THREE.MathUtils.clamp(event.intersection.uv.x, 0, 1) * this.footerLogicalW,
          y: (1 - THREE.MathUtils.clamp(event.intersection.uv.y, 0, 1)) * this.footerLogicalH,
        };
      } else if (event.intersection?.point) {
        const res = this.worldPointToFooterLogical(event.intersection.point);
        px = {x: res.x, y: res.y};
      }
      const hit = px ? this.hitTestFooter(px.x, px.y) : {kind: 'background' as const};
      if (hit.kind === 'background') {
        this.options.onStartMoveRay?.(controller);
        return;
      }
      if (hit.kind === 'pick') {
        this.activePickController = controller;
        this.pressedButton = 'pick';
        this.footerDirty = true;
        this.repaintFooterNow();
        this.options.onStartEyedropper?.(controller);
        return;
      }
      this.pendingRayAction = hit;
      this.pendingRayController = controller;
      this.pressedButton = hit.kind === 'done' ? 'done' : hit.index;
      this.footerDirty = true;
      this.repaintFooterNow();
      return;
    }

    if (hitObj === this.grabBarMesh || hitObj === this.bottomGrabBarMesh) {
      this.options.onStartMoveRay?.(controller);
      return;
    }

    // Wheel disc or picker body
    this.options.onStartWheelRay?.(controller);
  }

  onObjectSelectEnd(event: xb.SelectEndEvent): void {
    this.finishRayFooterPress(event.source.controller, true);
  }

  onSelectEnd(event: xb.SelectEndEvent): void {
    this.finishRayFooterPress(event.source.controller, true);
  }

  private finishRayFooterPress(
    controller: xb.Controller | undefined,
    allowClick: boolean
  ): void {
    if (controller && this.activePickController === controller) {
      this.activePickController = null;
      this.pressedButton = null;
      this.footerDirty = true;
      this.repaintFooterNow();
      this.options.onEndEyedropper?.(controller);
      return;
    }
    if (
      this.pendingRayAction &&
      (!this.pendingRayController || this.pendingRayController === controller)
    ) {
      const action = this.pendingRayAction;
      this.pendingRayAction = null;
      this.pendingRayController = null;
      this.pressedButton = null;
      this.footerDirty = true;
      this.repaintFooterNow();
      if (allowClick) {
        this.executeFooterAction(action);
      }
    }
  }

  private executeFooterAction(action: FooterHitKind): void {
    if (action.kind === 'done') {
      this.close();
    } else if (action.kind === 'swatch') {
      const idx = action.index;
      const swatchHex = this.paletteHex[idx];
      this.setColorHex(swatchHex, true);
      this.setActivePaletteEditIndex(idx);
      const anchor = this.getWorldPosition(new THREE.Vector3());
      this.options.onEditPaletteSwatch?.(idx, swatchHex, anchor);
    }
  }

  /**
   * Direct index-finger poke handler for the footer's Done & Palette Swatch
   * buttons (replaces UIKit `DirectFingerUIInteractor` overhead cleanly).
   */
  updateDirectFingerFooterTouch(
    leftHand: HandPinchState,
    rightHand: HandPinchState,
    suppressed: boolean
  ): {
    leftHovering: boolean;
    rightHovering: boolean;
    leftTouching: boolean;
    rightTouching: boolean;
  } {
    const out = {
      leftHovering: false,
      rightHovering: false,
      leftTouching: false,
      rightTouching: false,
    };
    if (!this.visible || suppressed) {
      if (this.fingerPressedAction.left || this.fingerPressedAction.right) {
        this.fingerPressedAction.left = null;
        this.fingerPressedAction.right = null;
        this.pressedButton = null;
        this.footerDirty = true;
      }
      return out;
    }

    const processSide = (side: HandSide, hand: HandPinchState) => {
      if (!hand.tracked || !hand.hasFingertips) {
        if (this.fingerPressedAction[side]) {
          this.fingerPressedAction[side] = null;
          this.pressedButton = null;
          this.footerDirty = true;
        }
        return;
      }
      const res = this.worldPointToFooterLogical(hand.indexTip);
      const inHover = res.inside && res.localZ >= -0.025 && res.localZ <= 0.058;
      const inPress = res.inside && res.localZ >= -0.028 && res.localZ <= 0.015;
      const released = !res.inside || res.localZ > 0.022;

      if (inHover) {
        if (side === 'left') out.leftHovering = true;
        else out.rightHovering = true;
      }

      const active = this.fingerPressedAction[side];
      if (!active) {
        if (inPress) {
          const hit = this.hitTestFooter(res.x, res.y);
          if (hit.kind === 'done' || hit.kind === 'swatch') {
            this.fingerPressedAction[side] = hit;
            this.pressedButton = hit.kind === 'done' ? 'done' : hit.index;
            this.footerDirty = true;
            this.repaintFooterNow();
            if (side === 'left') out.leftTouching = true;
            else out.rightTouching = true;
          }
        }
      } else {
        if (side === 'left') out.leftTouching = true;
        else out.rightTouching = true;
        if (released) {
          this.fingerPressedAction[side] = null;
          this.pressedButton = null;
          this.footerDirty = true;
          this.repaintFooterNow();
          this.executeFooterAction(active);
        }
      }
    };

    processSide('left', leftHand);
    processSide('right', rightHand);
    return out;
  }

  get isOpen(): boolean {
    return this.visible && this.session !== null;
  }

  get isGrabbing(): boolean {
    return this.grabbing;
  }

  get isMovingWindow(): boolean {
    return this.movingWindow;
  }

  setEyedropperActive(active: boolean, statusText?: string | null): void {
    const nextTitle = statusText ?? this.defaultTitle;
    if (this.eyedropperActive === active && this.titleStr === nextTitle) return;
    this.eyedropperActive = active;
    this.titleStr = nextTitle;
    this.footerDirty = true;
    this.repaintFooterNow();
  }

  setActivePaletteEditIndex(index: number): void {
    if (this.activePaletteIdx === index) return;
    this.activePaletteIdx = index;
    this.footerDirty = true;
    this.repaintFooterNow();
  }

  updatePaletteSwatch(index: number, hexInt: number, persist = true): void {
    if (index < 0 || index >= this.paletteHex.length) return;
    const clean = hexInt & 0xffffff;
    this.paletteHex[index] = clean;
    this.footerDirty = true;
    if (persist) {
      savePalette(this.paletteHex);
    }
  }

  setColorHex(hexInt: number, commit: boolean): void {
    const clean = hexInt & 0xffffff;
    this.liveColor.setHex(clean);
    const hsv = threeColorToHsv(this.liveColor);
    this.hue = hsv.h;
    this.saturation = hsv.s;
    this.brightness = Math.max(0.04, hsv.v);
    this.syncVisualsFromHsv();
    if (this.session) {
      this.session.onLiveChange(clean);
      if (commit) {
        this.session.onCommit(clean);
      }
    }
  }

  setGrabBarHovered(hovered: boolean): void {
    if (this.grabBarHovered === hovered) return;
    this.grabBarHovered = hovered;
    this.grabBarMat.color.setHex(
      hovered || this.movingWindow ? 0x60a5fa : 0xc2c8d4
    );
  }

  getCurrentColorHex(): number {
    return this.liveColor.getHex() & 0xffffff;
  }

  isPointNearEyedropperButton(worldPos: THREE.Vector3, padM = 0.014): boolean {
    if (!this.visible || !this.showPaletteAndPick || this.pickRect.w <= 0) {
      return false;
    }
    const res = this.worldPointToFooterLogical(worldPos);
    if (!res.inside || Math.abs(res.localZ) > 0.032) return false;
    return pointInRect(
      res.x,
      res.y,
      this.pickRect,
      Math.max(8, Math.round(padM * 900))
    );
  }

  isPointNearGrabBar(worldPos: THREE.Vector3, fingerRadius = 0.022): boolean {
    if (!this.visible) return false;
    this.updateWorldMatrix(true, false);
    _localPt.copy(worldPos);
    this.worldToLocal(_localPt);
    const topDy = _localPt.y - (WHEEL_RADIUS + 0.028);
    if (
      Math.abs(_localPt.x) <= 0.1 + fingerRadius &&
      Math.abs(topDy) <= 0.024 + fingerRadius &&
      Math.abs(_localPt.z) <= 0.035 + fingerRadius
    ) {
      return true;
    }
    const botDy = _localPt.y - this.bottomBarY;
    if (
      Math.abs(_localPt.x) <= 0.12 + fingerRadius &&
      Math.abs(botDy) <= 0.026 + fingerRadius &&
      Math.abs(_localPt.z) <= 0.035 + fingerRadius
    ) {
      return true;
    }
    // Footer background (only if fingertip is NOT on a swatch/Pick/Done button)
    const footerRes = this.worldPointToFooterLogical(worldPos);
    if (
      footerRes.inside &&
      Math.abs(footerRes.localZ) <= 0.028 + fingerRadius &&
      this.hitTestFooter(footerRes.x, footerRes.y).kind === 'background'
    ) {
      return true;
    }
    return false;
  }

  /** O(1) analytic ray test against top & bottom grab bars + footer background. */
  raycastGrabBar(ray: THREE.Ray): boolean {
    if (!this.visible) return false;
    this.updateWorldMatrix(true, false);
    if (Math.abs(this.matrixWorld.determinant()) < 1e-12) return false;
    _invMat.copy(this.matrixWorld).invert();
    _localRay.copy(ray).applyMatrix4(_invMat);
    if (
      _localRay.intersectBox(_topGrabBox, _localPt) !== null ||
      _localRay.intersectBox(this.bottomGrabBox, _localPt) !== null
    ) {
      return true;
    }
    const fpx = this.rayToFooterLogical(ray);
    if (fpx) {
      const halfW = this.footerWidthM * 0.5;
      const halfH = this.footerHeightM * 0.5;
      if (
        Math.abs(_localPt.x) <= halfW &&
        Math.abs(_localPt.y) <= halfH &&
        this.hitTestFooter(fpx.x, fpx.y).kind === 'background'
      ) {
        return true;
      }
    }
    return false;
  }

  beginWindowMovePoint(worldPoint: THREE.Vector3): boolean {
    if (!this.visible) return false;
    this.flyAnimActive = false;
    this.updateWorldMatrix(true, false);
    this.getWorldPosition(_spawnWorld);
    this.movingWindow = true;
    this.moveMode = 'point';
    this.moveOffsetWorld.subVectors(_spawnWorld, worldPoint);
    this.setGrabBarHovered(true);
    return true;
  }

  updateWindowMovePoint(worldPoint: THREE.Vector3): void {
    if (!this.movingWindow || this.moveMode !== 'point') return;
    _spawnWorld.copy(worldPoint).add(this.moveOffsetWorld);
    const cam = this.getActiveCam();
    if (cam) {
      cam.getWorldPosition(_camPos);
      this.placeAtWorldPosition(_spawnWorld, _camPos);
    } else if (this.parent) {
      this.parent.updateWorldMatrix(true, false);
      this.position.copy(_spawnWorld);
      this.parent.worldToLocal(this.position);
    } else {
      this.position.copy(_spawnWorld);
    }
  }

  beginWindowMoveRay(ray: THREE.Ray): boolean {
    if (!this.visible) return false;
    this.flyAnimActive = false;
    this.quickPullTriggeredDuringMove = false;
    this.pullSamples.length = 0;

    this.updateWorldMatrix(true, false);
    this.getWorldPosition(_spawnWorld);
    this.movingWindow = true;
    this.moveMode = 'ray';
    this.moveStartHandPos.copy(ray.origin);
    this.moveStartDepthAxis.copy(ray.direction).normalize();
    this.moveStartRayDist = THREE.MathUtils.clamp(
      ray.origin.distanceTo(_spawnWorld),
      0.3,
      3.5
    );
    _rayHit.copy(ray.origin).addScaledVector(ray.direction, this.moveStartRayDist);
    this.moveOffsetWorld.subVectors(_spawnWorld, _rayHit);

    const cam = this.getActiveCam();
    if (cam) {
      cam.updateWorldMatrix(true, false);
      cam.getWorldPosition(_camPos);
      this.moveStartCamDist = _spawnWorld.distanceTo(_camPos);
      this.moveStartHandCamDist = ray.origin.distanceTo(_camPos);
      this.pullSamples.push({
        t: performance.now(),
        handDist: this.moveStartHandCamDist,
      });
    } else {
      this.moveStartCamDist = 0;
      this.moveStartHandCamDist = 0;
    }

    this.setGrabBarHovered(true);
    return true;
  }

  updateWindowMoveRay(ray: THREE.Ray): void {
    if (!this.movingWindow || this.moveMode !== 'ray') return;
    if (this.quickPullTriggeredDuringMove) return;

    const cam = this.getActiveCam();
    if (cam) {
      cam.updateWorldMatrix(true, false);
      cam.getWorldPosition(_camPos);
      const now = performance.now();
      const handDist = ray.origin.distanceTo(_camPos);
      this.pullSamples.push({t: now, handDist});
      while (
        this.pullSamples.length > 2 &&
        now - this.pullSamples[0].t > 120
      ) {
        this.pullSamples.shift();
      }
      const pullDelta = this.moveStartHandCamDist - handDist;
      const pushDelta = handDist - this.moveStartHandCamDist;
      const pullSpeed = this.computeRecentPullSpeed();
      if (
        this.moveStartCamDist >= QUICK_PULL_MIN_START_DIST_M &&
        pullDelta >= QUICK_PULL_MIN_DELTA_M &&
        pullSpeed >= QUICK_PULL_SPEED_MID_DRAG_MPS
      ) {
        this.quickPullTriggeredDuringMove = true;
        this.summonToArmsReach();
        return;
      }
      if (
        this.moveStartCamDist <= QUICK_PUSH_MAX_START_DIST_M &&
        pushDelta >= QUICK_PULL_MIN_DELTA_M &&
        -pullSpeed >= QUICK_PULL_SPEED_MID_DRAG_MPS
      ) {
        this.quickPullTriggeredDuringMove = true;
        this.pushAwayToWorkspace();
        return;
      }
    }

    _handDelta.subVectors(ray.origin, this.moveStartHandPos);
    const depthPush = _handDelta.dot(this.moveStartDepthAxis);
    const desiredDist = THREE.MathUtils.clamp(
      this.moveStartRayDist + depthPush * 1.4,
      0.3,
      3.5
    );
    _rayHit.copy(ray.origin).addScaledVector(ray.direction, desiredDist);
    _spawnWorld.copy(_rayHit).add(this.moveOffsetWorld);
    if (cam) {
      cam.getWorldPosition(_camPos);
      this.placeAtWorldPosition(_spawnWorld, _camPos);
    } else if (this.parent) {
      this.parent.updateWorldMatrix(true, false);
      this.position.copy(_spawnWorld);
      this.parent.worldToLocal(this.position);
    } else {
      this.position.copy(_spawnWorld);
    }
  }

  endWindowMove(): void {
    if (!this.movingWindow) return;
    const wasRay = this.moveMode === 'ray';
    const alreadyTriggered = this.quickPullTriggeredDuringMove;
    this.movingWindow = false;
    this.quickPullTriggeredDuringMove = false;
    this.setGrabBarHovered(false);

    if (wasRay && !alreadyTriggered && this.pullSamples.length >= 2) {
      const latest = this.pullSamples[this.pullSamples.length - 1];
      const pullDelta = this.moveStartHandCamDist - latest.handDist;
      const pushDelta = latest.handDist - this.moveStartHandCamDist;
      const pullSpeed = this.computeRecentPullSpeed();
      if (
        this.moveStartCamDist >= QUICK_PULL_MIN_START_DIST_M &&
        pullDelta >= QUICK_PULL_MIN_DELTA_M &&
        pullSpeed >= QUICK_PULL_SPEED_RELEASE_MPS
      ) {
        this.summonToArmsReach();
      } else if (
        this.moveStartCamDist <= QUICK_PUSH_MAX_START_DIST_M &&
        pushDelta >= QUICK_PULL_MIN_DELTA_M &&
        -pullSpeed >= QUICK_PULL_SPEED_RELEASE_MPS
      ) {
        this.pushAwayToWorkspace();
      }
    }
    this.pullSamples.length = 0;
  }

  private computeRecentPullSpeed(): number {
    if (this.pullSamples.length < 2) return 0;
    const first = this.pullSamples[0];
    const last = this.pullSamples[this.pullSamples.length - 1];
    const dtSec = (last.t - first.t) * 0.001;
    if (dtSec < 0.015) return 0;
    return (first.handDist - last.handDist) / dtSec;
  }

  summonToArmsReach(): void {
    const cam = this.getActiveCam();
    if (!cam) return;
    cam.updateWorldMatrix(true, false);
    cam.getWorldPosition(_camPos);
    cam.getWorldDirection(_camFwd);
    _camFwd.y = 0;
    if (_camFwd.lengthSq() < 1e-4) _camFwd.set(0, 0, -1);
    else _camFwd.normalize();

    _spawnWorld.copy(_camPos).addScaledVector(_camFwd, QUICK_PULL_ARMS_REACH_M);
    _spawnWorld.y = THREE.MathUtils.clamp(_camPos.y - 0.06, 0.85, 1.85);

    this.flyStartPos.copy(this.position);
    this.flyStartQuat.copy(this.quaternion);
    this.computeLocalPoseForWorld(_spawnWorld, _camPos, this.flyTargetPos, this.flyTargetQuat);
    this.flyAnimStartMs = performance.now();
    this.flyAnimActive = true;
  }

  pushAwayToWorkspace(): void {
    const cam = this.getActiveCam();
    if (!cam) return;
    cam.updateWorldMatrix(true, false);
    cam.getWorldPosition(_camPos);
    cam.getWorldDirection(_camFwd);
    _camFwd.y = 0;
    if (_camFwd.lengthSq() < 1e-4) _camFwd.set(0, 0, -1);
    else _camFwd.normalize();

    this.updateWorldMatrix(true, false);
    this.getWorldPosition(_spawnWorld);
    _camDir.subVectors(_spawnWorld, _camPos);
    _camDir.y = 0;
    if (_camDir.lengthSq() < 0.02) {
      _camDir.copy(_camFwd);
    } else {
      _camDir.normalize();
      if (_camDir.dot(_camFwd) < 0.25) {
        _camDir.lerp(_camFwd, 0.65).normalize();
      }
    }

    _spawnWorld.copy(_camPos).addScaledVector(_camDir, QUICK_PUSH_AWAY_DIST_M);
    _spawnWorld.y = THREE.MathUtils.clamp(_camPos.y - 0.03, 0.95, 1.95);

    this.flyStartPos.copy(this.position);
    this.flyStartQuat.copy(this.quaternion);
    this.computeLocalPoseForWorld(_spawnWorld, _camPos, this.flyTargetPos, this.flyTargetQuat);
    this.flyAnimStartMs = performance.now();
    this.flyAnimActive = true;
  }

  get isActivelyInteracting(): boolean {
    return (
      this.grabbing ||
      this.movingWindow ||
      this.flyAnimActive ||
      this.activePickController !== null ||
      this.pendingRayController !== null
    );
  }

  get isGazeInteractable(): boolean {
    return this.gazeInteractable;
  }

  setGazeInteractable(enabled: boolean): void {
    if (this.gazeInteractable === enabled) return;
    this.gazeInteractable = enabled;
    const mode = enabled ? 'auto' : 'none';
    this.wheelMesh.xb = {pointerEvents: mode};
    this.grabBarMesh.xb = {pointerEvents: mode};
    this.bottomGrabBarMesh.xb = {pointerEvents: mode};
    this.footerMesh.xb = {pointerEvents: mode};
    if (!enabled) {
      if (!this.grabbing) this.setHovered(false);
      if (!this.movingWindow) this.setGrabBarHovered(false);
    }
  }

  private getActiveCam(): THREE.Camera | null {
    return xb.core.renderer?.xr?.isPresenting
      ? xb.core.renderer.xr.getCamera()
      : (xb.core.camera ?? null);
  }

  setHovered(hovered: boolean): void {
    if (this.hovered === hovered) return;
    this.hovered = hovered;
    this.haloMat.color.setHex(hovered || this.grabbing ? 0x60a5fa : 0xe1e2e8);
    const scale = hovered || this.grabbing ? 1.15 : 1.0;
    this.orbGroup.scale.setScalar(scale);
  }

  open(
    session: ColorPickerSession,
    anchorWorldPos?: THREE.Vector3,
    offsetRightM = 0.22,
    offsetForwardM = 0.28
  ): void {
    this.flyAnimActive = false;
    this.session = session;
    this.liveColor.setHex(session.initialHex);
    const hsv = threeColorToHsv(this.liveColor);
    this.hue = hsv.h;
    this.saturation = hsv.s;
    this.brightness = Math.max(0.05, hsv.v);
    this.defaultTitle = session.label;
    this.titleStr = this.defaultTitle;

    const camera = this.getActiveCam();
    if (anchorWorldPos && camera) {
      camera.updateWorldMatrix(true, false);
      camera.getWorldPosition(_camPos);
      _camRight.set(1, 0, 0).applyQuaternion(camera.quaternion);
      _camRight.y = 0;
      if (_camRight.lengthSq() > 1e-4) _camRight.normalize();
      else _camRight.set(1, 0, 0);

      _camDir.subVectors(_camPos, anchorWorldPos);
      _camDir.y = 0;
      if (_camDir.lengthSq() > 1e-4) _camDir.normalize();
      else _camDir.set(0, 0, 1);

      _spawnWorld.set(
        anchorWorldPos.x + _camDir.x * offsetForwardM + _camRight.x * offsetRightM,
        THREE.MathUtils.clamp(anchorWorldPos.y, 1.05, 1.65),
        anchorWorldPos.z + _camDir.z * offsetForwardM + _camRight.z * offsetRightM
      );
      this.placeAtWorldPosition(_spawnWorld, _camPos);
    } else if (camera) {
      camera.updateWorldMatrix(true, false);
      camera.getWorldPosition(_camPos);
      _camDir.set(0, 0, -1).applyQuaternion(camera.quaternion);
      _spawnWorld.copy(_camPos).addScaledVector(_camDir, 0.7);
      this.placeAtWorldPosition(_spawnWorld, _camPos);
    } else {
      _spawnWorld.set(-0.2, 1.38, -0.78);
      _camPos.set(0, 1.4, 0);
      this.placeAtWorldPosition(_spawnWorld, _camPos);
    }

    this.visible = true;
    this.syncVisualsFromHsv();
    this.footerDirty = true;
    this.repaintFooterNow();
  }

  private computeLocalPoseForWorld(
    worldPos: THREE.Vector3,
    lookAtWorld: THREE.Vector3,
    outPos: THREE.Vector3,
    outQuat: THREE.Quaternion
  ): void {
    _lookEye.set(lookAtWorld.x, worldPos.y, lookAtWorld.z);
    _lookMat.lookAt(_lookEye, worldPos, _upVec);
    _worldQuat.setFromRotationMatrix(_lookMat);

    if (this.parent) {
      this.parent.updateWorldMatrix(true, false);
      outPos.copy(worldPos);
      this.parent.worldToLocal(outPos);
      this.parent.getWorldQuaternion(_parentQuatInv).invert();
      outQuat.copy(_parentQuatInv).multiply(_worldQuat).normalize();
    } else {
      outPos.copy(worldPos);
      outQuat.copy(_worldQuat);
    }
  }

  private placeAtWorldPosition(
    worldPos: THREE.Vector3,
    lookAtWorld: THREE.Vector3
  ): void {
    this.computeLocalPoseForWorld(
      worldPos,
      lookAtWorld,
      this.position,
      this.quaternion
    );
  }

  close(): void {
    this.flyAnimActive = false;
    if (this.grabbing) {
      this.endGrab();
    }
    if (this.movingWindow) {
      this.endWindowMove();
    }
    this.pendingRayAction = null;
    this.pendingRayController = null;
    this.activePickController = null;
    this.fingerPressedAction.left = null;
    this.fingerPressedAction.right = null;
    this.pressedButton = null;
    this.setHovered(false);
    this.setGrabBarHovered(false);
    this.setActivePaletteEditIndex(-1);
    this.setEyedropperActive(false);
    this.session = null;
    this.visible = false;
  }

  isPickerObject(obj: THREE.Object3D | undefined): boolean {
    if (!obj) return false;
    return xb.objectIsDescendantOf(obj, this);
  }

  isPointNearPicker(worldPos: THREE.Vector3, fingerRadius = 0.016): boolean {
    if (!this.visible) return false;
    this.updateWorldMatrix(true, false);
    _localPt.copy(worldPos);
    this.worldToLocal(_localPt);
    const radial = Math.hypot(_localPt.x, _localPt.y);
    return (
      radial <= WHEEL_RADIUS + fingerRadius &&
      Math.abs(_localPt.z) <= DEPTH_HALF + fingerRadius
    );
  }

  /** O(1) analytic ray-cylinder test against the 3D color wheel & depth tunnel. */
  raycastPicker(ray: THREE.Ray): boolean {
    if (!this.visible) return false;
    this.updateWorldMatrix(true, false);
    if (Math.abs(this.matrixWorld.determinant()) < 1e-12) return false;
    _invMat.copy(this.matrixWorld).invert();
    _localRay.copy(ray).applyMatrix4(_invMat);
    if (!_localRay.intersectBox(this.wheelHitBox, _localPt)) return false;
    const sliceZ = THREE.MathUtils.lerp(-DEPTH_HALF, DEPTH_HALF, this.brightness);
    _plane.set(_unitZ, -sliceZ);
    if (_localRay.intersectPlane(_plane, _rayHit)) {
      if (Math.hypot(_rayHit.x, _rayHit.y) <= WHEEL_RADIUS + 0.016) {
        return true;
      }
    }
    return Math.hypot(_localPt.x, _localPt.y) <= WHEEL_RADIUS + 0.018;
  }

  beginPointGrab(worldPoint: THREE.Vector3): boolean {
    if (!this.visible || !this.session) return false;
    this.flyAnimActive = false;
    this.grabbing = true;
    this.grabMode = 'point';
    this.changedDuringGrab = false;
    this.setHovered(true);
    this.applyWorldPoint(worldPoint);
    return true;
  }

  updatePointGrab(worldPoint: THREE.Vector3): void {
    if (!this.grabbing || this.grabMode !== 'point') return;
    this.applyWorldPoint(worldPoint);
  }

  beginRayGrab(ray: THREE.Ray, handPos?: THREE.Vector3): boolean {
    if (!this.visible || !this.session) return false;
    this.flyAnimActive = false;
    this.grabbing = true;
    this.grabMode = 'ray';
    this.changedDuringGrab = false;
    this.setHovered(true);
    this.rayStartHandPos.copy(handPos ?? ray.origin);
    this.rayStartBrightness = this.brightness;
    this.updateRayGrab(ray, handPos);
    return true;
  }

  updateRayGrab(ray: THREE.Ray, handPos?: THREE.Vector3): void {
    if (!this.grabbing || this.grabMode !== 'ray') return;
    this.updateWorldMatrix(true, false);
    this.getWorldPosition(_planeOrigin);
    this.getWorldQuaternion(_quat);
    _planeNormal.set(0, 0, 1).applyQuaternion(_quat).normalize();

    const curHand = handPos ?? ray.origin;
    _handDelta.subVectors(curHand, this.rayStartHandPos);
    const depthPush = _handDelta.dot(_planeNormal);
    if (Math.abs(depthPush) > 0.0015) {
      this.brightness = THREE.MathUtils.clamp(
        this.rayStartBrightness + depthPush * 4.5,
        0.04,
        1.0
      );
    }

    const sliceZ = THREE.MathUtils.lerp(-DEPTH_HALF, DEPTH_HALF, this.brightness);
    _planeOrigin.addScaledVector(_planeNormal, sliceZ);
    _plane.setFromNormalAndCoplanarPoint(_planeNormal, _planeOrigin);
    if (ray.intersectPlane(_plane, _rayHit)) {
      _localPt.copy(_rayHit);
      this.worldToLocal(_localPt);
      this.applyLocalXY(_localPt.x, _localPt.y);
    }

    this.syncVisualsFromHsv();
    this.emitLiveColor();
  }

  endGrab(): void {
    if (!this.grabbing) return;
    this.grabbing = false;
    this.setHovered(false);
    this.repaintFooterNow();
    if (this.changedDuringGrab && this.session) {
      this.session.onCommit(this.liveColor.getHex());
    }
    this.changedDuringGrab = false;
  }

  private applyWorldPoint(worldPoint: THREE.Vector3): void {
    this.updateWorldMatrix(true, false);
    _localPt.copy(worldPoint);
    this.worldToLocal(_localPt);
    this.applyLocalXY(_localPt.x, _localPt.y);
    const normZ = THREE.MathUtils.clamp(
      (_localPt.z + DEPTH_HALF) / (DEPTH_HALF * 2),
      0.04,
      1.0
    );
    this.brightness = normZ;
    this.syncVisualsFromHsv();
    this.emitLiveColor();
  }

  private applyLocalXY(lx: number, ly: number): void {
    const radial = Math.hypot(lx, ly);
    const sat = THREE.MathUtils.clamp(radial / WHEEL_RADIUS, 0, 1);
    let hue = Math.atan2(ly, lx) / (Math.PI * 2);
    if (hue < 0) hue += 1;
    this.hue = hue;
    this.saturation = sat;
  }

  private syncVisualsFromHsv(): void {
    hsvToThreeColor(this.hue, this.saturation, this.brightness, this.liveColor);
    const zSlice = THREE.MathUtils.lerp(-DEPTH_HALF, DEPTH_HALF, this.brightness);
    const r = this.saturation * WHEEL_RADIUS;
    const angle = this.hue * Math.PI * 2;

    this.wheelMesh.position.z = zSlice;
    const b = THREE.MathUtils.clamp(this.brightness, 0.04, 1.0);
    this.wheelMat.color.setRGB(b, b, b);
    this.orbGroup.position.set(Math.cos(angle) * r, Math.sin(angle) * r, zSlice);
    this.orbMat.color.copy(this.liveColor);

    const hexStr = `#${this.liveColor.getHexString()}`;
    const pct = Math.round(this.brightness * 100);
    const nextReadout = `${hexStr}  ${pct}%`;
    if (nextReadout !== this.hexStr) {
      this.hexStr = nextReadout;
      this.footerDirty = true;
    }
  }

  private emitLiveColor(): void {
    this.changedDuringGrab = true;
    this.session?.onLiveChange(this.liveColor.getHex());
  }

  update(): void {
    super.update();
    if (!this.visible) return;

    // Smooth quick-pull fly-to-arm's-reach animation
    if (this.flyAnimActive) {
      const elapsed = performance.now() - this.flyAnimStartMs;
      const rawT = THREE.MathUtils.clamp(elapsed / QUICK_PULL_ANIM_MS, 0, 1);
      const ease = 1 - Math.pow(1 - rawT, 3);
      this.position.lerpVectors(this.flyStartPos, this.flyTargetPos, ease);
      this.quaternion.slerpQuaternions(this.flyStartQuat, this.flyTargetQuat, ease);
      if (rawT >= 1) {
        this.flyAnimActive = false;
      }
    }

    if (this.footerDirty) {
      const now = performance.now();
      // Throttle live hex text uploads while dragging the 3D orb to ~15Hz
      if (now - this.lastFooterRepaintMs < 65 && this.pressedButton === null) {
        return;
      }
      this.repaintFooterNow();
    }
  }

  setTextScale(scale: number): void {
    const next = THREE.MathUtils.clamp(
      Number.isFinite(scale) ? scale : 1.0,
      0.75,
      1.35
    );
    if (Math.abs(next - this.textScale) < 1e-3) return;
    this.textScale = next;
    this.footerDirty = true;
    if (this.visible) {
      this.repaintFooterNow();
    }
  }

  private repaintFooterNow(): void {
    this.footerDirty = false;
    this.lastFooterRepaintMs = performance.now();

    const ctx = this.footerCtx;
    const W = this.footerLogicalW;
    const H = this.footerLogicalH;
    const fs = (base: number) => Math.round(base * this.textScale * 10) / 10;

    ctx.save();
    ctx.setTransform(FOOTER_DPI, 0, 0, FOOTER_DPI, 0, 0);
    ctx.clearRect(0, 0, W, H);

    // Crisp rounded dark card with subtle border (alphaTest clips outside cleanly)
    tracePill(ctx, 1, 1, W - 2, H - 2, 18);
    ctx.fillStyle = '#181a21';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#333746';
    ctx.stroke();

    // Title
    ctx.font = `600 ${fs(13.5)}px ${UI_FONT}`;
    ctx.fillStyle = STUDIO_COLORS.secondaryText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(this.titleStr, W * 0.5, 19);

    // Palette swatches
    if (this.showPaletteAndPick) {
      for (let i = 0; i < this.swatchRects.length; i++) {
        const sr = this.swatchRects[i];
        const cx = sr.x + sr.w * 0.5;
        const cy = sr.y + sr.h * 0.5;
        const isActive = i === this.activePaletteIdx;
        const isPressed = this.pressedButton === i;

        ctx.beginPath();
        ctx.arc(cx, cy, 15, 0, Math.PI * 2);
        ctx.fillStyle = isActive
          ? '#60a5fa'
          : isPressed
            ? 'rgba(255, 255, 255, 0.34)'
            : 'rgba(255, 255, 255, 0.14)';
        ctx.fill();

        ctx.beginPath();
        ctx.arc(cx, cy, 11.5, 0, Math.PI * 2);
        ctx.fillStyle = hexIntToCss(this.paletteHex[i]);
        ctx.fill();
      }
    }

    // Hex readout on left of action row
    const actionMidY = this.doneRect.y + this.doneRect.h * 0.5;
    ctx.font = `600 ${fs(13)}px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace`;
    ctx.fillStyle = STUDIO_COLORS.text;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(this.hexStr, 14, actionMidY);

    // Pick button (drag-and-release eyedropper)
    if (this.showPaletteAndPick && this.pickRect.w > 0) {
      const pr = this.pickRect;
      const active = this.eyedropperActive || this.pressedButton === 'pick';
      tracePill(ctx, pr.x, pr.y, pr.w, pr.h, pr.h * 0.5);
      ctx.fillStyle = active
        ? 'rgba(56, 189, 248, 0.45)'
        : STUDIO_COLORS.secondary;
      ctx.fill();
      ctx.font = `600 ${fs(12.5)}px ${UI_FONT}`;
      ctx.fillStyle = active ? '#ffffff' : STUDIO_COLORS.text;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(active ? 'Drag...' : 'Pick', pr.x + pr.w * 0.5, actionMidY);
    }

    // Done primary button
    const dr = this.doneRect;
    tracePill(ctx, dr.x, dr.y, dr.w, dr.h, dr.h * 0.5);
    ctx.fillStyle =
      this.pressedButton === 'done' ? '#ffffff' : STUDIO_COLORS.primary;
    ctx.fill();
    ctx.font = `600 ${fs(13)}px ${UI_FONT}`;
    ctx.fillStyle = STUDIO_COLORS.primaryText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Done', dr.x + dr.w * 0.5, actionMidY);

    ctx.restore();
    this.footerTexture.needsUpdate = true;
  }

  dispose(): void {
    this.footerTexture.dispose();
    for (const g of this.disposableGeos) g.dispose();
    for (const m of this.disposableMats) m.dispose();
  }
}
