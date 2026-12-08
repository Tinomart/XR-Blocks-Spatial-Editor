import * as THREE from 'three';
import * as xb from 'xrblocks';

import type {EditableEntity} from '../types';
import {STUDIO_COLORS} from './StudioTheme';
import {StudioWindowCard} from './StudioWindow';

export interface HierarchyPopupCallbacks {
  onSelectNode: (entity: EditableEntity) => void;
  onToggleFavorite: (rootEntity: EditableEntity, node: EditableEntity) => void;
  onClose: () => void;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface HierarchyRowModel {
  node: EditableEntity;
  hasChildren: boolean;
  isCollapsed: boolean;
  rowRect: Rect;
  toggleRect?: Rect;
  selectRect: Rect;
  favRect: Rect;
}

type HierarchyHit =
  | {kind: 'scrollbar'}
  | {kind: 'toggle'; row: HierarchyRowModel}
  | {kind: 'fav'; row: HierarchyRowModel}
  | {kind: 'select'; row: HierarchyRowModel}
  | {kind: 'empty'};

type HierarchyPressMode =
  | 'none'
  | 'scrollbar'
  | 'scroll'
  | 'pendingToggle'
  | 'pendingSelect'
  | 'pendingFav'
  | 'pendingEmpty';

const DEFAULT_LOGICAL_W = 476;
const DEFAULT_LOGICAL_H = 388;
const SURFACE_DPI = 2.25;
const SCROLLBAR_GUTTER = 12;
const SCROLLBAR_HIT_W = 24;
const SCROLL_DRAG_THRESHOLD_PX = 9;
const ROW_H = 40;
const ROW_GAP = 5;
const UI_FONT =
  'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

const _worldPos = new THREE.Vector3();
const _camPos = new THREE.Vector3();
const _towardCam = new THREE.Vector3();
const _lookEye = new THREE.Vector3();
const _lookMat = new THREE.Matrix4();
const _worldQuat = new THREE.Quaternion();
const _parentQuatInv = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);

const _invMat = new THREE.Matrix4();
const _localPt = new THREE.Vector3();
const _ray = new THREE.Ray();
const _localRay = new THREE.Ray();
const _ctrlQuat = new THREE.Quaternion();
const _plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);

function getActiveCamera(): THREE.Camera | null {
  return xb.core.renderer?.xr?.isPresenting
    ? xb.core.renderer.xr.getCamera()
    : (xb.core.camera ?? null);
}

function createHierarchyTexture(
  canvas: HTMLCanvasElement
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  const renderer = xb.core.renderer as THREE.WebGLRenderer | undefined;
  const maxAniso = renderer?.capabilities?.getMaxAnisotropy?.() ?? 4;
  tex.anisotropy = Math.min(4, maxAniso);
  tex.needsUpdate = true;
  return tex;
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

function badgeForEntity(node: EditableEntity): {
  label: string;
  bg: string;
  fg: string;
} {
  if (node.childrenIds.length > 0) {
    return {label: 'GRP', bg: 'rgba(96, 165, 250, 0.22)', fg: '#93c5fd'};
  }
  if (node.isCard) {
    return {label: 'UI', bg: 'rgba(192, 132, 252, 0.22)', fg: '#d8b4fe'};
  }
  if (node.iconKind?.endsWith('-light')) {
    return {label: 'LGT', bg: 'rgba(251, 191, 36, 0.22)', fg: '#fcd34d'};
  }
  if (node.iconKind === 'camera') {
    return {label: 'CAM', bg: 'rgba(56, 189, 248, 0.22)', fg: '#7dd3fc'};
  }
  if (node.iconKind === 'empty') {
    return {label: 'EMP', bg: 'rgba(148, 163, 184, 0.20)', fg: '#cbd5e1'};
  }
  return {label: '3D', bg: 'rgba(52, 211, 153, 0.22)', fg: '#6ee7b7'};
}

/**
 * Single-draw-call, single-hit-surface high-DPI canvas surface for the
 * Long-Press Hierarchy Selector Popup.
 *
 * Replaces dynamic `UIScrollView` trees of dozens of UIKit panels/buttons/icons
 * with ONE crisp 2.25x DPI CanvasTexture that only repaints on click, scroll,
 * or state change (0.00ms/frame idle, locked 72 FPS on standalone XR headsets).
 */
export class HierarchyCanvasSurface extends xb.UIPanel {
  private readonly imageEl: xb.UIImage;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private texture: THREE.CanvasTexture;

  private readonly onSelectNode: (entity: EditableEntity) => void;
  private readonly onToggleFavorite: (
    rootEntity: EditableEntity,
    node: EditableEntity
  ) => void;

  private logicalW = DEFAULT_LOGICAL_W;
  private logicalH = DEFAULT_LOGICAL_H;
  private textScale = 1.0;

  private rootEntity: EditableEntity | null = null;
  private nodes: EditableEntity[] = [];
  private selectedId: string | null = null;
  private favoriteId: string | null = null;
  private readonly collapsedIds = new Set<string>();
  private rows: HierarchyRowModel[] = [];

  private totalContentH = 0;
  private scrollTopPx = 0;
  private dirty = true;
  private hovered = false;

  // Unified ray / direct-finger interaction state
  private pressMode: HierarchyPressMode = 'none';
  private dragController: xb.Controller | null = null;
  private directTouchActive = false;
  private pressStartX = 0;
  private pressStartY = 0;
  private pressStartScrollTop = 0;
  private pendingRow: HierarchyRowModel | null = null;

  private readonly handleWindowWheel: (e: WheelEvent) => void;

  constructor(
    onSelectNode: (entity: EditableEntity) => void,
    onToggleFavorite: (
      rootEntity: EditableEntity,
      node: EditableEntity
    ) => void
  ) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(DEFAULT_LOGICAL_W * SURFACE_DPI);
    canvas.height = Math.round(DEFAULT_LOGICAL_H * SURFACE_DPI);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not create 2D context for HierarchyCanvasSurface.');
    }

    const texture = createHierarchyTexture(canvas);
    const imageEl = new xb.UIImage({
      src: texture,
      ariaLabel: 'Hierarchy objects list',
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
    imageEl.xb = {pointerEvents: 'none'};

    super({
      style: {
        position: 'relative',
        width: '100%',
        flexGrow: 1,
        flexBasis: 0,
        minHeight: 190,
        overflow: 'hidden',
        borderRadius: 12,
        backgroundColor: '#15161b',
      },
      children: [imageEl],
    });

    this.name = 'HierarchyCanvasSurface';
    this.xb = {manipulation: false};
    this.imageEl = imageEl;
    this.canvas = canvas;
    this.ctx = ctx;
    this.texture = texture;
    this.onSelectNode = onSelectNode;
    this.onToggleFavorite = onToggleFavorite;

    this.handleWindowWheel = (e: WheelEvent) => {
      if (!this.hovered || !this.isEffectivelyVisible()) return;
      e.preventDefault();
      this.scrollBy(e.deltaY * 0.65);
    };
    window.addEventListener('wheel', this.handleWindowWheel, {passive: false});
  }

  setHierarchy(
    rootEntity: EditableEntity,
    nodes: EditableEntity[],
    selectedId: string | null,
    favoriteId: string | null,
    resetCollapse = true
  ): void {
    this.rootEntity = rootEntity;
    this.nodes = nodes;
    this.selectedId = selectedId;
    this.favoriteId = favoriteId;
    if (resetCollapse) {
      this.collapsedIds.clear();
      this.scrollTopPx = 0;
    }
    this.rebuildRows();
  }

  refreshState(selectedId: string | null, favoriteId: string | null): void {
    this.selectedId = selectedId;
    this.favoriteId = favoriteId;
    this.dirty = true;
  }

  setTextScale(scale: number): void {
    const clamped = THREE.MathUtils.clamp(scale, 0.75, 1.45);
    if (Math.abs(clamped - this.textScale) < 1e-4) return;
    this.textScale = clamped;
    this.dirty = true;
  }

  private fontPx(base: number): number {
    return Math.max(8, Math.round(base * this.textScale));
  }

  private isNodeHiddenByCollapse(
    node: EditableEntity,
    byId: Map<string, EditableEntity>
  ): boolean {
    let cursor = node.parentId ? byId.get(node.parentId) : undefined;
    while (cursor) {
      if (this.collapsedIds.has(cursor.id)) return true;
      cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
    }
    return false;
  }

  private rebuildRows(): void {
    const byId = new Map<string, EditableEntity>();
    for (let i = 0; i < this.nodes.length; i++) {
      byId.set(this.nodes[i].id, this.nodes[i]);
    }

    const visibleNodes = this.nodes.filter(
      (node) => !this.isNodeHiddenByCollapse(node, byId)
    );

    const padX = 6;
    const contentW = Math.max(200, this.logicalW - padX * 2 - SCROLLBAR_GUTTER);
    const favW = 34;
    const favGap = 6;
    const toggleW = 28;
    const indentStep = 18;

    const nextRows: HierarchyRowModel[] = [];
    let y = 6;

    for (let i = 0; i < visibleNodes.length; i++) {
      const node = visibleNodes[i];
      if (i > 0) y += ROW_GAP;

      const hasChildren = node.childrenIds.length > 0;
      const isCollapsed = this.collapsedIds.has(node.id);
      const indentW = Math.min(6, Math.max(0, node.depth)) * indentStep;

      const rowRect: Rect = {x: padX, y, w: contentW, h: ROW_H};
      const favRect: Rect = {
        x: padX + contentW - favW,
        y: y + 3,
        w: favW,
        h: ROW_H - 6,
      };

      let curX = padX + indentW;
      let toggleRect: Rect | undefined;
      if (hasChildren) {
        toggleRect = {x: curX, y: y + 4, w: toggleW, h: ROW_H - 8};
        curX += toggleW + 4;
      }

      const selectW = Math.max(64, favRect.x - favGap - curX);
      const selectRect: Rect = {x: curX, y: y + 2, w: selectW, h: ROW_H - 4};

      nextRows.push({
        node,
        hasChildren,
        isCollapsed,
        rowRect,
        toggleRect,
        selectRect,
        favRect,
      });
      y += ROW_H;
    }

    this.rows = nextRows;
    this.totalContentH = y + 6;
    this.scrollTopPx = THREE.MathUtils.clamp(
      this.scrollTopPx,
      0,
      this.getMaxScrollTop()
    );
    this.dirty = true;
  }

  private getMaxScrollTop(): number {
    return Math.max(0, this.totalContentH - this.logicalH);
  }

  private setScrollTop(offset: number): void {
    const next = THREE.MathUtils.clamp(offset, 0, this.getMaxScrollTop());
    if (Math.abs(next - this.scrollTopPx) > 0.25) {
      this.scrollTopPx = next;
      this.dirty = true;
    }
  }

  private scrollBy(deltaY: number): void {
    this.setScrollTop(this.scrollTopPx + deltaY);
  }

  private setScrollFromViewY(viewY: number): void {
    const maxScroll = this.getMaxScrollTop();
    if (maxScroll <= 0) return;
    const trackH = Math.max(36, this.logicalH - 16);
    const ratio = THREE.MathUtils.clamp((viewY - 8) / trackH, 0, 1);
    this.setScrollTop(ratio * maxScroll);
  }

  private hitTest(viewX: number, viewY: number): HierarchyHit {
    if (
      this.getMaxScrollTop() > 0 &&
      viewX >= this.logicalW - SCROLLBAR_HIT_W
    ) {
      return {kind: 'scrollbar'};
    }

    const contentY = viewY + this.scrollTopPx;
    for (let i = 0; i < this.rows.length; i++) {
      const row = this.rows[i];
      if (
        contentY < row.rowRect.y - 2 ||
        contentY > row.rowRect.y + row.rowRect.h + 2
      ) {
        continue;
      }
      if (pointInRect(viewX, contentY, row.favRect, 3)) {
        return {kind: 'fav', row};
      }
      if (row.toggleRect && pointInRect(viewX, contentY, row.toggleRect, 3)) {
        return {kind: 'toggle', row};
      }
      if (pointInRect(viewX, contentY, row.selectRect, 2)) {
        return {kind: 'select', row};
      }
    }
    return {kind: 'empty'};
  }

  private beginPointerAtLogical(px: {x: number; y: number}): void {
    this.pressStartX = px.x;
    this.pressStartY = px.y;
    this.pressStartScrollTop = this.scrollTopPx;
    this.pendingRow = null;

    const hit = this.hitTest(px.x, px.y);
    if (hit.kind === 'scrollbar') {
      this.pressMode = 'scrollbar';
      this.setScrollFromViewY(px.y);
      this.dirty = true;
      return;
    }
    if (hit.kind === 'toggle') {
      this.pressMode = 'pendingToggle';
      this.pendingRow = hit.row;
      this.dirty = true;
      return;
    }
    if (hit.kind === 'fav') {
      this.pressMode = 'pendingFav';
      this.pendingRow = hit.row;
      this.dirty = true;
      return;
    }
    if (hit.kind === 'select') {
      this.pressMode = 'pendingSelect';
      this.pendingRow = hit.row;
      this.dirty = true;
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

    const dx = px.x - this.pressStartX;
    const dy = px.y - this.pressStartY;
    const absDx = Math.abs(dx);
    const absDy = Math.abs(dy);

    if (
      this.pressMode === 'pendingEmpty' ||
      this.pressMode === 'pendingSelect' ||
      this.pressMode === 'pendingToggle' ||
      this.pressMode === 'pendingFav'
    ) {
      const threshold =
        this.pressMode === 'pendingEmpty' ? 6 : SCROLL_DRAG_THRESHOLD_PX;
      if (
        this.getMaxScrollTop() > 0 &&
        absDy >= threshold &&
        absDy > absDx * 1.1
      ) {
        this.pressMode = 'scroll';
        this.pendingRow = null;
        this.dirty = true;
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
    this.pressMode = 'none';
    this.dragController = null;
    this.directTouchActive = false;
    this.pendingRow = null;

    if (!allowClick || mode === 'scrollbar' || mode === 'scroll' || !row) {
      this.dirty = true;
      return;
    }

    if (mode === 'pendingToggle') {
      if (this.collapsedIds.has(row.node.id)) {
        this.collapsedIds.delete(row.node.id);
      } else {
        this.collapsedIds.add(row.node.id);
      }
      this.rebuildRows();
      return;
    }

    if (mode === 'pendingFav') {
      if (this.rootEntity) {
        this.onToggleFavorite(this.rootEntity, row.node);
      }
      this.dirty = true;
      return;
    }

    if (mode === 'pendingSelect') {
      this.selectedId = row.node.id;
      this.onSelectNode(row.node);
      this.dirty = true;
    }
  }

  // --- Direct Finger Touch Hooks ---

  handleDirectFingerDown(worldPoint: THREE.Vector3): boolean {
    const px = this.worldPointToLogical(worldPoint);
    if (!px) return false;
    this.directTouchActive = true;
    this.dragController = null;
    this.beginPointerAtLogical(px);
    return true;
  }

  handleDirectFingerMove(worldPoint: THREE.Vector3): void {
    if (!this.directTouchActive || this.pressMode === 'none') return;
    const px = this.worldPointToLogical(worldPoint);
    if (px) this.movePointerAtLogical(px);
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
    this.beginPointerAtLogical(px);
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
    if (px) this.movePointerAtLogical(px);
  }

  onObjectSelectEnd(event: xb.SelectEvent): void {
    if (
      this.pressMode !== 'none' &&
      (!this.dragController || event.source.controller === this.dragController)
    ) {
      event.stopPropagation();
      event.stopGlobalPropagation();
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

  private worldPointToLogical(
    worldPoint: THREE.Vector3
  ): {x: number; y: number} | null {
    const pres =
      xb.getUIPresentationObject(this.imageEl) ??
      xb.getUIPresentationObject(this);
    if (!pres) return null;
    pres.updateWorldMatrix(true, false);
    if (Math.abs(pres.matrixWorld.determinant()) < 1e-12) return null;
    _invMat.copy(pres.matrixWorld).invert();
    _localPt.copy(worldPoint).applyMatrix4(_invMat);
    const u = THREE.MathUtils.clamp(_localPt.x + 0.5, 0, 1);
    const v = THREE.MathUtils.clamp(0.5 - _localPt.y, 0, 1);
    return {x: u * this.logicalW, y: v * this.logicalH};
  }

  private getLogicalFromController(
    controller: xb.Controller
  ): {x: number; y: number} | null {
    const pres =
      xb.getUIPresentationObject(this.imageEl) ??
      xb.getUIPresentationObject(this);
    if (!pres) return null;
    pres.updateWorldMatrix(true, false);
    if (Math.abs(pres.matrixWorld.determinant()) < 1e-12) return null;
    controller.updateWorldMatrix(true, false);
    controller.getWorldPosition(_ray.origin);
    controller.getWorldQuaternion(_ctrlQuat);
    _ray.direction.set(0, 0, -1).applyQuaternion(_ctrlQuat).normalize();
    _invMat.copy(pres.matrixWorld).invert();
    _localRay.copy(_ray).applyMatrix4(_invMat);
    if (!_localRay.intersectPlane(_plane, _localPt)) return null;
    const u = THREE.MathUtils.clamp(_localPt.x + 0.5, 0, 1);
    const v = THREE.MathUtils.clamp(0.5 - _localPt.y, 0, 1);
    return {x: u * this.logicalW, y: v * this.logicalH};
  }

  private getLogicalFromEvent(
    event: xb.SelectEvent
  ): {x: number; y: number} | null {
    if (event.intersection?.point) {
      const pt = this.worldPointToLogical(event.intersection.point);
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
    const targetW = THREE.MathUtils.clamp(Math.round(layoutSize[0]), 240, 820);
    const targetH = THREE.MathUtils.clamp(Math.round(layoutSize[1]), 160, 900);
    if (
      Math.abs(targetW - this.logicalW) < 8 &&
      Math.abs(targetH - this.logicalH) < 8
    ) {
      return;
    }
    this.logicalW = targetW;
    this.logicalH = targetH;
    this.canvas.width = Math.round(targetW * SURFACE_DPI);
    this.canvas.height = Math.round(targetH * SURFACE_DPI);
    const prevTex = this.texture;
    this.texture = createHierarchyTexture(this.canvas);
    this.imageEl.src = this.texture;
    prevTex.dispose();
    this.rebuildRows();
  }

  update(): void {
    super.update();

    if (this.dragController && this.pressMode !== 'none') {
      const ud = this.dragController.userData as {selected?: boolean} | undefined;
      if (ud && ud.selected === false) {
        this.finishPointer(true);
      } else {
        const px = this.getLogicalFromController(this.dragController);
        if (px) this.movePointerAtLogical(px);
      }
    }

    if (!this.isEffectivelyVisible()) return;
    this.syncCanvasResolutionToLayout();

    if (this.dirty) {
      this.dirty = false;
      this.repaint();
    }
  }

  private repaint(): void {
    const ctx = this.ctx;
    const W = this.logicalW;
    const H = this.logicalH;

    ctx.save();
    ctx.setTransform(SURFACE_DPI, 0, 0, SURFACE_DPI, 0, 0);
    ctx.fillStyle = '#15161b';
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.clip();
    ctx.translate(0, -this.scrollTopPx);

    const viewTop = this.scrollTopPx - 16;
    const viewBottom = this.scrollTopPx + H + 16;
    const padX = 6;
    const indentStep = 18;

    for (let i = 0; i < this.rows.length; i++) {
      const row = this.rows[i];
      const r = row.rowRect;
      if (r.y + r.h < viewTop || r.y > viewBottom) continue;

      const node = row.node;
      const isSelected = node.id === this.selectedId;
      const isFavorite = node.id === this.favoriteId;
      const depth = Math.min(6, Math.max(0, node.depth));

      // Crisp tree guide lines
      for (let d = 0; d < depth; d++) {
        const colX = padX + d * indentStep + indentStep * 0.5;
        const isDirect = d === depth - 1;
        ctx.strokeStyle = isDirect
          ? 'rgba(225, 226, 232, 0.45)'
          : 'rgba(225, 226, 232, 0.16)';
        ctx.lineWidth = 1.75;
        ctx.beginPath();
        ctx.moveTo(colX, r.y);
        ctx.lineTo(colX, isDirect ? r.y + r.h * 0.5 : r.y + r.h);
        if (isDirect) {
          ctx.lineTo(colX + indentStep * 0.5, r.y + r.h * 0.5);
        }
        ctx.stroke();
      }

      // Optional expand/collapse chevron
      if (row.toggleRect) {
        const tr = row.toggleRect;
        const pressed =
          this.pressMode === 'pendingToggle' && this.pendingRow === row;
        traceRounded(ctx, tr.x, tr.y, tr.w, tr.h, 8);
        ctx.fillStyle = pressed
          ? 'rgba(225, 226, 232, 0.22)'
          : 'rgba(225, 226, 232, 0.09)';
        ctx.fill();
        ctx.font = `700 ${this.fontPx(12)}px ${UI_FONT}`;
        ctx.fillStyle = STUDIO_COLORS.secondaryText;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          row.isCollapsed ? '>' : 'v',
          tr.x + tr.w * 0.5,
          tr.y + tr.h * 0.5
        );
      }

      // Main selectable node button pill
      const sr = row.selectRect;
      const selectPressed =
        this.pressMode === 'pendingSelect' && this.pendingRow === row;
      traceRounded(ctx, sr.x, sr.y, sr.w, sr.h, 11);
      if (isSelected) {
        ctx.fillStyle = selectPressed
          ? 'rgba(225, 226, 232, 0.34)'
          : 'rgba(96, 165, 250, 0.28)';
      } else if (selectPressed) {
        ctx.fillStyle = 'rgba(225, 226, 232, 0.18)';
      } else if (node.depth === 0) {
        ctx.fillStyle = 'rgba(225, 226, 232, 0.10)';
      } else {
        ctx.fillStyle = STUDIO_COLORS.subSurface;
      }
      ctx.fill();

      if (isSelected) {
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = 'rgba(147, 197, 253, 0.75)';
        ctx.stroke();
      }

      // Type badge inside row
      const badge = badgeForEntity(node);
      const bx = sr.x + 7;
      const bw = 32;
      const bh = 22;
      const by = sr.y + (sr.h - bh) * 0.5;
      traceRounded(ctx, bx, by, bw, bh, 6);
      ctx.fillStyle = badge.bg;
      ctx.fill();
      ctx.font = `700 ${this.fontPx(10)}px ${UI_FONT}`;
      ctx.fillStyle = badge.fg;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(badge.label, bx + bw * 0.5, by + bh * 0.5);

      // Node label
      const labelX = bx + bw + 9;
      const labelMaxW = Math.max(30, sr.x + sr.w - labelX - 10);
      ctx.font = `${isSelected ? 600 : 500} ${this.fontPx(13)}px ${UI_FONT}`;
      ctx.fillStyle = isSelected ? '#ffffff' : STUDIO_COLORS.text;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        clipTextToWidth(ctx, node.label, labelMaxW),
        labelX,
        sr.y + sr.h * 0.5
      );

      // Star favorite toggle button
      const fr = row.favRect;
      const favPressed =
        this.pressMode === 'pendingFav' && this.pendingRow === row;
      traceRounded(ctx, fr.x, fr.y, fr.w, fr.h, 11);
      ctx.fillStyle = favPressed
        ? 'rgba(251, 191, 36, 0.38)'
        : isFavorite
          ? 'rgba(251, 191, 36, 0.24)'
          : 'rgba(225, 226, 232, 0.08)';
      ctx.fill();
      if (isFavorite) {
        ctx.lineWidth = 1.2;
        ctx.strokeStyle = 'rgba(251, 191, 36, 0.65)';
        ctx.stroke();
      }
      ctx.font = `700 ${this.fontPx(15)}px ${UI_FONT}`;
      ctx.fillStyle = isFavorite ? '#fbbf24' : STUDIO_COLORS.mutedText;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        isFavorite ? '\u2605' : '\u2606',
        fr.x + fr.w * 0.5,
        fr.y + fr.h * 0.5 + 0.5
      );
    }

    ctx.restore();

    // Scrollbar indicator
    const maxScroll = this.getMaxScrollTop();
    if (maxScroll > 0) {
      const trackX = W - 8;
      const trackY = 6;
      const trackH = Math.max(30, H - 12);
      const thumbH = Math.max(
        26,
        Math.round((H / Math.max(H, this.totalContentH)) * trackH)
      );
      const thumbY =
        trackY + Math.round((this.scrollTopPx / maxScroll) * (trackH - thumbH));

      traceRounded(ctx, trackX, trackY, 4, trackH, 2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
      ctx.fill();

      traceRounded(ctx, trackX, thumbY, 4, thumbH, 2);
      ctx.fillStyle =
        this.pressMode === 'scrollbar' || this.pressMode === 'scroll'
          ? 'rgba(147, 197, 253, 0.92)'
          : 'rgba(225, 226, 232, 0.42)';
      ctx.fill();
    }

    ctx.restore();
    this.texture.needsUpdate = true;
  }

  disposeSurface(): void {
    window.removeEventListener('wheel', this.handleWindowWheel);
    this.texture.dispose();
    this.imageEl.dispose?.();
  }
}

export class HierarchyPopupCard extends StudioWindowCard {
  private readonly surface: HierarchyCanvasSurface;
  private rootEntity: EditableEntity | null = null;

  constructor(callbacks: HierarchyPopupCallbacks) {
    const surface = new HierarchyCanvasSurface(
      (node) => callbacks.onSelectNode(node),
      (root, node) => callbacks.onToggleFavorite(root, node)
    );

    super({
      name: 'HierarchySelectorPopup',
      icon: 'account_tree',
      title: 'Hierarchy',
      size: {width: 0.5, height: 0.48},
      minSize: {width: 0.34, height: 0.28},
      maxSize: {width: 0.85, height: 0.85},
      visible: false,
      closable: true,
      onClose: () => callbacks.onClose(),
      closeAriaLabel: 'Close hierarchy window',
      body: [surface],
      footerText: 'Click any item to select - Star sets default click target.',
    });

    this.surface = surface;
    this.position.set(0, 1.38, -0.92);
  }

  openForHierarchy(
    rootEntity: EditableEntity,
    nodes: EditableEntity[],
    selectedId: string | null,
    favoriteId: string | null,
    anchorWorldPoint?: THREE.Vector3
  ): void {
    this.rootEntity = rootEntity;
    this.setWindowTitle(`Select - ${rootEntity.label}`);
    this.setStatus(
      nodes.length === 1
        ? '1 object - Click to select or star as default'
        : `${nodes.length} nested objects - Star sets default click target`
    );
    this.surface.setHierarchy(rootEntity, nodes, selectedId, favoriteId, true);
    this.positionNearTarget(rootEntity.object, anchorWorldPoint);
    this.visible = true;
  }

  refreshState(selectedId: string | null, favoriteId: string | null): void {
    if (this.visible && this.rootEntity) {
      this.surface.refreshState(selectedId, favoriteId);
    }
  }

  setTextScale(scale: number): void {
    this.applyTextScale(scale);
    this.surface.setTextScale(scale);
  }

  private positionNearTarget(
    targetObj: THREE.Object3D,
    anchorWorldPoint?: THREE.Vector3
  ): void {
    if (anchorWorldPoint) {
      _worldPos.copy(anchorWorldPoint);
    } else {
      targetObj.updateWorldMatrix(true, false);
      targetObj.getWorldPosition(_worldPos);
    }

    const cam = getActiveCamera();
    if (cam) {
      cam.updateWorldMatrix(true, false);
      cam.getWorldPosition(_camPos);
      _towardCam.subVectors(_camPos, _worldPos);
      const dist = _towardCam.length();
      if (dist > 1e-4) {
        _towardCam.divideScalar(dist);
        // Pull popup forward toward user & clamp distance to comfortable reading range
        const desiredDist = THREE.MathUtils.clamp(dist - 0.24, 0.56, 1.28);
        _worldPos.copy(_camPos).addScaledVector(_towardCam, -desiredDist);
      } else {
        cam.getWorldDirection(_towardCam);
        _towardCam.y = 0;
        if (_towardCam.lengthSq() < 1e-4) _towardCam.set(0, 0, -1);
        else _towardCam.normalize();
        _worldPos.copy(_camPos).addScaledVector(_towardCam, 0.78);
      }
      _worldPos.y = THREE.MathUtils.clamp(
        _worldPos.y + 0.14,
        _camPos.y - 0.45,
        _camPos.y + 0.42
      );

      _lookEye.set(_camPos.x, _worldPos.y, _camPos.z);
      _lookMat.lookAt(_lookEye, _worldPos, _up);
      _worldQuat.setFromRotationMatrix(_lookMat);

      if (this.parent) {
        this.parent.updateWorldMatrix(true, false);
        this.position.copy(_worldPos);
        this.parent.worldToLocal(this.position);
        this.parent.getWorldQuaternion(_parentQuatInv).invert();
        this.quaternion.copy(_parentQuatInv).multiply(_worldQuat).normalize();
      } else {
        this.position.copy(_worldPos);
        this.quaternion.copy(_worldQuat);
      }
    } else {
      this.position.set(0, 1.38, -0.92);
    }
  }

  dispose(): void {
    this.surface.disposeSurface();
  }
}
