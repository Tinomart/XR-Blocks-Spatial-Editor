import * as THREE from 'three';
import * as xb from 'xrblocks';

import {
  formatFileSize,
  getParentFolderPath,
  type ProjectFileEntry,
  type ProjectFileKind,
  type ProjectFileStore,
} from '../runtime/ProjectFileStore';
import {STUDIO_COLORS, STUDIO_METRICS} from './StudioTheme';
import {StudioButton, StudioWindowCard} from './StudioWindow';
import {
  SpatialField,
  textInputBridge,
  type TextInputTarget,
} from './TextInputBridge';
import {placeWindowNearAnchor} from './WindowPlacement';

export interface FileManagerCallbacks {
  onOpenCodeFile: (
    file: ProjectFileEntry,
    anchorWorldPoint?: THREE.Vector3
  ) => void;
  onAddAssetToScene: (file: ProjectFileEntry) => void;
  onImportFromDevice: (folderPath: string) => void;
  onImportFromClipboard: (folderPath: string) => Promise<void>;
  onRowDragStart?: (
    controller: xb.Controller,
    item: FileDragItem,
    onQuickClick: () => void
  ) => void;
  onRowDragEnd?: (controller: xb.Controller) => void;
  onClose: () => void;
}

export interface FileDragItem {
  type: 'file' | 'folder';
  id: string;
  name: string;
  sourcePath: string;
}

export interface FileDropTarget {
  targetFolderPath: string;
  label: string;
  setHighlight: (highlighted: boolean) => void;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface FileListRowModel {
  kind: 'parent' | 'folder' | 'file' | 'empty';
  key: string;
  title: string;
  subtitle?: string;
  file?: ProjectFileEntry;
  folderFullPath?: string;
  parentTargetPath?: string;
  isMain?: boolean;
  fileKind?: ProjectFileKind;
  draggable: boolean;
  dragItem?: FileDragItem;
  dropFolderPath?: string;
  dropLabel?: string;
  renamable: boolean;
  deletable: boolean;
  rowRect: Rect;
  bodyRect: Rect;
  renameRect?: Rect;
  deleteRect?: Rect;
  saveRect?: Rect;
  cancelRect?: Rect;
  inputRect?: Rect;
}

type FileSurfaceHit =
  | {kind: 'scrollbar'}
  | {kind: 'save'; row: FileListRowModel}
  | {kind: 'cancel'; row: FileListRowModel}
  | {kind: 'input'; row: FileListRowModel}
  | {kind: 'rename'; row: FileListRowModel}
  | {kind: 'delete'; row: FileListRowModel}
  | {kind: 'body'; row: FileListRowModel}
  | {kind: 'empty'};

type FilePressMode =
  | 'none'
  | 'scrollbar'
  | 'scroll'
  | 'pendingBody'
  | 'directDrag'
  | 'pendingRename'
  | 'pendingDelete'
  | 'pendingSave'
  | 'pendingCancel'
  | 'pendingInput'
  | 'pendingEmpty';

const DPI_SCALE = 1.5;
const DEFAULT_LOGICAL_W = 568;
const DEFAULT_LOGICAL_H = 380;
const SCROLLBAR_GUTTER = 14;
const SCROLLBAR_HIT_W = 24;
const SCROLL_DRAG_THRESHOLD_PX = 9;
const DIRECT_FILE_DRAG_THRESHOLD_PX = 10;
const UI_FONT_FAMILY = 'Inter, system-ui, -apple-system, sans-serif';

const DRAG_PREVIEW_W = 420;
const DRAG_PREVIEW_H = 88;

const _invMat = new THREE.Matrix4();
const _localRay = new THREE.Ray();
const _ray = new THREE.Ray();
const _quat = new THREE.Quaternion();
const _plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
const _localPt = new THREE.Vector3();
const _worldPt = new THREE.Vector3();
const _anchorQuat = new THREE.Quaternion();

function createListCanvasTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

function pointInRect(x: number, y: number, r: Rect, pad = 0): boolean {
  return (
    x >= r.x - pad &&
    x <= r.x + r.w + pad &&
    y >= r.y - pad &&
    y <= r.y + r.h + pad
  );
}

function drawRoundedRect(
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
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function clipTextToWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  if (maxWidth <= 8) return '';
  if (ctx.measureText(text).width <= maxWidth) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(`${text.slice(0, mid)}...`).width <= maxWidth) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo > 0 ? `${text.slice(0, lo)}...` : '';
}

function badgeForKind(kind?: ProjectFileKind): {label: string; bg: string; fg: string} {
  if (kind === 'code') {
    return {label: 'JS', bg: 'rgba(96, 165, 250, 0.22)', fg: '#93c5fd'};
  }
  if (kind === 'model') {
    return {label: '3D', bg: 'rgba(52, 211, 153, 0.22)', fg: '#6ee7b7'};
  }
  if (kind === 'image') {
    return {label: 'IMG', bg: 'rgba(192, 132, 252, 0.22)', fg: '#d8b4fe'};
  }
  return {label: 'TXT', bg: 'rgba(148, 163, 184, 0.2)', fg: '#cbd5e1'};
}

interface FileListSurfaceCallbacks {
  onNavigateFolder: (folderPath: string) => void;
  onOpenFile: (file: ProjectFileEntry, anchorWorldPoint: THREE.Vector3) => void;
  onBeginRename: (type: 'file' | 'folder', id: string, initialName: string) => void;
  onCommitRename: (nextName: string) => void;
  onCancelRename: () => void;
  onDeleteFolder: (fullPath: string, name: string) => void;
  onDeleteFile: (file: ProjectFileEntry) => void;
  onRayDragStart: (
    controller: xb.Controller,
    item: FileDragItem,
    onQuickClick: () => void
  ) => void;
  onRayDragEnd: (controller: xb.Controller) => void;
  onDirectDragMove: (
    item: FileDragItem,
    worldPoint: THREE.Vector3,
    target: FileDropTarget | null
  ) => void;
  onDirectDragEnd: (
    item: FileDragItem,
    target: FileDropTarget | null
  ) => void;
}

/**
 * Single-draw-call canvas-backed file explorer list surface.
 *
 * Replaces dozens of nested UIKit GradientPanel + MSDF text nodes with ONE
 * crisp 2D canvas texture that repaints strictly on demand, keeping headset
 * FPS locked at 72Hz while preserving full ray & direct-finger click, drag-and-drop,
 * inline rename, delete, and smooth scrolling.
 */
export class FileListSurface extends xb.UIPanel {
  private readonly image: xb.UIImage;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private canvasTexture: THREE.CanvasTexture;
  private readonly callbacks: FileListSurfaceCallbacks;
  private readonly targetImpl: TextInputTarget;

  private logicalW = DEFAULT_LOGICAL_W;
  private logicalH = DEFAULT_LOGICAL_H;
  private rows: FileListRowModel[] = [];
  private totalContentH = 0;
  private scrollTopPx = 0;
  private dirty = true;
  private hovered = false;
  private textScale = 1.0;

  // Visual highlight states
  private draggingItemKey: string | null = null;
  private highlightedDropPath: string | null = null;

  // Inline rename text buffer
  private renamingKey: string | null = null;
  private renameBuffer = '';
  private renameInitial = '';
  private renameSelStart = 0;
  private renameSelEnd = 0;
  private renameFocused = false;
  private lastTypingRepaintMs = 0;

  // Unified pointer state
  private pressMode: FilePressMode = 'none';
  private dragController: xb.Controller | null = null;
  private directTouchActive = false;
  private pressStartX = 0;
  private pressStartY = 0;
  private pressStartScrollTop = 0;
  private pendingRow: FileListRowModel | null = null;
  private directDropTarget: FileDropTarget | null = null;

  private readonly handleWindowWheel: (e: WheelEvent) => void;

  constructor(callbacks: FileListSurfaceCallbacks) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(DEFAULT_LOGICAL_W * DPI_SCALE);
    canvas.height = Math.round(DEFAULT_LOGICAL_H * DPI_SCALE);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not create 2D canvas context for FileListSurface.');
    }

    const canvasTexture = createListCanvasTexture(canvas);
    const image = new xb.UIImage({
      src: canvasTexture,
      ariaLabel: 'Project files list',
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
        borderRadius: 12,
      },
    });

    // CRITICAL: Non-transparent `backgroundColor` ensures XR Blocks
    // `UIKitBackend.setHitEnabled()` keeps ray hit-testing active on this panel!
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
      children: [image],
    });

    this.name = 'FileListSurface';
    this.xb = {manipulation: false};
    this.image = image;
    this.canvas = canvas;
    this.ctx = ctx;
    this.canvasTexture = canvasTexture;
    this.callbacks = callbacks;

    const selfRef = this;
    this.targetImpl = {
      multiline: false,
      label: 'Rename item',
      get ownerCard() {
        let cursor: THREE.Object3D | null = selfRef;
        while (cursor) {
          if (cursor instanceof xb.UICard) return cursor;
          cursor = cursor.parent;
        }
        return null;
      },
      getText: () => this.renameBuffer,
      getSelection: () => ({start: this.renameSelStart, end: this.renameSelEnd}),
      applyExternalText: (nextText, s, e) => {
        if (!this.renamingKey) return;
        const clean = nextText.replace(/[\r\n]+/g, '');
        this.renameBuffer = clean;
        this.renameSelStart = THREE.MathUtils.clamp(s, 0, clean.length);
        this.renameSelEnd = THREE.MathUtils.clamp(e, 0, clean.length);
        this.markDirty();
      },
      insertText: (text) => {
        if (!this.renamingKey) return;
        const clean = text.replace(/[\r\n]+/g, '');
        const a = Math.min(this.renameSelStart, this.renameSelEnd);
        const b = Math.max(this.renameSelStart, this.renameSelEnd);
        this.renameBuffer =
          this.renameBuffer.slice(0, a) + clean + this.renameBuffer.slice(b);
        this.renameSelStart = a + clean.length;
        this.renameSelEnd = this.renameSelStart;
        textInputBridge.syncDomFromTarget();
        this.markDirty();
      },
      handleSpecialKey: (key) => this.handleRenameSpecialKey(key),
      onBridgeBlur: () => {
        this.renameFocused = false;
        this.markDirty();
      },
    };

    this.handleWindowWheel = (e: WheelEvent) => {
      if (!this.hovered && !this.renameFocused) return;
      if (!this.isEffectivelyVisible()) return;
      e.preventDefault();
      this.scrollBy(e.deltaY * 0.65);
    };
    window.addEventListener('wheel', this.handleWindowWheel, {passive: false});
  }

  setRows(
    rows: FileListRowModel[],
    renamingKey: string | null,
    renameInitial: string | null,
    resetScroll = false
  ): void {
    const renameChanged = renamingKey !== this.renamingKey;
    this.rows = rows;
    this.renamingKey = renamingKey;
    if (renamingKey && renameChanged) {
      this.renameInitial = renameInitial ?? '';
      this.renameBuffer = this.renameInitial;
      this.renameSelStart = 0;
      this.renameSelEnd = this.renameBuffer.length;
    } else if (!renamingKey && this.renameFocused) {
      textInputBridge.blur(this.targetImpl);
      this.renameFocused = false;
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

    if (renamingKey && renameChanged) {
      const targetRow = this.rows.find((r) => r.key === renamingKey);
      if (targetRow) {
        this.ensureRectVisible(targetRow.rowRect);
      }
      this.focusRenameInput();
    }
    this.markDirty();
  }

  focusRenameInput(): void {
    if (!this.renamingKey) return;
    this.renameFocused = true;
    this.renameSelStart = 0;
    this.renameSelEnd = this.renameBuffer.length;
    textInputBridge.focus(this.targetImpl);
    textInputBridge.syncDomFromTarget();
    this.markDirty();
  }

  blurRenameInput(): void {
    if (!this.renameFocused) return;
    textInputBridge.blur(this.targetImpl);
    this.renameFocused = false;
    this.markDirty();
  }

  setDraggingItemVisual(item: FileDragItem, dragging: boolean): void {
    const key = `${item.type}:${item.id}`;
    const next = dragging ? key : null;
    if (this.draggingItemKey !== next) {
      this.draggingItemKey = next;
      this.markDirty();
    }
  }

  setHighlightedDropPath(folderPath: string | null): void {
    if (this.highlightedDropPath !== folderPath) {
      this.highlightedDropPath = folderPath;
      this.markDirty();
    }
  }

  getScrollTop(): number {
    return this.scrollTopPx;
  }

  setScrollTop(offset: number): void {
    const next = THREE.MathUtils.clamp(offset, 0, this.getMaxScrollTop());
    if (Math.abs(next - this.scrollTopPx) > 0.25) {
      this.scrollTopPx = next;
      this.markDirty();
    }
  }

  scrollBy(deltaY: number): void {
    this.setScrollTop(this.scrollTopPx + deltaY);
  }

  setTextScale(scale: number): void {
    const clamped = THREE.MathUtils.clamp(scale, 0.75, 1.45);
    if (Math.abs(clamped - this.textScale) < 1e-4) return;
    this.textScale = clamped;
    this.markDirty();
  }

  private fontPx(base: number): number {
    return Math.max(8, Math.round(base * this.textScale));
  }

  markDirty(): void {
    this.dirty = true;
  }

  private getMaxScrollTop(): number {
    return Math.max(0, this.totalContentH - this.logicalH);
  }

  private ensureRectVisible(rect: Rect): void {
    const pad = 12;
    if (rect.y - pad < this.scrollTopPx) {
      this.setScrollTop(rect.y - pad);
    } else if (rect.y + rect.h + pad > this.scrollTopPx + this.logicalH) {
      this.setScrollTop(rect.y + rect.h + pad - this.logicalH);
    }
  }

  private handleRenameSpecialKey(key: string): boolean {
    if (!this.renamingKey) return false;
    const a = Math.min(this.renameSelStart, this.renameSelEnd);
    const b = Math.max(this.renameSelStart, this.renameSelEnd);
    const hasSel = a !== b;

    if (key === 'SelectAll') {
      this.renameSelStart = 0;
      this.renameSelEnd = this.renameBuffer.length;
      this.markDirty();
      return true;
    }
    if (key === 'Enter') {
      const value = this.renameBuffer;
      textInputBridge.blur(this.targetImpl);
      this.callbacks.onCommitRename(value);
      return true;
    }
    if (key === 'Escape') {
      textInputBridge.blur(this.targetImpl);
      this.callbacks.onCancelRename();
      return true;
    }
    if (key === 'Backspace') {
      if (hasSel) {
        this.renameBuffer =
          this.renameBuffer.slice(0, a) + this.renameBuffer.slice(b);
        this.renameSelStart = a;
        this.renameSelEnd = a;
      } else if (a > 0) {
        this.renameBuffer =
          this.renameBuffer.slice(0, a - 1) + this.renameBuffer.slice(a);
        this.renameSelStart = a - 1;
        this.renameSelEnd = a - 1;
      }
      this.markDirty();
      return true;
    }
    if (key === 'Delete') {
      if (hasSel) {
        this.renameBuffer =
          this.renameBuffer.slice(0, a) + this.renameBuffer.slice(b);
        this.renameSelStart = a;
        this.renameSelEnd = a;
      } else if (b < this.renameBuffer.length) {
        this.renameBuffer =
          this.renameBuffer.slice(0, b) + this.renameBuffer.slice(b + 1);
      }
      this.markDirty();
      return true;
    }
    if (key === 'ArrowLeft') {
      const next = hasSel ? a : Math.max(0, this.renameSelEnd - 1);
      this.renameSelStart = next;
      this.renameSelEnd = next;
      this.markDirty();
      return true;
    }
    if (key === 'ArrowRight') {
      const next = hasSel
        ? b
        : Math.min(this.renameBuffer.length, this.renameSelEnd + 1);
      this.renameSelStart = next;
      this.renameSelEnd = next;
      this.markDirty();
      return true;
    }
    if (key === 'Home') {
      this.renameSelStart = 0;
      this.renameSelEnd = 0;
      this.markDirty();
      return true;
    }
    if (key === 'End') {
      this.renameSelStart = this.renameBuffer.length;
      this.renameSelEnd = this.renameBuffer.length;
      this.markDirty();
      return true;
    }
    return false;
  }

  private computeLayout(): void {
    const padX = 4;
    const contentW = Math.max(220, this.logicalW - padX * 2 - SCROLLBAR_GUTTER);
    const BTN_SIZE = 32;
    const BTN_GAP = 6;
    const INNER_PAD = 10;

    let y = 4;
    for (let i = 0; i < this.rows.length; i++) {
      const row = this.rows[i];
      if (i > 0) y += 6;

      const isRenaming = this.renamingKey === row.key;
      const h =
        row.kind === 'empty'
          ? 64
          : row.kind === 'file'
            ? 56
            : row.kind === 'parent'
              ? 44
              : 48;

      row.rowRect = {x: padX, y, w: contentW, h};
      row.renameRect = undefined;
      row.deleteRect = undefined;
      row.saveRect = undefined;
      row.cancelRect = undefined;
      row.inputRect = undefined;

      if (isRenaming) {
        const cancelX = padX + contentW - INNER_PAD - BTN_SIZE;
        const saveX = cancelX - BTN_GAP - BTN_SIZE;
        const btnY = y + Math.round((h - BTN_SIZE) * 0.5);
        row.cancelRect = {x: cancelX, y: btnY, w: BTN_SIZE, h: BTN_SIZE};
        row.saveRect = {x: saveX, y: btnY, w: BTN_SIZE, h: BTN_SIZE};
        const inputX = padX + INNER_PAD + 38;
        const inputW = Math.max(80, saveX - BTN_GAP - inputX);
        row.inputRect = {x: inputX, y: btnY, w: inputW, h: BTN_SIZE};
        row.bodyRect = row.inputRect;
      } else {
        let rightEdge = padX + contentW - INNER_PAD;
        const btnY = y + Math.round((h - BTN_SIZE) * 0.5);
        if (row.deletable) {
          rightEdge -= BTN_SIZE;
          row.deleteRect = {x: rightEdge, y: btnY, w: BTN_SIZE, h: BTN_SIZE};
          rightEdge -= BTN_GAP;
        }
        if (row.renamable) {
          rightEdge -= BTN_SIZE;
          row.renameRect = {x: rightEdge, y: btnY, w: BTN_SIZE, h: BTN_SIZE};
          rightEdge -= BTN_GAP;
        }
        row.bodyRect = {
          x: padX + 4,
          y: y + 2,
          w: Math.max(80, rightEdge - (padX + 4)),
          h: h - 4,
        };
      }

      y += h;
    }

    this.totalContentH = y + 6;
  }

  private hitTest(viewX: number, viewY: number): FileSurfaceHit {
    if (
      this.getMaxScrollTop() > 0 &&
      viewX >= this.logicalW - SCROLLBAR_HIT_W
    ) {
      return {kind: 'scrollbar'};
    }

    const contentY = viewY + this.scrollTopPx;
    for (let i = 0; i < this.rows.length; i++) {
      const row = this.rows[i];
      if (contentY < row.rowRect.y - 2 || contentY > row.rowRect.y + row.rowRect.h + 2) {
        continue;
      }
      if (row.saveRect && pointInRect(viewX, contentY, row.saveRect, 3)) {
        return {kind: 'save', row};
      }
      if (row.cancelRect && pointInRect(viewX, contentY, row.cancelRect, 3)) {
        return {kind: 'cancel', row};
      }
      if (row.inputRect && pointInRect(viewX, contentY, row.inputRect, 3)) {
        return {kind: 'input', row};
      }
      if (row.deleteRect && pointInRect(viewX, contentY, row.deleteRect, 3)) {
        return {kind: 'delete', row};
      }
      if (row.renameRect && pointInRect(viewX, contentY, row.renameRect, 3)) {
        return {kind: 'rename', row};
      }
      if (
        row.kind !== 'empty' &&
        pointInRect(viewX, contentY, row.bodyRect, 2)
      ) {
        return {kind: 'body', row};
      }
    }

    return {kind: 'empty'};
  }

  private makeDropTargetForRow(row: FileListRowModel): FileDropTarget | null {
    if (row.dropFolderPath === undefined || !row.dropLabel) return null;
    const folderPath = row.dropFolderPath;
    return {
      targetFolderPath: folderPath,
      label: row.dropLabel,
      setHighlight: (highlighted: boolean) => {
        if (highlighted) {
          this.setHighlightedDropPath(folderPath);
        } else if (this.highlightedDropPath === folderPath) {
          this.setHighlightedDropPath(null);
        }
      },
    };
  }

  private isDropAllowed(
    row: FileListRowModel,
    dragItem: FileDragItem
  ): boolean {
    if (row.dropFolderPath === undefined) return false;
    if (dragItem.type === 'folder') {
      if (
        row.dropFolderPath === dragItem.sourcePath ||
        row.dropFolderPath.startsWith(`${dragItem.sourcePath}/`)
      ) {
        return false;
      }
    }
    return true;
  }

  findDropTargetAtLogical(
    viewX: number,
    viewY: number,
    dragItem: FileDragItem
  ): FileDropTarget | null {
    if (
      viewX < -24 ||
      viewX > this.logicalW + 24 ||
      viewY < -12 ||
      viewY > this.logicalH + 12
    ) {
      return null;
    }
    const contentY = viewY + this.scrollTopPx;
    for (let i = 0; i < this.rows.length; i++) {
      const row = this.rows[i];
      if (!this.isDropAllowed(row, dragItem)) continue;
      if (
        contentY >= row.rowRect.y - 3 &&
        contentY <= row.rowRect.y + row.rowRect.h + 3
      ) {
        return this.makeDropTargetForRow(row);
      }
    }
    return null;
  }

  findDropTargetForRay(
    ray: THREE.Ray,
    dragItem: FileDragItem
  ): FileDropTarget | null {
    const px = this.projectRayToLogical(ray, false);
    if (!px) return null;
    return this.findDropTargetAtLogical(px.x, px.y, dragItem);
  }

  findDropTargetForWorldPoint(
    worldPoint: THREE.Vector3,
    dragItem: FileDragItem
  ): FileDropTarget | null {
    const px = this.worldPointToLogical(worldPoint, false);
    if (!px) return null;
    return this.findDropTargetAtLogical(px.x, px.y, dragItem);
  }

  private triggerRowBodyClick(row: FileListRowModel): void {
    if (row.kind === 'parent' && row.parentTargetPath !== undefined) {
      this.callbacks.onNavigateFolder(row.parentTargetPath);
      return;
    }
    if (row.kind === 'folder' && row.folderFullPath !== undefined) {
      this.callbacks.onNavigateFolder(row.folderFullPath);
      return;
    }
    if (row.kind === 'file' && row.file) {
      const cx = row.rowRect.x + row.rowRect.w * 0.5;
      const cy = row.rowRect.y + row.rowRect.h * 0.5 - this.scrollTopPx;
      const anchor = this.localLogicalToWorld(cx, cy);
      this.callbacks.onOpenFile(row.file, anchor);
    }
  }

  private localLogicalToWorld(viewX: number, viewY: number): THREE.Vector3 {
    const out = new THREE.Vector3();
    const pres =
      xb.getUIPresentationObject(this.image) ??
      xb.getUIPresentationObject(this);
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

  private setScrollFromViewY(viewY: number): void {
    const maxScroll = this.getMaxScrollTop();
    if (maxScroll <= 0) return;
    const trackH = Math.max(40, this.logicalH - 16);
    const ratio = THREE.MathUtils.clamp((viewY - 8) / trackH, 0, 1);
    this.setScrollTop(ratio * maxScroll);
  }

  private beginPointerAtLogical(
    px: {x: number; y: number},
    controller: xb.Controller | null,
    isDirectFinger: boolean
  ): void {
    this.pressStartX = px.x;
    this.pressStartY = px.y;
    this.pressStartScrollTop = this.scrollTopPx;
    this.pendingRow = null;
    this.directDropTarget = null;

    const hit = this.hitTest(px.x, px.y);

    if (hit.kind === 'scrollbar') {
      this.blurRenameInput();
      this.pressMode = 'scrollbar';
      this.setScrollFromViewY(px.y);
      this.markDirty();
      return;
    }

    if (hit.kind === 'save') {
      this.pressMode = 'pendingSave';
      this.pendingRow = hit.row;
      this.markDirty();
      return;
    }

    if (hit.kind === 'cancel') {
      this.pressMode = 'pendingCancel';
      this.pendingRow = hit.row;
      this.markDirty();
      return;
    }

    if (hit.kind === 'input') {
      this.pressMode = 'pendingInput';
      this.pendingRow = hit.row;
      this.markDirty();
      return;
    }

    if (hit.kind === 'rename') {
      this.blurRenameInput();
      this.pressMode = 'pendingRename';
      this.pendingRow = hit.row;
      this.markDirty();
      return;
    }

    if (hit.kind === 'delete') {
      this.blurRenameInput();
      this.pressMode = 'pendingDelete';
      this.pendingRow = hit.row;
      this.markDirty();
      return;
    }

    if (hit.kind === 'body') {
      this.blurRenameInput();
      // Ray press on a draggable row immediately hands off to SpatialEditorApp's
      // unified ray drag-and-drop controller (handles both click and drag preview!)
      if (!isDirectFinger && controller && hit.row.draggable && hit.row.dragItem) {
        const row = hit.row;
        this.pressMode = 'none';
        this.dragController = null;
        this.callbacks.onRayDragStart(controller, row.dragItem!, () => {
          this.triggerRowBodyClick(row);
        });
        return;
      }

      this.pressMode = 'pendingBody';
      this.pendingRow = hit.row;
      this.markDirty();
      return;
    }

    this.blurRenameInput();
    this.pressMode = 'pendingEmpty';
  }

  private movePointerAtLogical(
    px: {x: number; y: number},
    worldPoint?: THREE.Vector3
  ): void {
    if (this.pressMode === 'none') return;

    if (this.pressMode === 'scrollbar') {
      this.setScrollFromViewY(px.y);
      return;
    }

    const dx = px.x - this.pressStartX;
    const dy = px.y - this.pressStartY;
    const dist = Math.hypot(dx, dy);
    const absDx = Math.abs(dx);
    const absDy = Math.abs(dy);

    // Direct finger drag-and-drop on draggable rows
    if (
      this.directTouchActive &&
      this.pressMode === 'pendingBody' &&
      this.pendingRow?.draggable &&
      this.pendingRow.dragItem &&
      dist >= DIRECT_FILE_DRAG_THRESHOLD_PX
    ) {
      this.pressMode = 'directDrag';
      this.setDraggingItemVisual(this.pendingRow.dragItem, true);
    }

    if (
      this.pressMode === 'directDrag' &&
      this.pendingRow?.dragItem &&
      worldPoint
    ) {
      const target = this.findDropTargetAtLogical(
        px.x,
        px.y,
        this.pendingRow.dragItem
      );
      if (this.directDropTarget?.targetFolderPath !== target?.targetFolderPath) {
        this.directDropTarget?.setHighlight(false);
        this.directDropTarget = target;
        target?.setHighlight(true);
      }
      this.callbacks.onDirectDragMove(
        this.pendingRow.dragItem,
        worldPoint,
        target
      );
      return;
    }

    // Promote vertical drag to smooth list scrolling
    if (
      this.pressMode === 'pendingEmpty' ||
      this.pressMode === 'pendingBody' ||
      this.pressMode === 'pendingRename' ||
      this.pressMode === 'pendingDelete' ||
      this.pressMode === 'pendingSave' ||
      this.pressMode === 'pendingCancel' ||
      this.pressMode === 'pendingInput'
    ) {
      const threshold =
        this.pressMode === 'pendingEmpty' ? 6 : SCROLL_DRAG_THRESHOLD_PX;
      if (
        this.getMaxScrollTop() > 0 &&
        absDy >= threshold &&
        absDy > absDx * 1.15
      ) {
        this.pressMode = 'scroll';
        this.pendingRow = null;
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
    const row = this.pendingRow;
    const dropTarget = this.directDropTarget;

    this.pressMode = 'none';
    this.dragController = null;
    this.directTouchActive = false;
    this.pendingRow = null;
    this.directDropTarget = null;

    if (mode === 'directDrag' && row?.dragItem) {
      this.setDraggingItemVisual(row.dragItem, false);
      this.setHighlightedDropPath(null);
      this.callbacks.onDirectDragEnd(row.dragItem, dropTarget);
      return;
    }

    if (mode === 'scrollbar' || mode === 'scroll' || !allowClick) {
      this.markDirty();
      return;
    }

    if (mode === 'pendingSave') {
      const nextVal = this.renameBuffer;
      this.blurRenameInput();
      this.callbacks.onCommitRename(nextVal);
      return;
    }

    if (mode === 'pendingCancel') {
      this.blurRenameInput();
      this.callbacks.onCancelRename();
      return;
    }

    if (mode === 'pendingInput') {
      this.focusRenameInput();
      return;
    }

    if (mode === 'pendingRename' && row) {
      if (row.kind === 'folder' && row.folderFullPath !== undefined) {
        this.callbacks.onBeginRename('folder', row.folderFullPath, row.title);
      } else if (row.kind === 'file' && row.file) {
        this.callbacks.onBeginRename('file', row.file.id, row.file.name);
      }
      return;
    }

    if (mode === 'pendingDelete' && row) {
      if (row.kind === 'folder' && row.folderFullPath !== undefined) {
        this.callbacks.onDeleteFolder(row.folderFullPath, row.title);
      } else if (row.kind === 'file' && row.file && !row.isMain) {
        this.callbacks.onDeleteFile(row.file);
      }
      return;
    }

    if (mode === 'pendingBody' && row) {
      this.triggerRowBodyClick(row);
      return;
    }
  }

  // --- Direct Finger Touch Hooks (called by DirectFingerUIInteractor) ---

  handleDirectFingerDown(worldPoint: THREE.Vector3): boolean {
    const px = this.worldPointToLogical(worldPoint, true);
    if (!px) return false;
    this.directTouchActive = true;
    this.dragController = null;
    this.beginPointerAtLogical(px, null, true);
    return true;
  }

  handleDirectFingerMove(worldPoint: THREE.Vector3): void {
    if (!this.directTouchActive || this.pressMode === 'none') return;
    const px = this.worldPointToLogical(worldPoint, false);
    if (px) {
      this.movePointerAtLogical(px, worldPoint);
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
    const px = this.getLogicalFromEvent(event);
    if (!px) return;
    this.directTouchActive = false;
    this.dragController = event.source.controller;
    this.beginPointerAtLogical(px, event.source.controller, false);
  }

  onSelecting(event: xb.SelectEvent): void {
    if (this.pressMode === 'none') return;
    if (
      this.dragController &&
      event.source.controller !== this.dragController
    ) {
      return;
    }
    const px =
      this.getLogicalFromEvent(event) ??
      (this.dragController
        ? this.getLogicalFromController(this.dragController)
        : null);
    if (px) {
      this.movePointerAtLogical(px);
    }
  }

  onObjectSelectEnd(event: xb.SelectEvent): void {
    if (
      this.pressMode !== 'none' &&
      (!this.dragController || event.source.controller === this.dragController)
    ) {
      event.stopPropagation();
      this.finishPointer(true);
      return;
    }
    if (event.source?.controller) {
      this.callbacks.onRayDragEnd(event.source.controller);
    }
  }

  onSelectEnd(event: xb.SelectEvent): void {
    if (
      this.dragController &&
      event.source.controller === this.dragController
    ) {
      this.finishPointer(true);
      return;
    }
    if (event.source?.controller) {
      this.callbacks.onRayDragEnd(event.source.controller);
    }
  }

  private worldPointToLogical(
    worldPoint: THREE.Vector3,
    clamp = true
  ): {x: number; y: number} | null {
    const pres =
      xb.getUIPresentationObject(this.image) ??
      xb.getUIPresentationObject(this);
    if (!pres) return null;
    pres.updateWorldMatrix(true, false);
    if (Math.abs(pres.matrixWorld.determinant()) < 1e-12) return null;
    _invMat.copy(pres.matrixWorld).invert();
    _localPt.copy(worldPoint).applyMatrix4(_invMat);
    const rawU = _localPt.x + 0.5;
    const rawV = _localPt.y + 0.5;
    const u = clamp ? THREE.MathUtils.clamp(rawU, 0, 1) : rawU;
    const v = clamp ? THREE.MathUtils.clamp(rawV, 0, 1) : rawV;
    return {
      x: u * this.logicalW,
      y: (1 - v) * this.logicalH,
    };
  }

  private projectRayToLogical(
    ray: THREE.Ray,
    clamp = true
  ): {x: number; y: number} | null {
    const pres =
      xb.getUIPresentationObject(this.image) ??
      xb.getUIPresentationObject(this);
    if (!pres) return null;
    pres.updateWorldMatrix(true, false);
    if (Math.abs(pres.matrixWorld.determinant()) < 1e-12) return null;
    _invMat.copy(pres.matrixWorld).invert();
    _localRay.copy(ray).applyMatrix4(_invMat);
    if (!_localRay.intersectPlane(_plane, _localPt)) return null;
    const rawU = _localPt.x + 0.5;
    const rawV = _localPt.y + 0.5;
    const u = clamp ? THREE.MathUtils.clamp(rawU, 0, 1) : rawU;
    const v = clamp ? THREE.MathUtils.clamp(rawV, 0, 1) : rawV;
    return {
      x: u * this.logicalW,
      y: (1 - v) * this.logicalH,
    };
  }

  private getLogicalFromController(
    controller: xb.Controller
  ): {x: number; y: number} | null {
    controller.updateWorldMatrix(true, false);
    controller.getWorldPosition(_ray.origin);
    controller.getWorldQuaternion(_quat);
    _ray.direction.set(0, 0, -1).applyQuaternion(_quat).normalize();
    return this.projectRayToLogical(_ray, true);
  }

  private getLogicalFromEvent(
    event: xb.SelectEvent
  ): {x: number; y: number} | null {
    if (event.intersection?.point) {
      const pt = this.worldPointToLogical(event.intersection.point, true);
      if (pt) return pt;
    }
    if (event.source.controller) {
      const ctrl = this.getLogicalFromController(event.source.controller);
      if (ctrl) return ctrl;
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
    const targetW = THREE.MathUtils.clamp(Math.round(layoutSize[0]), 260, 820);
    const targetH = THREE.MathUtils.clamp(Math.round(layoutSize[1]), 180, 900);
    if (
      Math.abs(targetW - this.logicalW) < 8 &&
      Math.abs(targetH - this.logicalH) < 8
    ) {
      return;
    }

    this.logicalW = targetW;
    this.logicalH = targetH;
    this.canvas.width = Math.round(targetW * DPI_SCALE);
    this.canvas.height = Math.round(targetH * DPI_SCALE);
    this.computeLayout();
    this.scrollTopPx = THREE.MathUtils.clamp(
      this.scrollTopPx,
      0,
      this.getMaxScrollTop()
    );

    const prevTex = this.canvasTexture;
    const nextTex = createListCanvasTexture(this.canvas);
    this.canvasTexture = nextTex;
    this.image.src = nextTex;
    prevTex.dispose();
    this.dirty = true;
  }

  update(): void {
    super.update();

    if (this.dragController && this.pressMode !== 'none') {
      const ud = this.dragController.userData as {selected?: boolean} | undefined;
      if (ud && ud.selected === false) {
        this.finishPointer(true);
      } else {
        const px = this.getLogicalFromController(this.dragController);
        if (px) {
          this.movePointerAtLogical(px);
        }
      }
    }

    if (!this.isEffectivelyVisible()) return;

    this.syncCanvasResolutionToLayout();

    if (this.dirty) {
      const now = performance.now();
      if (
        !this.renameFocused ||
        !textInputBridge.isHardwareTypingRecently(150) ||
        now - this.lastTypingRepaintMs >= 33
      ) {
        this.dirty = false;
        this.lastTypingRepaintMs = now;
        this.repaint();
      }
    }
  }

  private repaint(): void {
    const ctx = this.ctx;
    const W = this.logicalW;
    const H = this.logicalH;

    ctx.save();
    ctx.setTransform(DPI_SCALE, 0, 0, DPI_SCALE, 0, 0);
    ctx.clearRect(0, 0, W, H);

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.clip();

    ctx.translate(0, -this.scrollTopPx);
    const viewTop = this.scrollTopPx - 20;
    const viewBottom = this.scrollTopPx + H + 20;

    for (let i = 0; i < this.rows.length; i++) {
      const row = this.rows[i];
      const r = row.rowRect;
      if (r.y + r.h < viewTop || r.y > viewBottom) continue;

      const isRenaming = this.renamingKey === row.key;
      const isDraggingThis =
        row.dragItem !== undefined &&
        this.draggingItemKey === `${row.dragItem.type}:${row.dragItem.id}`;
      const isDropHighlighted =
        row.dropFolderPath !== undefined &&
        this.highlightedDropPath === row.dropFolderPath;

      ctx.save();
      if (isDraggingThis) {
        ctx.globalAlpha = 0.35;
      }

      // Row card background
      drawRoundedRect(ctx, r.x, r.y, r.w, r.h, STUDIO_METRICS.sectionRadius);
      if (isDropHighlighted) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.34)';
      } else if (isRenaming) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
      } else if (row.isMain) {
        ctx.fillStyle = 'rgba(56, 189, 248, 0.11)';
      } else {
        ctx.fillStyle = 'rgba(225, 226, 232, 0.05)';
      }
      ctx.fill();

      if (isDropHighlighted || isRenaming) {
        ctx.strokeStyle = 'rgba(96, 165, 250, 0.72)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      if (row.kind === 'empty') {
        ctx.font = `400 ${this.fontPx(13)}px ${UI_FONT_FAMILY}`;
        ctx.fillStyle = STUDIO_COLORS.mutedText;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          clipTextToWidth(ctx, row.title, r.w - 24),
          r.x + 12,
          r.y + r.h * 0.5
        );
        ctx.restore();
        continue;
      }

      // Left icon badge
      const iconX = r.x + 10;
      const iconS = 28;
      const iconY = r.y + Math.round((r.h - iconS) * 0.5);
      drawRoundedRect(ctx, iconX, iconY, iconS, iconS, 8);
      if (row.kind === 'parent') {
        ctx.fillStyle = 'rgba(148, 163, 184, 0.18)';
        ctx.fill();
        ctx.font = `700 ${this.fontPx(14)}px ${UI_FONT_FAMILY}`;
        ctx.fillStyle = STUDIO_COLORS.secondaryText;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('^', iconX + iconS * 0.5, iconY + iconS * 0.5 + 1);
      } else if (row.kind === 'folder') {
        ctx.fillStyle = 'rgba(251, 191, 36, 0.2)';
        ctx.fill();
        ctx.font = `700 ${this.fontPx(11)}px ${UI_FONT_FAMILY}`;
        ctx.fillStyle = '#fbbf24';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('DIR', iconX + iconS * 0.5, iconY + iconS * 0.5);
      } else {
        const badge = badgeForKind(row.fileKind);
        ctx.fillStyle = row.isMain ? 'rgba(56, 189, 248, 0.28)' : badge.bg;
        ctx.fill();
        ctx.font = `700 ${this.fontPx(10)}px ${UI_FONT_FAMILY}`;
        ctx.fillStyle = row.isMain ? '#93c5fd' : badge.fg;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(badge.label, iconX + iconS * 0.5, iconY + iconS * 0.5);
      }

      if (isRenaming && row.inputRect && row.saveRect && row.cancelRect) {
        this.drawRenameInput(ctx, row.inputRect);
        this.drawActionPill(
          ctx,
          row.saveRect,
          'OK',
          'rgba(34, 197, 94, 0.28)',
          '#86efac'
        );
        this.drawActionPill(
          ctx,
          row.cancelRect,
          'X',
          'rgba(225, 226, 232, 0.12)',
          '#e1e2e8'
        );
      } else {
        const textX = iconX + iconS + 10;
        const textMaxW = Math.max(40, row.bodyRect.x + row.bodyRect.w - textX - 4);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';

        if (row.subtitle) {
          ctx.font = `500 ${this.fontPx(14)}px ${UI_FONT_FAMILY}`;
          ctx.fillStyle = STUDIO_COLORS.text;
          ctx.fillText(
            clipTextToWidth(ctx, row.title, textMaxW),
            textX,
            r.y + 19
          );
          ctx.font = `400 ${this.fontPx(12)}px ${UI_FONT_FAMILY}`;
          ctx.fillStyle = STUDIO_COLORS.mutedText;
          ctx.fillText(
            clipTextToWidth(ctx, row.subtitle, textMaxW),
            textX,
            r.y + 39
          );
        } else {
          ctx.font = `500 ${this.fontPx(14)}px ${UI_FONT_FAMILY}`;
          ctx.fillStyle =
            row.kind === 'parent'
              ? STUDIO_COLORS.secondaryText
              : STUDIO_COLORS.text;
          ctx.fillText(
            clipTextToWidth(ctx, row.title, textMaxW),
            textX,
            r.y + r.h * 0.5
          );
        }

        if (row.renameRect) {
          const active =
            this.pressMode === 'pendingRename' && this.pendingRow === row;
          this.drawActionPill(
            ctx,
            row.renameRect,
            'Aa',
            active ? 'rgba(96, 165, 250, 0.35)' : 'rgba(225, 226, 232, 0.10)',
            '#e1e2e8'
          );
        }

        if (row.deleteRect) {
          const active =
            this.pressMode === 'pendingDelete' && this.pendingRow === row;
          this.drawActionPill(
            ctx,
            row.deleteRect,
            'X',
            active ? 'rgba(239, 68, 68, 0.45)' : 'rgba(239, 68, 68, 0.22)',
            '#fca5a5'
          );
        }
      }

      ctx.restore();
    }

    ctx.restore(); // pop viewport clip + scroll

    // Scrollbar overlay
    const maxScroll = this.getMaxScrollTop();
    if (maxScroll > 0) {
      const trackX = W - 8;
      const trackY = 6;
      const trackH = Math.max(30, H - 12);
      const thumbH = Math.max(
        28,
        Math.round((H / Math.max(H, this.totalContentH)) * trackH)
      );
      const thumbY =
        trackY + Math.round((this.scrollTopPx / maxScroll) * (trackH - thumbH));

      drawRoundedRect(ctx, trackX, trackY, 4, trackH, 2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
      ctx.fill();

      drawRoundedRect(ctx, trackX, thumbY, 4, thumbH, 2);
      ctx.fillStyle =
        this.pressMode === 'scrollbar' || this.pressMode === 'scroll'
          ? 'rgba(147, 197, 253, 0.92)'
          : 'rgba(225, 226, 232, 0.42)';
      ctx.fill();
    }

    ctx.restore();
    this.canvasTexture.needsUpdate = true;
  }

  private drawRenameInput(ctx: CanvasRenderingContext2D, r: Rect): void {
    drawRoundedRect(ctx, r.x, r.y, r.w, r.h, 8);
    ctx.fillStyle = '#0f131b';
    ctx.fill();
    ctx.strokeStyle = this.renameFocused
      ? '#60a5fa'
      : 'rgba(255, 255, 255, 0.25)';
    ctx.lineWidth = this.renameFocused ? 1.8 : 1;
    ctx.stroke();

    ctx.save();
    ctx.beginPath();
    ctx.rect(r.x + 6, r.y + 2, Math.max(10, r.w - 12), r.h - 4);
    ctx.clip();

    ctx.font = `500 ${this.fontPx(13)}px ${UI_FONT_FAMILY}`;
    const textX = r.x + 8;
    const textY = r.y + r.h * 0.5;
    const val = this.renameBuffer;

    if (this.renameFocused) {
      const a = Math.min(this.renameSelStart, this.renameSelEnd);
      const b = Math.max(this.renameSelStart, this.renameSelEnd);
      if (a !== b) {
        const x1 = textX + ctx.measureText(val.slice(0, a)).width;
        const x2 = textX + ctx.measureText(val.slice(0, b)).width;
        ctx.fillStyle = 'rgba(56, 189, 248, 0.34)';
        ctx.fillRect(x1, r.y + 5, Math.max(2, x2 - x1), r.h - 10);
      } else {
        const cx = textX + ctx.measureText(val.slice(0, this.renameSelEnd)).width;
        ctx.fillStyle = '#93c5fd';
        ctx.fillRect(cx, r.y + 6, 1.5, r.h - 12);
      }
    }

    ctx.fillStyle = val ? STUDIO_COLORS.text : STUDIO_COLORS.mutedText;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(val || 'New name...', textX, textY);
    ctx.restore();
  }

  private drawActionPill(
    ctx: CanvasRenderingContext2D,
    r: Rect,
    label: string,
    bg: string,
    fg: string
  ): void {
    drawRoundedRect(ctx, r.x, r.y, r.w, r.h, 8);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.font = `600 ${this.fontPx(12)}px ${UI_FONT_FAMILY}`;
    ctx.fillStyle = fg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, r.x + r.w * 0.5, r.y + r.h * 0.5);
  }

  disposeSurface(): void {
    window.removeEventListener('wheel', this.handleWindowWheel);
    this.blurRenameInput();
    this.canvasTexture.dispose();
  }
}

/**
 * Spatial Project Files browser (`FileManagerWindowCard`).
 *
 * Uses a single-draw-call `FileListSurface` so opening Project Files maintains
 * locked 72 FPS on standalone XR headsets with full click-to-open, drag-and-drop
 * with floating preview, inline rename, delete, and smooth scrolling.
 */
export class FileManagerWindowCard extends StudioWindowCard {
  private readonly store: ProjectFileStore;
  private readonly callbacks: FileManagerCallbacks;
  private readonly pathText: xb.UIText;
  private readonly upBtn: StudioButton;
  private readonly urlField: SpatialField;
  private readonly listSurface: FileListSurface;
  private readonly unsubscribe: () => void;

  private currentFolder = '';
  private importingUrl = false;
  private lastOpenedAssetId: string | null = null;
  private lastOpenedAssetMs = 0;
  private renamingTarget: {
    type: 'file' | 'folder';
    id: string;
    initialName: string;
  } | null = null;

  // Floating 3D drag-and-drop preview pill rendered slightly in front of the card
  // (mounted by SpatialEditorApp on the scene root because UICard only accepts UIElement children)
  readonly dragPreviewMesh: THREE.Mesh;
  private readonly dragPreviewCanvas: HTMLCanvasElement;
  private readonly dragPreviewCtx: CanvasRenderingContext2D | null;
  private readonly dragPreviewTex: THREE.CanvasTexture;
  private readonly dragPreviewGeo: THREE.PlaneGeometry;
  private readonly dragPreviewMat: THREE.MeshBasicMaterial;
  private lastPreviewKey = '';

  constructor(store: ProjectFileStore, callbacks: FileManagerCallbacks) {
    const upBtn = new StudioButton({
      icon: 'arrow_upward',
      iconOnly: true,
      compact: true,
      variant: 'secondary',
      ariaLabel: 'Go to parent folder',
      visible: false,
      onClick: () => {
        this.renamingTarget = null;
        this.currentFolder = getParentFolderPath(this.currentFolder);
        this.rebuildList(true);
      },
    });

    const pathText = new xb.UIText({
      text: '/',
      pointerEvents: 'none',
      style: {
        flexGrow: 1,
        flexBasis: 0,
        minWidth: 0,
        fontSize: 13,
        color: STUDIO_COLORS.secondaryText,
        whiteSpace: 'nowrap',
      },
    });

    const newFolderBtn = new StudioButton({
      label: 'Folder',
      icon: 'create_new_folder',
      variant: 'secondary',
      compact: true,
      style: {flexShrink: 0},
      onClick: () => {
        this.renamingTarget = null;
        const created = this.store.createFolder(this.currentFolder);
        this.setStatus(`Created folder /${created}`);
      },
    });

    const newFileBtn = new StudioButton({
      label: 'File',
      icon: 'note_add',
      variant: 'secondary',
      compact: true,
      style: {flexShrink: 0},
      onClick: () => {
        this.renamingTarget = null;
        const entry = this.store.createCodeFile(this.currentFolder);
        this.setStatus(`Created ${entry.name}`);
      },
    });

    const importBtn = new StudioButton({
      label: 'Import',
      icon: 'upload_file',
      variant: 'primary',
      compact: true,
      style: {flexShrink: 0},
      onClick: () => callbacks.onImportFromDevice(this.currentFolder),
    });

    const toolbar = new xb.UIPanel({
      style: {
        width: '100%',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        padding: 8,
        borderRadius: STUDIO_METRICS.sectionRadius,
        backgroundColor: STUDIO_COLORS.subSurface,
        flexShrink: 0,
      },
      children: [upBtn, pathText, newFolderBtn, newFileBtn, importBtn],
    });

    const urlField = new SpatialField({
      placeholder: 'Asset URL (.glb, .png, .js, GitHub link)...',
      ariaLabel: 'Import asset URL',
      flexGrow: 1,
      height: 30,
      onSubmit: () => void this.handleImportUrl(),
    });

    const pasteBtn = new StudioButton({
      icon: 'content_paste',
      iconOnly: true,
      compact: true,
      variant: 'secondary',
      ariaLabel: 'Paste asset or URL from clipboard',
      style: {flexShrink: 0},
      onClick: () => void callbacks.onImportFromClipboard(this.currentFolder),
    });

    const loadUrlBtn = new StudioButton({
      label: 'Load',
      icon: 'download',
      compact: true,
      variant: 'secondary',
      style: {flexShrink: 0},
      onClick: () => void this.handleImportUrl(),
    });

    const importUrlBar = new xb.UIPanel({
      style: {
        width: '100%',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        padding: 6,
        borderRadius: STUDIO_METRICS.sectionRadius,
        backgroundColor: STUDIO_COLORS.subSurface,
        flexShrink: 0,
      },
      children: [urlField, pasteBtn, loadUrlBtn],
    });

    const listSurface = new FileListSurface({
      onNavigateFolder: (folderPath) => {
        this.renamingTarget = null;
        this.currentFolder = folderPath;
        this.rebuildList(true);
      },
      onOpenFile: (file, anchorWorldPoint) => {
        const now = performance.now();
        if (file.kind === 'code') {
          this.callbacks.onOpenCodeFile(file, anchorWorldPoint);
          this.setStatus(`Opened ${file.name}.`);
        } else if (file.kind === 'model' || file.kind === 'image') {
          // Deduplicate double-click so double-clicking an asset spawns 1 copy
          if (
            this.lastOpenedAssetId === file.id &&
            now - this.lastOpenedAssetMs < 550
          ) {
            return;
          }
          this.lastOpenedAssetId = file.id;
          this.lastOpenedAssetMs = now;
          this.callbacks.onAddAssetToScene(file);
          this.setStatus(`Added ${file.name} into active scene.`);
        }
      },
      onBeginRename: (type, id, initialName) => {
        this.beginInlineRename(type, id, initialName);
      },
      onCommitRename: (nextName) => {
        this.commitInlineRename(nextName);
      },
      onCancelRename: () => {
        this.cancelInlineRename();
      },
      onDeleteFolder: (fullPath, name) => {
        this.store.deleteFolder(fullPath);
        this.setStatus(`Deleted folder ${name}.`);
      },
      onDeleteFile: (file) => {
        this.store.removeProjectFile(file.id);
        this.setStatus(`Removed ${file.name}.`);
      },
      onRayDragStart: (controller, item, onQuickClick) => {
        this.callbacks.onRowDragStart?.(controller, item, onQuickClick);
      },
      onRayDragEnd: (controller) => {
        this.callbacks.onRowDragEnd?.(controller);
      },
      onDirectDragMove: (item, worldPoint, target) => {
        this.updateWorldMatrix(true, false);
        if (Math.abs(this.matrixWorld.determinant()) < 1e-10) return;
        _invMat.copy(this.matrixWorld).invert();
        _localPt.copy(worldPoint).applyMatrix4(_invMat);
        this.updateDragPreview(
          item,
          _localPt.x,
          _localPt.y,
          target?.label ?? null
        );
        this.setStatus(
          target
            ? `Drop ${item.name} into ${target.label}`
            : `Moving ${item.name} - drop on a folder`
        );
      },
      onDirectDragEnd: (item, target) => {
        this.hideDragPreview();
        if (target) {
          this.completeDrop(item, target);
        } else {
          this.clearDropHighlights();
        }
      },
    });

    super({
      name: 'FileManagerWindowCard',
      icon: 'folder',
      title: 'Project Files',
      subtitle: 'Click row to open, drag row onto folder to move',
      size: {width: 0.62, height: 0.62},
      visible: false,
      closable: true,
      onClose: () => {
        this.listSurface.blurRenameInput();
        callbacks.onClose();
      },
      closeAriaLabel: 'Close project files window',
      body: [toolbar, importUrlBar, listSurface],
      footerText:
        'Tap row to open, drag onto folder to move. Use Import, URL, or drag-and-drop.',
    });

    this.store = store;
    this.callbacks = callbacks;
    this.pathText = pathText;
    this.upBtn = upBtn;
    this.urlField = urlField;
    this.listSurface = listSurface;

    this.position.set(-0.48, 1.38, -1.02);
    this.rotation.y = 0.2;

    this.dragPreviewCanvas = document.createElement('canvas');
    this.dragPreviewCanvas.width = DRAG_PREVIEW_W;
    this.dragPreviewCanvas.height = DRAG_PREVIEW_H;
    this.dragPreviewCtx = this.dragPreviewCanvas.getContext('2d');
    this.dragPreviewTex = new THREE.CanvasTexture(this.dragPreviewCanvas);
    this.dragPreviewTex.colorSpace = THREE.SRGBColorSpace;
    this.dragPreviewTex.generateMipmaps = false;
    this.dragPreviewTex.minFilter = THREE.LinearFilter;
    this.dragPreviewTex.magFilter = THREE.LinearFilter;

    this.dragPreviewGeo = new THREE.PlaneGeometry(0.32, 0.066);
    this.dragPreviewMat = new THREE.MeshBasicMaterial({
      map: this.dragPreviewTex,
      transparent: true,
      opacity: 0.98,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.dragPreviewMesh = new THREE.Mesh(
      this.dragPreviewGeo,
      this.dragPreviewMat
    );
    this.dragPreviewMesh.name = 'FileManagerDragPreview';
    this.dragPreviewMesh.visible = false;
    this.dragPreviewMesh.frustumCulled = false;
    this.dragPreviewMesh.renderOrder = 965;
    this.dragPreviewMesh.xb = {pointerEvents: 'none'};

    this.unsubscribe = this.store.subscribe(() => this.rebuildList(false));
    this.rebuildList(true);
  }

  get activeFolderPath(): string {
    return this.currentFolder;
  }

  getScrollTop(): number {
    return this.listSurface.getScrollTop();
  }

  setScrollTop(offset: number): void {
    this.listSurface.setScrollTop(offset);
  }

  private async handleImportUrl(): Promise<void> {
    if (this.importingUrl) return;
    const rawUrl = this.urlField.value.trim();
    if (!rawUrl) {
      this.setStatus('Enter an asset URL or tap Paste to import from clipboard.', true);
      return;
    }
    this.importingUrl = true;
    this.setStatus('Downloading asset from URL...');
    try {
      const entry = await this.store.importAssetFromUrl(
        rawUrl,
        this.currentFolder
      );
      this.urlField.value = '';
      this.setStatus(
        `Imported ${entry.name} (${formatFileSize(entry.size)}). Tap to open or place.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus(`URL import failed: ${msg}`, true);
    } finally {
      this.importingUrl = false;
    }
  }

  open(): void {
    this.rebuildList(false);
    this.visible = true;
  }

  /**
   * Opens the Project Files window directly beside the Main Studio Menu
   * (right next to the Files icon that opened it), angled comfortably toward the user.
   */
  openNear(anchorCard: THREE.Object3D): void {
    placeWindowNearAnchor(this, anchorCard, {
      side: 'right',
      gapM: 0.06,
      forwardPopM: 0.06,
      yOffsetM: 0.02,
    });
    this.open();
  }

  setRowDraggingVisual(item: FileDragItem, dragging: boolean): void {
    this.listSurface.setDraggingItemVisual(item, dragging);
  }

  updateDragPreview(
    item: FileDragItem,
    localX: number,
    localY: number,
    dropTargetLabel: string | null
  ): void {
    const key = `${item.type}|${item.name}|${dropTargetLabel ?? ''}`;
    if (key !== this.lastPreviewKey) {
      this.lastPreviewKey = key;
      this.drawDragPreview(item, dropTargetLabel);
    }
    this.updateWorldMatrix(true, false);
    _localPt.set(
      THREE.MathUtils.clamp(localX, -0.46, 0.46),
      THREE.MathUtils.clamp(localY, -0.46, 0.46),
      0.032
    );
    this.localToWorld(_localPt);
    this.getWorldQuaternion(_anchorQuat);
    this.dragPreviewMesh.position.copy(_localPt);
    this.dragPreviewMesh.quaternion.copy(_anchorQuat);
    this.dragPreviewMesh.visible = true;
  }

  hideDragPreview(): void {
    this.dragPreviewMesh.visible = false;
    this.lastPreviewKey = '';
  }

  findDropTargetForCardLocal(
    localX: number,
    localY: number,
    dragItem: FileDragItem
  ): FileDropTarget | null {
    this.updateWorldMatrix(true, false);
    _worldPt.set(localX, localY, 0).applyMatrix4(this.matrixWorld);
    return this.listSurface.findDropTargetForWorldPoint(_worldPt, dragItem);
  }

  findDropTargetForRay(
    ray: THREE.Ray,
    dragItem: FileDragItem
  ): FileDropTarget | null {
    return this.listSurface.findDropTargetForRay(ray, dragItem);
  }

  clearDropHighlights(): void {
    this.hideDragPreview();
    this.listSurface.setHighlightedDropPath(null);
  }

  completeDrop(item: FileDragItem, target: FileDropTarget): boolean {
    this.clearDropHighlights();
    if (item.type === 'file') {
      const moved = this.store.moveFileToFolder(
        item.id,
        target.targetFolderPath
      );
      if (moved) {
        this.setStatus(
          `Moved ${item.name} to /${target.targetFolderPath || ''}`
        );
      }
      return moved;
    }
    const moved = this.store.moveFolderToFolder(
      item.sourcePath,
      target.targetFolderPath
    );
    if (moved) {
      this.setStatus(
        `Moved folder ${item.name} to /${target.targetFolderPath || ''}`
      );
    }
    return moved;
  }

  private drawDragPreview(
    item: FileDragItem,
    dropTargetLabel: string | null
  ): void {
    const ctx = this.dragPreviewCtx;
    if (!ctx) return;
    ctx.clearRect(0, 0, DRAG_PREVIEW_W, DRAG_PREVIEW_H);

    const hasDrop = Boolean(dropTargetLabel);
    drawRoundedRect(ctx, 4, 4, DRAG_PREVIEW_W - 8, DRAG_PREVIEW_H - 8, 20);
    ctx.fillStyle = hasDrop
      ? 'rgba(30, 58, 138, 0.94)'
      : 'rgba(20, 24, 34, 0.94)';
    ctx.fill();
    ctx.strokeStyle = hasDrop ? '#60a5fa' : 'rgba(255, 255, 255, 0.34)';
    ctx.lineWidth = 3;
    ctx.stroke();

    drawRoundedRect(ctx, 18, 22, 44, 44, 10);
    ctx.fillStyle = item.type === 'folder' ? '#fbbf24' : '#60a5fa';
    ctx.fill();

    ctx.fillStyle = '#0f172a';
    ctx.font = '700 20px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(item.type === 'folder' ? 'DIR' : 'JS', 40, 45);

    const safeName =
      item.name.length > 24 ? `${item.name.slice(0, 22)}..` : item.name;
    ctx.fillStyle = '#f8fafc';
    ctx.font = '700 24px sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(safeName, 76, hasDrop ? 31 : 45);

    if (dropTargetLabel) {
      const targetTxt =
        dropTargetLabel.length > 26
          ? `Drop in ${dropTargetLabel.slice(0, 24)}..`
          : `Drop in ${dropTargetLabel}`;
      ctx.fillStyle = '#93c5fd';
      ctx.font = '600 18px sans-serif';
      ctx.fillText(targetTxt, 76, 61);
    }

    this.dragPreviewTex.needsUpdate = true;
  }

  private beginInlineRename(
    type: 'file' | 'folder',
    id: string,
    initialName: string
  ): void {
    this.renamingTarget = {type, id, initialName};
    this.rebuildList(false);
  }

  private commitInlineRename(nextName: string): void {
    const target = this.renamingTarget;
    if (!target) return;
    this.renamingTarget = null;
    const trimmed = nextName.trim();
    if (!trimmed || trimmed === target.initialName) {
      this.rebuildList(false);
      return;
    }

    if (target.type === 'file') {
      const ok = this.store.renameFile(target.id, trimmed);
      this.setStatus(
        ok ? `Renamed to ${trimmed}` : `Could not rename to ${trimmed}`,
        !ok
      );
    } else {
      const nextPath = this.store.renameFolder(target.id, trimmed);
      this.setStatus(
        nextPath
          ? `Renamed folder to /${nextPath}`
          : `Could not rename folder to ${trimmed}`,
        !nextPath
      );
    }
    this.rebuildList(false);
  }

  private cancelInlineRename(): void {
    if (!this.renamingTarget) return;
    this.renamingTarget = null;
    this.rebuildList(false);
  }

  private rebuildList(resetScroll = false): void {
    this.pathText.text = this.currentFolder ? `/${this.currentFolder}` : '/';
    this.upBtn.visible = this.currentFolder.length > 0;

    const rows: FileListRowModel[] = [];

    if (this.currentFolder) {
      const parentPath = getParentFolderPath(this.currentFolder);
      rows.push({
        kind: 'parent',
        key: `parent:${parentPath}`,
        title: `.. (Up to /${parentPath})`,
        parentTargetPath: parentPath,
        draggable: false,
        dropFolderPath: parentPath,
        dropLabel: parentPath ? `/${parentPath}` : '/',
        renamable: false,
        deletable: false,
        rowRect: {x: 0, y: 0, w: 0, h: 0},
        bodyRect: {x: 0, y: 0, w: 0, h: 0},
      });
    }

    const folders = this.store.getFoldersIn(this.currentFolder);
    for (const folder of folders) {
      const dragItem: FileDragItem = {
        type: 'folder',
        id: folder.fullPath,
        name: folder.name,
        sourcePath: folder.fullPath,
      };
      rows.push({
        kind: 'folder',
        key: `folder:${folder.fullPath}`,
        title: folder.name,
        folderFullPath: folder.fullPath,
        draggable: true,
        dragItem,
        dropFolderPath: folder.fullPath,
        dropLabel: `/${folder.fullPath}`,
        renamable: true,
        deletable: true,
        rowRect: {x: 0, y: 0, w: 0, h: 0},
        bodyRect: {x: 0, y: 0, w: 0, h: 0},
      });
    }

    const files = this.store.getFilesIn(this.currentFolder);
    for (const file of files) {
      const dragItem: FileDragItem | undefined = file.isMain
        ? undefined
        : {
            type: 'file',
            id: file.id,
            name: file.name,
            sourcePath: file.folderPath,
          };
      rows.push({
        kind: 'file',
        key: `file:${file.id}`,
        title: file.isMain ? `${file.name} (main)` : file.name,
        subtitle: file.isMain
          ? `MAIN - Shown in Studio editor (${formatFileSize(file.size)})`
          : `${file.kind.toUpperCase()} - ${formatFileSize(file.size)}`,
        file,
        isMain: file.isMain,
        fileKind: file.kind,
        draggable: !file.isMain,
        dragItem,
        renamable: true,
        deletable: !file.isMain,
        rowRect: {x: 0, y: 0, w: 0, h: 0},
        bodyRect: {x: 0, y: 0, w: 0, h: 0},
      });
    }

    if (rows.length === 0) {
      rows.push({
        kind: 'empty',
        key: 'empty',
        title:
          'Folder is empty. Create a file/folder, tap Import, or load an asset URL.',
        draggable: false,
        renamable: false,
        deletable: false,
        rowRect: {x: 0, y: 0, w: 0, h: 0},
        bodyRect: {x: 0, y: 0, w: 0, h: 0},
      });
    }

    const renamingKey = this.renamingTarget
      ? `${this.renamingTarget.type}:${this.renamingTarget.id}`
      : null;
    this.listSurface.setRows(
      rows,
      renamingKey,
      this.renamingTarget?.initialName ?? null,
      resetScroll
    );
  }

  setTextScale(scale: number): void {
    this.applyTextScale(scale);
    this.listSurface.setTextScale(scale);
  }

  dispose(): void {
    this.urlField.dispose();
    this.listSurface.disposeSurface();
    this.dragPreviewTex.dispose();
    this.dragPreviewGeo.dispose();
    this.dragPreviewMat.dispose();
    this.unsubscribe();
  }
}
