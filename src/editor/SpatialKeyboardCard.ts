import * as THREE from 'three';
import * as xb from 'xrblocks';

import {StudioButton, StudioWindowCard} from './StudioWindow';
import {textInputBridge} from './TextInputBridge';

export interface SpatialKeyboardCallbacks {
  onConnectPhone?: (triggerButton: StudioButton) => void;
}

interface CharKeyDef {
  normal: string;
  shift: string;
  isLetter?: boolean;
}

type KeyAction =
  | {kind: 'char'; def: CharKeyDef}
  | {kind: 'key'; key: string}
  | {kind: 'space'}
  | {kind: 'shift'}
  | {kind: 'caps'}
  | {kind: 'done'};

interface KeySpec {
  id: string;
  label: string;
  shiftLabel?: string;
  weight: number;
  variant: 'keycap' | 'modifier' | 'primary';
  action: KeyAction;
}

interface KeyRect {
  spec: KeySpec;
  x: number;
  y: number;
  w: number;
  h: number;
}

const SURFACE_W = 888;
const SURFACE_H = 224;
const SURFACE_DPI = 2.0;

const _kbInvMat = new THREE.Matrix4();
const _kbLocalPt = new THREE.Vector3();
const _camPos = new THREE.Vector3();
const _targetPos = new THREE.Vector3();
const _toCam = new THREE.Vector3();

function charKey(normal: string, shift: string, isLetter = false): KeySpec {
  return {
    id: `c_${normal}`,
    label: normal,
    shiftLabel: shift,
    weight: 1,
    variant: 'keycap',
    action: {kind: 'char', def: {normal, shift, isLetter}},
  };
}

const KEYBOARD_ROWS: KeySpec[][] = [
  // Row 1: ` 1 2 3 4 5 6 7 8 9 0 - = Backspace
  [
    charKey('`', '~'),
    charKey('1', '!'),
    charKey('2', '@'),
    charKey('3', '#'),
    charKey('4', '$'),
    charKey('5', '%'),
    charKey('6', '^'),
    charKey('7', '&'),
    charKey('8', '*'),
    charKey('9', '('),
    charKey('0', ')'),
    charKey('-', '_'),
    charKey('=', '+'),
    {
      id: 'bksp',
      label: 'Backspace',
      weight: 2.05,
      variant: 'modifier',
      action: {kind: 'key', key: 'Backspace'},
    },
  ],
  // Row 2: Tab q w e r t y u i o p [ ] \
  [
    {
      id: 'tab',
      label: 'Tab',
      weight: 1.45,
      variant: 'modifier',
      action: {kind: 'key', key: 'Tab'},
    },
    charKey('q', 'Q', true),
    charKey('w', 'W', true),
    charKey('e', 'E', true),
    charKey('r', 'R', true),
    charKey('t', 'T', true),
    charKey('y', 'Y', true),
    charKey('u', 'U', true),
    charKey('i', 'I', true),
    charKey('o', 'O', true),
    charKey('p', 'P', true),
    charKey('[', '{'),
    charKey(']', '}'),
    charKey('\\', '|'),
  ],
  // Row 3: Caps a s d f g h j k l ; ' Enter
  [
    {
      id: 'caps',
      label: 'Caps',
      weight: 1.7,
      variant: 'modifier',
      action: {kind: 'caps'},
    },
    charKey('a', 'A', true),
    charKey('s', 'S', true),
    charKey('d', 'D', true),
    charKey('f', 'F', true),
    charKey('g', 'G', true),
    charKey('h', 'H', true),
    charKey('j', 'J', true),
    charKey('k', 'K', true),
    charKey('l', 'L', true),
    charKey(';', ':'),
    charKey("'", '"'),
    {
      id: 'enter',
      label: 'Enter',
      weight: 2.1,
      variant: 'primary',
      action: {kind: 'key', key: 'Enter'},
    },
  ],
  // Row 4: Shift z x c v b n m , . / Up Del
  [
    {
      id: 'shift',
      label: 'Shift',
      weight: 1.95,
      variant: 'modifier',
      action: {kind: 'shift'},
    },
    charKey('z', 'Z', true),
    charKey('x', 'X', true),
    charKey('c', 'C', true),
    charKey('v', 'V', true),
    charKey('b', 'B', true),
    charKey('n', 'N', true),
    charKey('m', 'M', true),
    charKey(',', '<'),
    charKey('.', '>'),
    charKey('/', '?'),
    {
      id: 'up',
      label: '^',
      weight: 1.05,
      variant: 'modifier',
      action: {kind: 'key', key: 'ArrowUp'},
    },
    {
      id: 'del',
      label: 'Del',
      weight: 1.2,
      variant: 'modifier',
      action: {kind: 'key', key: 'Delete'},
    },
  ],
  // Row 5: Home End Space Left Down Right Done
  [
    {
      id: 'home',
      label: 'Home',
      weight: 1.35,
      variant: 'modifier',
      action: {kind: 'key', key: 'Home'},
    },
    {
      id: 'end',
      label: 'End',
      weight: 1.2,
      variant: 'modifier',
      action: {kind: 'key', key: 'End'},
    },
    {
      id: 'space',
      label: 'Space',
      weight: 6.4,
      variant: 'keycap',
      action: {kind: 'space'},
    },
    {
      id: 'left',
      label: '<',
      weight: 1.05,
      variant: 'modifier',
      action: {kind: 'key', key: 'ArrowLeft'},
    },
    {
      id: 'down',
      label: 'v',
      weight: 1.05,
      variant: 'modifier',
      action: {kind: 'key', key: 'ArrowDown'},
    },
    {
      id: 'right',
      label: '>',
      weight: 1.05,
      variant: 'modifier',
      action: {kind: 'key', key: 'ArrowRight'},
    },
    {
      id: 'done',
      label: 'Done',
      weight: 1.65,
      variant: 'primary',
      action: {kind: 'done'},
    },
  ],
];

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const rr = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

/**
 * Single-surface, 1-draw-call high-DPI spatial QWERTY keyboard.
 *
 * Replaces 57 individual `StudioButton` / `GradientPanel` UIKit nodes (which
 * caused instant 30 FPS drops on mobile XR GPUs) with ONE static canvas texture
 * that ONLY repaints when a key is pressed/released or Shift/Caps toggles!
 */
export class KeyboardCanvasSurface extends xb.UIPanel {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly texture: THREE.CanvasTexture;
  private readonly keys: KeyRect[] = [];
  private readonly onDone: () => void;

  private shiftActive = false;
  private capsLock = false;
  private pressedKeyId: string | null = null;
  private pendingKey: KeyRect | null = null;
  private activeController: xb.Controller | null = null;
  private directTouchActive = false;

  constructor(onDone: () => void) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(SURFACE_W * SURFACE_DPI);
    canvas.height = Math.round(SURFACE_H * SURFACE_DPI);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not create 2D context for KeyboardCanvasSurface.');
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    const renderer = xb.core.renderer as THREE.WebGLRenderer | undefined;
    const maxAniso = renderer?.capabilities?.getMaxAnisotropy?.() ?? 4;
    texture.anisotropy = Math.min(4, maxAniso);

    const imageEl = new xb.UIImage({
      src: texture,
      ariaLabel: 'Virtual coding keyboard',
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
        position: 'relative',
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

    this.name = 'KeyboardCanvasSurface';
    this.xb = {manipulation: false};
    this.canvas = canvas;
    this.ctx = ctx;
    this.texture = texture;
    this.onDone = onDone;

    this.buildKeyRects();
    this.repaint();
  }

  private buildKeyRects(): void {
    this.keys.length = 0;
    const padX = 4;
    const padY = 4;
    const gapX = 5;
    const gapY = 6;
    const rowCount = KEYBOARD_ROWS.length;
    const rowH =
      (SURFACE_H - padY * 2 - gapY * (rowCount - 1)) / rowCount;
    const innerW = SURFACE_W - padX * 2;

    for (let r = 0; r < rowCount; r++) {
      const row = KEYBOARD_ROWS[r];
      const totalWeight = row.reduce((acc, k) => acc + k.weight, 0);
      const availW = innerW - gapX * (row.length - 1);
      const y = padY + r * (rowH + gapY);
      let x = padX;
      for (let c = 0; c < row.length; c++) {
        const spec = row[c];
        const w = (spec.weight / totalWeight) * availW;
        this.keys.push({spec, x, y, w, h: rowH});
        x += w + gapX;
      }
    }
  }

  private resolveChar(def: CharKeyDef): string {
    if (def.isLetter) {
      const upper = this.shiftActive !== this.capsLock;
      return upper ? def.shift : def.normal;
    }
    return this.shiftActive ? def.shift : def.normal;
  }

  private getKeyLabel(spec: KeySpec): string {
    if (spec.action.kind === 'char') {
      return this.resolveChar(spec.action.def);
    }
    return spec.label;
  }

  private hitTest(px: number, py: number): KeyRect | null {
    for (let i = 0; i < this.keys.length; i++) {
      const k = this.keys[i];
      if (px >= k.x - 2 && px <= k.x + k.w + 2 && py >= k.y - 2 && py <= k.y + k.h + 2) {
        return k;
      }
    }
    return null;
  }

  private activateKey(k: KeyRect): void {
    const act = k.spec.action;
    if (act.kind === 'char') {
      const ch = this.resolveChar(act.def);
      textInputBridge.sendVirtualText(ch);
      if (this.shiftActive) {
        this.shiftActive = false;
      }
      return;
    }
    if (act.kind === 'space') {
      textInputBridge.sendVirtualText(' ');
      return;
    }
    if (act.kind === 'key') {
      textInputBridge.sendVirtualKey(act.key);
      return;
    }
    if (act.kind === 'shift') {
      this.shiftActive = !this.shiftActive;
      return;
    }
    if (act.kind === 'caps') {
      this.capsLock = !this.capsLock;
      return;
    }
    if (act.kind === 'done') {
      this.onDone();
    }
  }

  private worldPointToSurfaceCoords(
    worldPoint: THREE.Vector3
  ): {x: number; y: number} | null {
    const pres = xb.getUIPresentationObject(this);
    if (!pres) return null;
    pres.updateWorldMatrix(true, false);
    if (Math.abs(pres.matrixWorld.determinant()) < 1e-12) return null;
    _kbInvMat.copy(pres.matrixWorld).invert();
    _kbLocalPt.copy(worldPoint).applyMatrix4(_kbInvMat);
    const u = THREE.MathUtils.clamp(_kbLocalPt.x + 0.5, 0, 1);
    const v = THREE.MathUtils.clamp(_kbLocalPt.y + 0.5, 0, 1);
    return {x: u * SURFACE_W, y: (1 - v) * SURFACE_H};
  }

  private getSurfaceCoordsFromEvent(
    event: xb.SelectEvent
  ): {x: number; y: number} | null {
    const uv = event.intersection?.uv;
    if (uv) {
      return {
        x: THREE.MathUtils.clamp(uv.x, 0, 1) * SURFACE_W,
        y: (1 - THREE.MathUtils.clamp(uv.y, 0, 1)) * SURFACE_H,
      };
    }
    const pt = event.intersection?.point;
    if (pt) {
      return this.worldPointToSurfaceCoords(pt);
    }
    return null;
  }

  // --- Direct Finger Touch Hooks ---

  handleDirectFingerDown(worldPoint: THREE.Vector3): boolean {
    const pt = this.worldPointToSurfaceCoords(worldPoint);
    if (!pt) return false;
    const key = this.hitTest(pt.x, pt.y);
    if (!key) return false;
    this.directTouchActive = true;
    this.activeController = null;
    this.pendingKey = key;
    this.pressedKeyId = key.spec.id;
    this.repaint();
    return true;
  }

  handleDirectFingerUp(allowClick = true): void {
    if (!this.directTouchActive) return;
    this.directTouchActive = false;
    const key = this.pendingKey;
    this.pendingKey = null;
    this.pressedKeyId = null;
    if (allowClick && key) {
      this.activateKey(key);
    }
    this.repaint();
  }

  // --- XR Blocks Ray Interaction Hooks ---

  onObjectSelectStart(event: xb.SelectEvent): void {
    event.stopPropagation();
    event.stopGlobalPropagation();
    const pt = this.getSurfaceCoordsFromEvent(event);
    if (!pt) return;
    const key = this.hitTest(pt.x, pt.y);
    if (!key) return;
    this.directTouchActive = false;
    this.activeController = event.source.controller;
    this.pendingKey = key;
    this.pressedKeyId = key.spec.id;
    this.repaint();
  }

  onObjectSelectEnd(event: xb.SelectEvent): void {
    if (
      this.pendingKey &&
      (!this.activeController ||
        event.source.controller === this.activeController)
    ) {
      event.stopPropagation();
      event.stopGlobalPropagation();
      const key = this.pendingKey;
      this.pendingKey = null;
      this.activeController = null;
      this.pressedKeyId = null;
      this.activateKey(key);
      this.repaint();
    }
  }

  onSelectEnd(event: xb.SelectEvent): void {
    if (
      this.activeController &&
      event.source.controller === this.activeController
    ) {
      this.pendingKey = null;
      this.activeController = null;
      this.pressedKeyId = null;
      this.repaint();
    }
  }

  private repaint(): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(SURFACE_DPI, 0, 0, SURFACE_DPI, 0, 0);

    ctx.fillStyle = '#15161b';
    ctx.fillRect(0, 0, SURFACE_W, SURFACE_H);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let i = 0; i < this.keys.length; i++) {
      const k = this.keys[i];
      const isPressed = this.pressedKeyId === k.spec.id;
      const isActiveMod =
        (k.spec.id === 'shift' && this.shiftActive) ||
        (k.spec.id === 'caps' && this.capsLock);

      let bg = '#252730';
      let border = 'rgba(255, 255, 255, 0.10)';
      let fg = '#f1f3f8';

      if (k.spec.variant === 'modifier') {
        bg = '#1e2028';
        fg = '#c8ccd8';
      }
      if (k.spec.variant === 'primary' || isActiveMod) {
        bg = '#e4e7ef';
        border = 'rgba(255, 255, 255, 0.45)';
        fg = '#111318';
      }
      if (isPressed) {
        bg = '#60a5fa';
        border = '#93c5fd';
        fg = '#0b0e14';
      }

      drawRoundedRect(ctx, k.x, k.y, k.w, k.h, 9);
      ctx.fillStyle = bg;
      ctx.fill();
      ctx.strokeStyle = border;
      ctx.lineWidth = 1;
      ctx.stroke();

      const label = this.getKeyLabel(k.spec);
      const fontSize = label.length > 1 ? 13 : 15;
      ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif`;
      ctx.fillStyle = fg;
      ctx.fillText(label, k.x + k.w * 0.5, k.y + k.h * 0.5 + 0.5);
    }

    ctx.restore();
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.texture.dispose();
  }
}

/**
 * Full 5-row US QWERTY coding spatial keyboard extending `StudioWindowCard`.
 *
 * Uses a single high-DPI `KeyboardCanvasSurface` (1 draw call, 1 hit surface)
 * instead of 57 individual UIKit buttons so opening & typing stays locked at
 * 72 FPS on mobile XR headsets.
 */
export class SpatialKeyboardCard extends StudioWindowCard {
  private readonly keyboardSurface: KeyboardCanvasSurface;
  private readonly bluetoothPhoneBtn: StudioButton;
  private suppressedByHardwareKeyboard = false;

  constructor(callbacks: SpatialKeyboardCallbacks = {}) {
    let selfRef: SpatialKeyboardCard | null = null;

    const bluetoothPhoneBtn = new StudioButton({
      label: 'Connect Phone / Bluetooth Keyboard',
      icon: 'bluetooth',
      variant: 'primary',
      style: {flexShrink: 0},
      onClick: () => callbacks.onConnectPhone?.(bluetoothPhoneBtn),
    });

    const keyboardSurface = new KeyboardCanvasSurface(() => {
      if (selfRef) selfRef.visible = false;
      textInputBridge.blur();
    });

    super({
      name: 'SpatialKeyboardCard',
      icon: 'keyboard',
      title: 'Keyboard',
      size: {width: 0.92, height: 'auto'},
      minSize: {width: 0.62, height: 0.24},
      maxSize: {width: 1.35, height: 0.55},
      visible: false,
      closable: true,
      onClose: () => {
        this.visible = false;
      },
      closeAriaLabel: 'Hide keyboard',
      headerActions: [bluetoothPhoneBtn],
      body: [keyboardSurface],
      style: {
        gap: 6,
        padding: 16,
      },
    });

    this.keyboardSurface = keyboardSurface;
    this.bluetoothPhoneBtn = bluetoothPhoneBtn;
    selfRef = this;
    this.position.set(0.25, 0.94, -0.82);
  }

  setPhoneConnected(connected: boolean): void {
    this.bluetoothPhoneBtn.setIcon(
      connected ? 'bluetooth_connected' : 'bluetooth'
    );
    this.bluetoothPhoneBtn.setLabel(
      connected ? 'Phone Keyboard Connected' : 'Connect Phone / Bluetooth Keyboard'
    );
    this.bluetoothPhoneBtn.setVariant(connected ? 'success' : 'primary');
  }

  showForAnchor(anchorCard: THREE.Object3D | null): void {
    if (this.suppressedByHardwareKeyboard) return;
    if (anchorCard && xb.core.camera) {
      anchorCard.updateWorldMatrix(true, false);
      anchorCard.getWorldPosition(_targetPos);
      xb.core.camera.getWorldPosition(_camPos);

      _toCam.subVectors(_camPos, _targetPos);
      _toCam.y = 0;
      const horizDist = _toCam.length();
      if (horizDist > 1e-4) {
        _toCam.divideScalar(horizDist);
      } else {
        _toCam.set(0, 0, 1);
      }

      const maxForwardShift = Math.max(0, horizDist - 0.56);
      const forwardShift = Math.min(0.26, maxForwardShift);

      const spawnY = THREE.MathUtils.clamp(
        _targetPos.y - 0.44,
        _camPos.y - 0.72,
        _camPos.y - 0.12
      );
      this.position.set(
        _targetPos.x + _toCam.x * forwardShift,
        spawnY,
        _targetPos.z + _toCam.z * forwardShift
      );
      if (this.parent) {
        this.parent.updateWorldMatrix(true, false);
        this.parent.worldToLocal(this.position);
      }
      this.lookAt(_camPos.x, spawnY, _camPos.z);
      this.rotateX(-0.14);
    }
    this.visible = true;
  }

  hide(): void {
    this.visible = false;
  }

  notifyHardwareKeyboardActive(): void {
    if (this.suppressedByHardwareKeyboard && !this.visible) return;
    this.suppressedByHardwareKeyboard = true;
    this.visible = false;
  }

  resetHardwareSuppression(): void {
    this.suppressedByHardwareKeyboard = false;
  }

  dispose(): void {
    this.keyboardSurface.dispose();
  }
}
