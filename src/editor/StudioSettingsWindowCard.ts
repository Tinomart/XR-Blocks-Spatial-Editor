import * as THREE from 'three';
import * as xb from 'xrblocks';

import {STUDIO_COLORS} from './StudioTheme';
import {StudioWindowCard} from './StudioWindow';
import {textInputBridge, type TextInputTarget} from './TextInputBridge';

const SETTINGS_STORAGE_KEY = 'xb_spatial_studio_settings_v1';

export interface StudioEditorSettings {
  showGrid: boolean;
  snapEnabled: boolean;
  gridSize: number; // Grid step size in meters
  gridExtent: number; // Overall physical grid size (width/depth) in meters
  angleSnapDeg: number;
  uiTextScale: number; // Global UI text scale multiplier (0.75 - 1.4)
  codeFontSize: number; // Code editor font size in px (11 - 30)
  showProfilingHud: boolean;
}

export const DEFAULT_STUDIO_SETTINGS: StudioEditorSettings = {
  showGrid: true,
  snapEnabled: false,
  gridSize: 0.25,
  gridExtent: 16,
  angleSnapDeg: 15,
  uiTextScale: 1.0,
  codeFontSize: 18,
  showProfilingHud: true,
};

const GRID_STEP_PRESETS = [0.05, 0.1, 0.25, 0.5, 1.0] as const;
const GRID_EXTENT_PRESETS = [4, 8, 16, 32, 64] as const;
const ANGLE_SNAP_PRESETS = [5, 15, 30, 45, 90] as const;
const UI_TEXT_SCALE_PRESETS = [0.8, 0.9, 1.0, 1.15, 1.3] as const;

const MIN_GRID_STEP = 0.01;
const MAX_GRID_STEP = 50;
const MIN_GRID_EXTENT = 1;
const MAX_GRID_EXTENT = 200;
const MIN_ANGLE_SNAP_DEG = 0.1;
const MAX_ANGLE_SNAP_DEG = 360;
const MIN_UI_TEXT_SCALE = 0.75;
const MAX_UI_TEXT_SCALE = 1.4;
const MIN_CODE_FONT_SIZE = 11;
const MAX_CODE_FONT_SIZE = 30;

const SURFACE_W = 424;
const SURFACE_H = 562;
const SURFACE_DPI = 2.25;
const UI_FONT =
  'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

type FocusedSettingsField =
  | 'gridStep'
  | 'gridExtent'
  | 'angle'
  | 'uiTextScale';

type PresetActionKind =
  | 'gridStepPreset'
  | 'gridExtentPreset'
  | 'anglePreset'
  | 'uiTextScalePreset';

type SettingsHitAction =
  | {kind: 'toggleGrid'}
  | {kind: 'toggleSnap'}
  | {kind: 'toggleHud'}
  | {kind: 'gridStepField'}
  | {kind: 'gridExtentField'}
  | {kind: 'angleField'}
  | {kind: 'uiTextScaleField'}
  | {kind: PresetActionKind; value: number}
  | {kind: 'resetSpawn'}
  | null;

interface HitRegion {
  rect: Rect;
  action: Exclude<SettingsHitAction, null>;
}

function pointInRect(px: number, py: number, r: Rect, pad = 2): boolean {
  return (
    px >= r.x - pad &&
    px <= r.x + r.w + pad &&
    py >= r.y - pad &&
    py <= r.y + r.h + pad
  );
}

function traceRounded(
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

function formatNumberCompact(v: number): string {
  return Number(v.toFixed(4)).toString();
}

export function loadStudioSettings(): StudioEditorSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return {...DEFAULT_STUDIO_SETTINGS};
    const parsed = JSON.parse(raw) as Partial<StudioEditorSettings>;
    return {
      showGrid:
        typeof parsed.showGrid === 'boolean'
          ? parsed.showGrid
          : DEFAULT_STUDIO_SETTINGS.showGrid,
      snapEnabled:
        typeof parsed.snapEnabled === 'boolean'
          ? parsed.snapEnabled
          : DEFAULT_STUDIO_SETTINGS.snapEnabled,
      gridSize:
        typeof parsed.gridSize === 'number' &&
        Number.isFinite(parsed.gridSize) &&
        parsed.gridSize >= MIN_GRID_STEP &&
        parsed.gridSize <= MAX_GRID_STEP
          ? parsed.gridSize
          : DEFAULT_STUDIO_SETTINGS.gridSize,
      gridExtent:
        typeof parsed.gridExtent === 'number' &&
        Number.isFinite(parsed.gridExtent) &&
        parsed.gridExtent >= MIN_GRID_EXTENT &&
        parsed.gridExtent <= MAX_GRID_EXTENT
          ? parsed.gridExtent
          : DEFAULT_STUDIO_SETTINGS.gridExtent,
      angleSnapDeg:
        typeof parsed.angleSnapDeg === 'number' &&
        Number.isFinite(parsed.angleSnapDeg) &&
        parsed.angleSnapDeg >= MIN_ANGLE_SNAP_DEG &&
        parsed.angleSnapDeg <= MAX_ANGLE_SNAP_DEG
          ? parsed.angleSnapDeg
          : DEFAULT_STUDIO_SETTINGS.angleSnapDeg,
      uiTextScale:
        typeof parsed.uiTextScale === 'number' &&
        Number.isFinite(parsed.uiTextScale) &&
        parsed.uiTextScale >= MIN_UI_TEXT_SCALE &&
        parsed.uiTextScale <= MAX_UI_TEXT_SCALE
          ? parsed.uiTextScale
          : DEFAULT_STUDIO_SETTINGS.uiTextScale,
      codeFontSize:
        typeof parsed.codeFontSize === 'number' &&
        Number.isFinite(parsed.codeFontSize) &&
        parsed.codeFontSize >= MIN_CODE_FONT_SIZE &&
        parsed.codeFontSize <= MAX_CODE_FONT_SIZE
          ? Math.round(parsed.codeFontSize)
          : DEFAULT_STUDIO_SETTINGS.codeFontSize,
      showProfilingHud:
        typeof parsed.showProfilingHud === 'boolean'
          ? parsed.showProfilingHud
          : DEFAULT_STUDIO_SETTINGS.showProfilingHud,
    };
  } catch {
    return {...DEFAULT_STUDIO_SETTINGS};
  }
}

export function saveStudioSettings(settings: StudioEditorSettings): void {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors.
  }
}

export interface StudioSettingsCallbacks {
  onSettingsChanged: (settings: StudioEditorSettings) => void;
  onResetPlayerSpawn: () => void;
  onClose: () => void;
}

const _anchorPos = new THREE.Vector3();
const _anchorQuat = new THREE.Quaternion();
const _anchorRight = new THREE.Vector3();
const _anchorUp = new THREE.Vector3();
const _anchorNormal = new THREE.Vector3();
const _invMat = new THREE.Matrix4();
const _localPt = new THREE.Vector3();

/**
 * Single-draw-call, single-hit-surface high-DPI canvas surface for Settings.
 *
 * Renders all settings controls onto ONE crisp 2.25x DPI CanvasTexture that
 * ONLY repaints on click or keypress (0.00ms/frame idle, locked 72 FPS).
 * Supports custom numeric entry + presets for Grid Step Size, Grid Size
 * (overall grid dimensions), Angular Snapping, and Global UI Text Size.
 */
export class SettingsCanvasSurface extends xb.UIPanel {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly texture: THREE.CanvasTexture;
  private readonly imageEl: xb.UIImage;

  private settings: StudioEditorSettings;
  private readonly onPatch: (patch: Partial<StudioEditorSettings>) => void;
  private readonly onResetSpawn: () => void;

  private readonly regions: HitRegion[] = [];
  private gridStepFieldRect: Rect = {x: 0, y: 0, w: 0, h: 0};
  private gridExtentFieldRect: Rect = {x: 0, y: 0, w: 0, h: 0};
  private angleFieldRect: Rect = {x: 0, y: 0, w: 0, h: 0};
  private uiTextScaleFieldRect: Rect = {x: 0, y: 0, w: 0, h: 0};

  private focusedField: FocusedSettingsField | null = null;
  private editBuffer = '';
  private selStart = 0;
  private selEnd = 0;
  private pressedAction: SettingsHitAction = null;
  private pendingRayController: xb.Controller | null = null;
  private readonly targetImpl: TextInputTarget;
  private surfaceDirty = false;
  private lastRepaintMs = 0;

  constructor(
    initialSettings: StudioEditorSettings,
    onPatch: (patch: Partial<StudioEditorSettings>) => void,
    onResetSpawn: () => void
  ) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(SURFACE_W * SURFACE_DPI);
    canvas.height = Math.round(SURFACE_H * SURFACE_DPI);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not create 2D context for SettingsCanvasSurface.');
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = true;
    const renderer = xb.core.renderer as THREE.WebGLRenderer | undefined;
    const maxAniso = renderer?.capabilities?.getMaxAnisotropy?.() ?? 4;
    texture.anisotropy = Math.min(4, maxAniso);

    const imageEl = new xb.UIImage({
      src: texture,
      ariaLabel: 'Studio settings controls',
      pointerEvents: 'none',
      style: {
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        width: '100%',
        height: '100%',
        objectFit: 'fill',
      },
    });
    imageEl.xb = {pointerEvents: 'none'};

    super({
      style: {
        width: '100%',
        height: SURFACE_H,
        minHeight: SURFACE_H,
        borderRadius: 12,
        overflow: 'hidden',
        backgroundColor: '#15161b',
        flexShrink: 0,
      },
      children: [imageEl],
    });

    this.name = 'SettingsCanvasSurface';
    this.xb = {manipulation: false};
    this.canvas = canvas;
    this.ctx = ctx;
    this.texture = texture;
    this.imageEl = imageEl;
    this.settings = {...initialSettings};
    this.onPatch = onPatch;
    this.onResetSpawn = onResetSpawn;

    const selfRef = this;
    this.targetImpl = {
      multiline: false,
      get label() {
        if (selfRef.focusedField === 'angle') return 'Angular Snap (deg)';
        if (selfRef.focusedField === 'gridExtent') return 'Grid Size (m)';
        if (selfRef.focusedField === 'uiTextScale') return 'UI Text Size (%)';
        return 'Grid Step (m)';
      },
      get ownerCard() {
        let cur: THREE.Object3D | null = selfRef;
        while (cur) {
          if (cur instanceof xb.UICard) return cur;
          cur = cur.parent;
        }
        return null;
      },
      getText: () => this.editBuffer,
      getSelection: () => ({start: this.selStart, end: this.selEnd}),
      applyExternalText: (nextText, s, e) => {
        if (!this.focusedField) return;
        const clean = nextText.replace(/[^0-9.\-]/g, '');
        this.editBuffer = clean;
        this.selStart = THREE.MathUtils.clamp(s, 0, clean.length);
        this.selEnd = THREE.MathUtils.clamp(e, 0, clean.length);
        this.markDirty();
      },
      insertText: (text) => {
        if (!this.focusedField) return;
        const clean = text.replace(/[^0-9.\-]/g, '');
        if (!clean) return;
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
      onBridgeBlur: () => this.commitFocusedField(false),
    };

    this.buildRegions();
    this.repaint();
  }

  private markDirty(): void {
    this.surfaceDirty = true;
  }

  override update(): void {
    super.update();
    if (!this.surfaceDirty) return;
    const now = performance.now();
    if (
      this.focusedField &&
      textInputBridge.isHardwareTypingRecently(150) &&
      now - this.lastRepaintMs < 33
    ) {
      return;
    }
    this.surfaceDirty = false;
    this.lastRepaintMs = now;
    this.repaint();
  }

  private fontPx(base: number): number {
    return Math.max(8, Math.round(base * this.settings.uiTextScale));
  }

  private buildRegions(): void {
    this.regions.length = 0;
    const W = SURFACE_W;
    const pad = 6;
    const rowW = W - pad * 2;
    const halfW = (rowW - 6) * 0.5;
    let y = 6;

    // 1. Top compact side-by-side toggles: Edit Grid + Grid Snap (h=40)
    this.regions.push({
      rect: {x: pad, y, w: halfW, h: 40},
      action: {kind: 'toggleGrid'},
    });
    this.regions.push({
      rect: {x: pad + halfW + 6, y, w: halfW, h: 40},
      action: {kind: 'toggleSnap'},
    });
    y += 46;

    const addNumericBlock = (
      fieldAction:
        | 'gridStepField'
        | 'gridExtentField'
        | 'angleField'
        | 'uiTextScaleField',
      presets: readonly number[],
      presetKind: PresetActionKind
    ): Rect => {
      const secY = y;
      const fieldRect: Rect = {
        x: pad + rowW - 114,
        y: secY + 8,
        w: 104,
        h: 30,
      };
      this.regions.push({rect: fieldRect, action: {kind: fieldAction}});
      const chipGap = 6;
      const chipW =
        (rowW - 20 - chipGap * (presets.length - 1)) / presets.length;
      for (let i = 0; i < presets.length; i++) {
        this.regions.push({
          rect: {
            x: pad + 10 + i * (chipW + chipGap),
            y: secY + 46,
            w: chipW,
            h: 28,
          },
          action: {kind: presetKind, value: presets[i]},
        });
      }
      y += 88;
      return fieldRect;
    };

    // 2. Grid Step Size (m)
    this.gridStepFieldRect = addNumericBlock(
      'gridStepField',
      GRID_STEP_PRESETS,
      'gridStepPreset'
    );

    // 3. Grid Size (overall physical extent in meters)
    this.gridExtentFieldRect = addNumericBlock(
      'gridExtentField',
      GRID_EXTENT_PRESETS,
      'gridExtentPreset'
    );

    // 4. Angular Snapping (deg)
    this.angleFieldRect = addNumericBlock(
      'angleField',
      ANGLE_SNAP_PRESETS,
      'anglePreset'
    );

    // 5. Global UI Text Size (%)
    this.uiTextScaleFieldRect = addNumericBlock(
      'uiTextScaleField',
      UI_TEXT_SCALE_PRESETS,
      'uiTextScalePreset'
    );

    // 6. Profiling HUD toggle row (h=40)
    this.regions.push({
      rect: {x: pad, y, w: rowW, h: 40},
      action: {kind: 'toggleHud'},
    });
    y += 46;

    // 7. Reset Player Spawn button (h=40)
    this.regions.push({
      rect: {x: pad, y, w: rowW, h: 40},
      action: {kind: 'resetSpawn'},
    });
  }

  setSettings(next: StudioEditorSettings): void {
    this.settings = {...next};
    this.repaint();
  }

  blurIfFocused(): void {
    if (this.focusedField) {
      textInputBridge.blur(this.targetImpl);
    }
  }

  private focusNumericField(which: FocusedSettingsField): void {
    if (this.focusedField && this.focusedField !== which) {
      this.commitFocusedField(false);
    }
    this.focusedField = which;
    if (which === 'gridStep') {
      this.editBuffer = formatNumberCompact(this.settings.gridSize);
    } else if (which === 'gridExtent') {
      this.editBuffer = formatNumberCompact(this.settings.gridExtent);
    } else if (which === 'angle') {
      this.editBuffer = formatNumberCompact(this.settings.angleSnapDeg);
    } else {
      this.editBuffer = String(Math.round(this.settings.uiTextScale * 100));
    }
    this.selStart = 0;
    this.selEnd = this.editBuffer.length;
    textInputBridge.focus(this.targetImpl);
    this.repaint();
  }

  private commitFocusedField(blurBridge: boolean): void {
    const field = this.focusedField;
    if (!field) return;
    const raw = parseFloat(this.editBuffer.trim());
    this.focusedField = null;
    this.editBuffer = '';
    if (Number.isFinite(raw) && raw > 0) {
      if (field === 'gridStep') {
        const clamped = THREE.MathUtils.clamp(raw, MIN_GRID_STEP, MAX_GRID_STEP);
        this.onPatch({gridSize: clamped});
      } else if (field === 'gridExtent') {
        const clamped = THREE.MathUtils.clamp(
          raw,
          MIN_GRID_EXTENT,
          MAX_GRID_EXTENT
        );
        this.onPatch({gridExtent: clamped});
      } else if (field === 'angle') {
        const clamped = THREE.MathUtils.clamp(
          raw,
          MIN_ANGLE_SNAP_DEG,
          MAX_ANGLE_SNAP_DEG
        );
        this.onPatch({angleSnapDeg: clamped});
      } else {
        const scale = raw > 4 ? raw / 100 : raw;
        const clamped = THREE.MathUtils.clamp(
          scale,
          MIN_UI_TEXT_SCALE,
          MAX_UI_TEXT_SCALE
        );
        this.onPatch({uiTextScale: Number(clamped.toFixed(2))});
      }
    }
    if (blurBridge) {
      textInputBridge.blur(this.targetImpl);
    }
    this.repaint();
  }

  private handleFieldSpecialKey(key: string): boolean {
    if (!this.focusedField) return false;
    if (key === 'Enter' || key === 'Tab') {
      this.commitFocusedField(true);
      return true;
    }
    if (key === 'Escape') {
      this.focusedField = null;
      this.editBuffer = '';
      textInputBridge.blur(this.targetImpl);
      this.repaint();
      return true;
    }
    if (key === 'Backspace') {
      const a = Math.min(this.selStart, this.selEnd);
      const b = Math.max(this.selStart, this.selEnd);
      if (a !== b) {
        this.editBuffer =
          this.editBuffer.slice(0, a) + this.editBuffer.slice(b);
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
      const a = Math.min(this.selStart, this.selEnd);
      const b = Math.max(this.selStart, this.selEnd);
      if (a !== b) {
        this.editBuffer =
          this.editBuffer.slice(0, a) + this.editBuffer.slice(b);
        this.selStart = a;
        this.selEnd = a;
      } else if (a < this.editBuffer.length) {
        this.editBuffer =
          this.editBuffer.slice(0, a) + this.editBuffer.slice(a + 1);
      }
      this.markDirty();
      return true;
    }
    if (key === 'ArrowLeft') {
      const pos = Math.max(0, Math.min(this.selStart, this.selEnd) - 1);
      this.selStart = pos;
      this.selEnd = pos;
      this.markDirty();
      return true;
    }
    if (key === 'ArrowRight') {
      const pos = Math.min(
        this.editBuffer.length,
        Math.max(this.selStart, this.selEnd) + 1
      );
      this.selStart = pos;
      this.selEnd = pos;
      this.markDirty();
      return true;
    }
    return false;
  }

  private hitTest(px: number, py: number): SettingsHitAction {
    for (let i = 0; i < this.regions.length; i++) {
      if (pointInRect(px, py, this.regions[i].rect)) {
        return this.regions[i].action;
      }
    }
    return null;
  }

  private executeAction(action: SettingsHitAction): void {
    if (!action) return;
    const isField =
      action.kind === 'gridStepField' ||
      action.kind === 'gridExtentField' ||
      action.kind === 'angleField' ||
      action.kind === 'uiTextScaleField';
    if (!isField) {
      this.blurIfFocused();
    }
    switch (action.kind) {
      case 'toggleGrid':
        this.onPatch({showGrid: !this.settings.showGrid});
        break;
      case 'toggleSnap':
        this.onPatch({snapEnabled: !this.settings.snapEnabled});
        break;
      case 'toggleHud':
        this.onPatch({showProfilingHud: !this.settings.showProfilingHud});
        break;
      case 'gridStepField':
        this.focusNumericField('gridStep');
        break;
      case 'gridExtentField':
        this.focusNumericField('gridExtent');
        break;
      case 'angleField':
        this.focusNumericField('angle');
        break;
      case 'uiTextScaleField':
        this.focusNumericField('uiTextScale');
        break;
      case 'gridStepPreset':
        this.onPatch({gridSize: action.value});
        break;
      case 'gridExtentPreset':
        this.onPatch({gridExtent: action.value});
        break;
      case 'anglePreset':
        this.onPatch({angleSnapDeg: action.value});
        break;
      case 'uiTextScalePreset':
        this.onPatch({uiTextScale: action.value});
        break;
      case 'resetSpawn':
        this.onResetSpawn();
        break;
    }
  }

  private worldPointToSurfacePx(
    worldPt: THREE.Vector3
  ): {x: number; y: number} | null {
    const node = xb.getUIPresentationObject(this);
    if (!node) return null;
    node.updateWorldMatrix(true, false);
    if (Math.abs(node.matrixWorld.determinant()) < 1e-12) return null;
    _invMat.copy(node.matrixWorld).invert();
    _localPt.copy(worldPt).applyMatrix4(_invMat);
    const u = THREE.MathUtils.clamp(_localPt.x + 0.5, 0, 1);
    const v = THREE.MathUtils.clamp(0.5 - _localPt.y, 0, 1);
    return {x: u * SURFACE_W, y: v * SURFACE_H};
  }

  // --- XR Blocks Ray Interaction ---

  onObjectSelectStart(event: xb.SelectEvent): void {
    event.stopPropagation();
    event.stopGlobalPropagation();
    const pt = event.intersection?.point;
    const px = pt ? this.worldPointToSurfacePx(pt) : null;
    if (!px) return;
    this.pressedAction = this.hitTest(px.x, px.y);
    this.pendingRayController = event.source.controller ?? null;
    if (this.pressedAction) this.repaint();
  }

  onObjectSelectEnd(event: xb.SelectEvent): void {
    event.stopPropagation();
    event.stopGlobalPropagation();
    const action = this.pressedAction;
    this.pressedAction = null;
    this.pendingRayController = null;
    if (!action) return;
    const pt = event.intersection?.point;
    const px = pt ? this.worldPointToSurfacePx(pt) : null;
    const endAction = px ? this.hitTest(px.x, px.y) : action;
    if (
      endAction &&
      endAction.kind === action.kind &&
      ('value' in action
        ? 'value' in endAction && endAction.value === action.value
        : true)
    ) {
      this.executeAction(action);
    } else {
      this.repaint();
    }
  }

  onSelectEnd(event: xb.SelectEvent): void {
    if (
      this.pendingRayController &&
      event.source.controller === this.pendingRayController
    ) {
      this.pendingRayController = null;
      if (this.pressedAction) {
        this.pressedAction = null;
        this.repaint();
      }
    }
  }

  // --- Direct Index-Finger Touch ---

  handleDirectFingerDown(worldTip: THREE.Vector3): boolean {
    const px = this.worldPointToSurfacePx(worldTip);
    if (!px) return false;
    const hit = this.hitTest(px.x, px.y);
    if (!hit) return false;
    this.pressedAction = hit;
    this.repaint();
    return true;
  }

  handleDirectFingerUp(allowClick: boolean): void {
    const action = this.pressedAction;
    this.pressedAction = null;
    if (allowClick && action) {
      this.executeAction(action);
    } else {
      this.repaint();
    }
  }

  // --- High-DPI Canvas Renderer (ONLY called on state/input change!) ---

  private repaint(): void {
    const ctx = this.ctx;
    const W = SURFACE_W;
    const H = SURFACE_H;
    const pad = 6;
    const rowW = W - pad * 2;
    const halfW = (rowW - 6) * 0.5;

    ctx.save();
    ctx.setTransform(SURFACE_DPI, 0, 0, SURFACE_DPI, 0, 0);
    ctx.fillStyle = '#15161b';
    ctx.fillRect(0, 0, W, H);

    let y = 6;

    // 1. Edit Grid + Grid Snap compact side-by-side toggles
    this.drawToggleRow(
      ctx,
      pad,
      y,
      halfW,
      40,
      'Edit Grid',
      this.settings.showGrid,
      this.pressedAction?.kind === 'toggleGrid'
    );
    this.drawToggleRow(
      ctx,
      pad + halfW + 6,
      y,
      halfW,
      40,
      'Grid Snap',
      this.settings.snapEnabled,
      this.pressedAction?.kind === 'toggleSnap'
    );
    y += 46;

    // 2. Grid Step Size (m)
    this.drawNumericSection(
      ctx,
      pad,
      y,
      rowW,
      82,
      'Grid Step (m)',
      'Spacing between grid lines & snap step',
      this.gridStepFieldRect,
      this.focusedField === 'gridStep',
      this.focusedField === 'gridStep'
        ? this.editBuffer
        : formatNumberCompact(this.settings.gridSize),
      'm',
      GRID_STEP_PRESETS,
      this.settings.gridSize,
      'gridStepPreset',
      (v) => `${v}m`
    );
    y += 88;

    // 3. Grid Size (overall physical dimensions in m)
    this.drawNumericSection(
      ctx,
      pad,
      y,
      rowW,
      82,
      'Grid Size (m)',
      'Total width & depth of the edit grid',
      this.gridExtentFieldRect,
      this.focusedField === 'gridExtent',
      this.focusedField === 'gridExtent'
        ? this.editBuffer
        : formatNumberCompact(this.settings.gridExtent),
      'm',
      GRID_EXTENT_PRESETS,
      this.settings.gridExtent,
      'gridExtentPreset',
      (v) => `${v}m`
    );
    y += 88;

    // 4. Angular Snapping (deg)
    this.drawNumericSection(
      ctx,
      pad,
      y,
      rowW,
      82,
      'Angular Snap (deg)',
      'Rotation snap step in degrees',
      this.angleFieldRect,
      this.focusedField === 'angle',
      this.focusedField === 'angle'
        ? this.editBuffer
        : formatNumberCompact(this.settings.angleSnapDeg),
      'deg',
      ANGLE_SNAP_PRESETS,
      this.settings.angleSnapDeg,
      'anglePreset',
      (v) => `${v}d`
    );
    y += 88;

    // 5. Global UI Text Size (%)
    this.drawNumericSection(
      ctx,
      pad,
      y,
      rowW,
      82,
      'UI Text Size',
      'Global text size across studio panels',
      this.uiTextScaleFieldRect,
      this.focusedField === 'uiTextScale',
      this.focusedField === 'uiTextScale'
        ? this.editBuffer
        : `${Math.round(this.settings.uiTextScale * 100)}`,
      '%',
      UI_TEXT_SCALE_PRESETS,
      this.settings.uiTextScale,
      'uiTextScalePreset',
      (v) => `${Math.round(v * 100)}%`
    );
    y += 88;

    // 6. Profiling HUD toggle
    this.drawToggleRow(
      ctx,
      pad,
      y,
      rowW,
      40,
      'Profiling HUD (FPS / MS)',
      this.settings.showProfilingHud,
      this.pressedAction?.kind === 'toggleHud'
    );
    y += 46;

    // 7. Reset Player Spawn button
    const resetPressed = this.pressedAction?.kind === 'resetSpawn';
    traceRounded(ctx, pad, y, rowW, 40, 14);
    ctx.fillStyle = resetPressed
      ? 'rgba(225, 226, 232, 0.22)'
      : 'rgba(225, 226, 232, 0.10)';
    ctx.fill();
    ctx.font = `500 ${this.fontPx(13)}px ${UI_FONT}`;
    ctx.fillStyle = STUDIO_COLORS.text;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Reset Player Spawn to Origin', pad + rowW * 0.5, y + 20);

    ctx.restore();
    this.texture.needsUpdate = true;
  }

  private drawToggleRow(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    label: string,
    enabled: boolean,
    pressed: boolean
  ): void {
    traceRounded(ctx, x, y, w, h, 14);
    ctx.fillStyle = pressed
      ? 'rgba(225, 226, 232, 0.11)'
      : STUDIO_COLORS.subSurface;
    ctx.fill();

    ctx.font = `500 ${this.fontPx(13)}px ${UI_FONT}`;
    ctx.fillStyle = STUDIO_COLORS.text;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + 12, y + h * 0.5);

    const pillW = 54;
    const pillH = 26;
    const pillX = x + w - pillW - 9;
    const pillY = y + (h - pillH) * 0.5;
    traceRounded(ctx, pillX, pillY, pillW, pillH, 13);
    ctx.fillStyle = enabled
      ? 'rgba(96, 165, 250, 0.30)'
      : 'rgba(225, 226, 232, 0.10)';
    ctx.fill();
    if (enabled) {
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = 'rgba(147, 197, 253, 0.65)';
      ctx.stroke();
    }

    ctx.font = `600 ${this.fontPx(11)}px ${UI_FONT}`;
    ctx.fillStyle = enabled ? '#ffffff' : STUDIO_COLORS.mutedText;
    ctx.textAlign = 'center';
    ctx.fillText(
      enabled ? 'ON' : 'OFF',
      pillX + pillW * 0.5,
      pillY + pillH * 0.5
    );
  }

  private drawNumericSection(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    title: string,
    subtitle: string,
    fieldRect: Rect,
    focused: boolean,
    textValue: string,
    unit: string,
    presets: readonly number[],
    activeValue: number,
    presetKind: PresetActionKind,
    formatPreset: (val: number) => string
  ): void {
    traceRounded(ctx, x, y, w, h, 14);
    ctx.fillStyle = STUDIO_COLORS.subSurface;
    ctx.fill();

    ctx.font = `500 ${this.fontPx(13)}px ${UI_FONT}`;
    ctx.fillStyle = STUDIO_COLORS.text;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(title, x + 12, y + 8);

    ctx.font = `400 ${this.fontPx(10)}px ${UI_FONT}`;
    ctx.fillStyle = STUDIO_COLORS.mutedText;
    ctx.fillText(subtitle, x + 12, y + 26);

    // Custom editable numeric input box
    traceRounded(
      ctx,
      fieldRect.x,
      fieldRect.y,
      fieldRect.w,
      fieldRect.h,
      9
    );
    ctx.fillStyle = focused ? STUDIO_COLORS.inputFocusBg : STUDIO_COLORS.inputBg;
    ctx.fill();
    ctx.lineWidth = focused ? 1.75 : 1;
    ctx.strokeStyle = focused ? '#60a5fa' : STUDIO_COLORS.border;
    ctx.stroke();

    ctx.save();
    ctx.beginPath();
    ctx.rect(fieldRect.x + 6, fieldRect.y + 2, fieldRect.w - 12, fieldRect.h - 4);
    ctx.clip();

    ctx.font = `600 ${this.fontPx(13)}px ${UI_FONT}`;
    ctx.textBaseline = 'middle';
    const cy = fieldRect.y + fieldRect.h * 0.5;

    if (focused) {
      const a = Math.min(this.selStart, this.selEnd);
      const b = Math.max(this.selStart, this.selEnd);
      const innerX = fieldRect.x + 10;
      if (a !== b) {
        const sx = innerX + ctx.measureText(textValue.slice(0, a)).width;
        const ex = innerX + ctx.measureText(textValue.slice(0, b)).width;
        ctx.fillStyle = 'rgba(96, 165, 250, 0.34)';
        ctx.fillRect(
          sx,
          fieldRect.y + 5,
          Math.max(2, ex - sx),
          fieldRect.h - 10
        );
      }
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.fillText(textValue, innerX, cy);
      const caretX =
        innerX + ctx.measureText(textValue.slice(0, this.selEnd)).width;
      ctx.fillStyle = '#93c5fd';
      ctx.fillRect(caretX, fieldRect.y + 6, 1.8, fieldRect.h - 12);
    } else {
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.fillText(textValue, fieldRect.x + 10, cy);
      ctx.font = `500 ${this.fontPx(11)}px ${UI_FONT}`;
      ctx.fillStyle = STUDIO_COLORS.mutedText;
      ctx.textAlign = 'right';
      ctx.fillText(unit, fieldRect.x + fieldRect.w - 9, cy);
    }
    ctx.restore();

    // Quick preset chips
    const chipGap = 6;
    const chipW = (w - 20 - chipGap * (presets.length - 1)) / presets.length;
    const chipY = y + 46;
    for (let i = 0; i < presets.length; i++) {
      const val = presets[i];
      const cx = x + 10 + i * (chipW + chipGap);
      const isSelected = Math.abs(activeValue - val) < 1e-3;
      const isPressed =
        this.pressedAction?.kind === presetKind &&
        this.pressedAction.value === val;

      traceRounded(ctx, cx, chipY, chipW, 28, 14);
      ctx.fillStyle = isPressed
        ? 'rgba(96, 165, 250, 0.42)'
        : isSelected
          ? 'rgba(225, 226, 232, 0.24)'
          : 'rgba(225, 226, 232, 0.09)';
      ctx.fill();
      if (isSelected) {
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(225, 226, 232, 0.45)';
        ctx.stroke();
      }

      ctx.font = `500 ${this.fontPx(11)}px ${UI_FONT}`;
      ctx.fillStyle = isSelected ? '#ffffff' : STUDIO_COLORS.secondaryText;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(formatPreset(val), cx + chipW * 0.5, chipY + 14);
    }
  }

  dispose(): void {
    this.blurIfFocused();
    this.texture.dispose();
    this.imageEl.dispose?.();
    super.dispose();
  }
}

/**
 * High-performance floating Settings window opened beside the Main Panel's
 * Settings icon. Supports custom Grid Step Size, Grid Size (extent), Angular
 * Snapping, Global UI Text Size, Edit Grid visibility, Grid Snapping,
 * Profiling HUD toggle, and Player Spawn reset.
 */
export class StudioSettingsWindowCard extends StudioWindowCard {
  private settings: StudioEditorSettings;
  private readonly callbacks: StudioSettingsCallbacks;
  private readonly surface: SettingsCanvasSurface;

  constructor(
    initialSettings: StudioEditorSettings,
    callbacks: StudioSettingsCallbacks
  ) {
    let cardRef: StudioSettingsWindowCard | null = null;
    const surface = new SettingsCanvasSurface(
      initialSettings,
      (patch) => cardRef?.updateSettings(patch),
      () => callbacks.onResetPlayerSpawn()
    );

    super({
      name: 'StudioSettingsWindowCard',
      icon: 'settings',
      title: 'Settings',
      size: {width: 0.46, height: 'auto'},
      minSize: {width: 0.36, height: 0.44},
      maxSize: {width: 0.74, height: 0.9},
      visible: false,
      closable: true,
      onClose: () => {
        surface.blurIfFocused();
        callbacks.onClose();
      },
      body: [surface],
      footerText: 'Grid Snap can also be toggled from the wrist band.',
    });

    this.settings = {...initialSettings};
    this.callbacks = callbacks;
    this.surface = surface;
    cardRef = this;
  }

  private updateSettings(patch: Partial<StudioEditorSettings>): void {
    this.settings = {...this.settings, ...patch};
    saveStudioSettings(this.settings);
    this.surface.setSettings(this.settings);
    this.callbacks.onSettingsChanged({...this.settings});
  }

  syncExternalSettings(next: StudioEditorSettings): void {
    this.settings = {...next};
    this.surface.setSettings(this.settings);
  }

  override close(): void {
    this.surface.blurIfFocused();
    super.close();
  }

  /**
   * Opens directly beside the top-right Settings icon of the Main Panel
   * so the user never has to hunt for it.
   */
  openNearWorkspace(workspaceCard: xb.UICard): void {
    workspaceCard.updateWorldMatrix(true, false);
    workspaceCard.getWorldPosition(_anchorPos);
    workspaceCard.getWorldQuaternion(_anchorQuat);

    _anchorRight.set(1, 0, 0).applyQuaternion(_anchorQuat).normalize();
    _anchorUp.set(0, 1, 0).applyQuaternion(_anchorQuat).normalize();
    _anchorNormal.set(0, 0, 1).applyQuaternion(_anchorQuat).normalize();

    const anchorW =
      typeof workspaceCard.size.width === 'number'
        ? workspaceCard.size.width
        : 0.86;
    const selfW =
      typeof this.size.width === 'number' ? this.size.width : 0.46;
    const desiredWorldPos = _anchorPos
      .clone()
      .addScaledVector(_anchorRight, anchorW * 0.5 + selfW * 0.5 + 0.045)
      .addScaledVector(_anchorUp, 0.04)
      .addScaledVector(_anchorNormal, 0.03);

    if (this.parent) {
      this.parent.updateWorldMatrix(true, false);
      this.parent.worldToLocal(desiredWorldPos);
      const parentQuatInv = this.parent
        .getWorldQuaternion(new THREE.Quaternion())
        .invert();
      this.quaternion.copy(parentQuatInv).multiply(_anchorQuat);
    } else {
      this.quaternion.copy(_anchorQuat);
    }
    this.position.copy(desiredWorldPos);
    this.surface.setSettings(this.settings);
    this.visible = true;
  }

  dispose(): void {
    this.surface.dispose();
  }
}
