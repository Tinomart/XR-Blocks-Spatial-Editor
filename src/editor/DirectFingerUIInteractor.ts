import * as THREE from 'three';
import * as xb from 'xrblocks';

import {FileListSurface} from './FileManagerWindowCard';
import {HierarchyCanvasSurface} from './HierarchyPopupCard';
import {
  type LiveValueScrubber,
  StudioSlider,
  VarsInspectorSurface,
} from './PropertiesWindowCard';
import {KeyboardCanvasSurface} from './SpatialKeyboardCard';
import {SettingsCanvasSurface} from './StudioSettingsWindowCard';
import {StudioWindowCard} from './StudioWindow';
import {SyntaxCodeView} from './SyntaxCodeView';
import {SpatialField} from './TextInputBridge';
import type {HandPinchState, HandSide} from './XRHandOccluder';

const HOVER_FRONT_M = 0.062;
const HOVER_BACK_M = -0.024;
const PRESS_ENTER_Z_M = 0.015;
const PRESS_EXIT_Z_M = 0.023;
const PRESS_MAX_BACK_M = -0.042;
const CONTROL_PAD_M = 0.0045;
const SCROLL_START_DELTA_M = 0.013;
const SCRUB_START_DELTA_M = 0.012;
const CLICK_DEBOUNCE_MS = 180;
const CARD_PRECHECK_RADIUS_M = 0.95;

interface UIKitNodeLike extends THREE.Object3D {
  isVisible?: {peek?: () => boolean};
  size?: {peek?: () => [number, number] | undefined};
  parentContainer?: {
    peek?: () =>
      | {clippingRect?: {peek?: () => {planes?: THREE.Plane[]} | undefined}}
      | undefined;
  };
  root?: {
    peek?: () => {component?: THREE.Object3D} | undefined;
  };
}

type ActiveTouchMode =
  | 'none'
  | 'button'
  | 'toggle'
  | 'slider'
  | 'field'
  | 'code'
  | 'vars'
  | 'fileList'
  | 'settings'
  | 'keyboard'
  | 'hierarchy'
  | 'scroll';

interface HandTouchSession {
  mode: ActiveTouchMode;
  card: xb.UICard | null;
  button: xb.UIButton | null;
  buttonPrevOpacity: unknown;
  toggle: xb.UIToggle | null;
  slider: StudioSlider | null;
  field: SpatialField | null;
  scrubber: LiveValueScrubber | null;
  scrubbing: boolean;
  scrubStartValue: number;
  scrubCurrentValue: number;
  codeView: SyntaxCodeView | null;
  varsSurface: VarsInspectorSurface | null;
  fileListSurface: FileListSurface | null;
  settingsSurface: SettingsCanvasSurface | null;
  keyboardSurface: KeyboardCanvasSurface | null;
  hierarchySurface: HierarchyCanvasSurface | null;
  scrollView: xb.UIScrollView | null;
  pressStartCardX: number;
  pressStartCardY: number;
  lastCardY: number;
  lockedScrollTop: number;
  lastClickTimeMs: number;
}

export interface DirectFingerTouchResult {
  leftHovering: boolean;
  rightHovering: boolean;
  leftTouching: boolean;
  rightTouching: boolean;
}

const _invMat = new THREE.Matrix4();
const _globalMat = new THREE.Matrix4();
const _globalInv = new THREE.Matrix4();
const _localPt = new THREE.Vector3();
const _globalPt = new THREE.Vector3();
const _cardPos = new THREE.Vector3();
const _cardQuat = new THREE.Quaternion();
const _cardScale = new THREE.Vector3();
const _col0 = new THREE.Vector3();
const _col1 = new THREE.Vector3();
const _col2 = new THREE.Vector3();
const _surfWorld = new THREE.Vector3();
const _cardLocal = new THREE.Vector3();
const _tipMeters = {x: 0, y: 0, z: 0};
const _cardMetrics = {widthM: 0, heightM: 0};
const _elemHit = {localX: 0, localY: 0};
const _handStateLeft = {hovering: false, touching: false};
const _handStateRight = {hovering: false, touching: false};
const _touchResult: DirectFingerTouchResult = {
  leftHovering: false,
  rightHovering: false,
  leftTouching: false,
  rightTouching: false,
};

function isEffectivelyVisible(obj: THREE.Object3D): boolean {
  let cur: THREE.Object3D | null = obj;
  while (cur) {
    if (!cur.visible) return false;
    cur = cur.parent;
  }
  return true;
}

function isElementVisibleForTraversal(el: xb.UIElement): boolean {
  if (!el.visible) return false;
  const style = el.style as {display?: string} | undefined;
  if (style?.display === 'none') return false;
  return true;
}

function isElementInteractive(el: xb.UIElement): boolean {
  if (!isElementVisibleForTraversal(el)) return false;
  const style = el.style as {pointerEvents?: string} | undefined;
  if (style?.pointerEvents === 'none') {
    return false;
  }
  const xbMeta = (el as {xb?: {pointerEvents?: string}}).xb;
  if (xbMeta?.pointerEvents === 'none') return false;
  if (el.pointerEvents === 'none') return false;
  return true;
}

function fillCardMetrics(card: xb.UICard): boolean {
  const pres = xb.getUIPresentationObject(card) as UIKitNodeLike | undefined;
  const sz = pres?.size?.peek?.();
  if (
    sz &&
    Number.isFinite(sz[0]) &&
    Number.isFinite(sz[1]) &&
    sz[0] > 4 &&
    sz[1] > 4
  ) {
    _cardMetrics.widthM = sz[0] * 0.001;
    _cardMetrics.heightM = sz[1] * 0.001;
    return true;
  }
  const w = typeof card.size.width === 'number' ? card.size.width : 0.42;
  const h =
    typeof card.size.height === 'number' ? card.size.height : w * 0.65;
  _cardMetrics.widthM = w;
  _cardMetrics.heightM = h;
  return true;
}

function createEmptySession(): HandTouchSession {
  return {
    mode: 'none',
    card: null,
    button: null,
    buttonPrevOpacity: undefined,
    toggle: null,
    slider: null,
    field: null,
    scrubber: null,
    scrubbing: false,
    scrubStartValue: 0,
    scrubCurrentValue: 0,
    codeView: null,
    varsSurface: null,
    fileListSurface: null,
    settingsSurface: null,
    keyboardSurface: null,
    hierarchySurface: null,
    scrollView: null,
    pressStartCardX: 0,
    pressStartCardY: 0,
    lastCardY: 0,
    lockedScrollTop: 0,
    lastClickTimeMs: 0,
  };
}

/**
 * Android XR-style physical index-finger UI touch interactor.
 *
 * Directly tests both left and right index fingertips against every visible
 * spatial `UICard` with real physical depth (hover ring at 6cm, tactile press
 * at 1.5cm with clean hysteresis), driving buttons, toggles, `StudioSlider`s,
 * `SpatialField`s (tap & numeric drag scrub), `SyntaxCodeView` (tap & scroll/select),
 * and `UIScrollView` finger scrolling at 60fps.
 */
export class DirectFingerUIInteractor extends THREE.Group {
  private cards: xb.UICard[] = [];
  private readonly sessions: Record<HandSide, HandTouchSession> = {
    left: createEmptySession(),
    right: createEmptySession(),
  };

  private readonly cursorRingGeo: THREE.RingGeometry;
  private readonly cursorDotGeo: THREE.CircleGeometry;
  private readonly cursors: Record<
    HandSide,
    {
      group: THREE.Group;
      ringMat: THREE.MeshBasicMaterial;
      dotMat: THREE.MeshBasicMaterial;
    }
  >;

  constructor() {
    super();
    this.name = 'DirectFingerUIInteractor';
    this.xb = {pointerEvents: 'none'};

    this.cursorRingGeo = new THREE.RingGeometry(0.006, 0.0085, 24);
    this.cursorDotGeo = new THREE.CircleGeometry(0.0032, 18);

    this.cursors = {
      left: this.createCursorMesh('left'),
      right: this.createCursorMesh('right'),
    };
    this.add(this.cursors.left.group, this.cursors.right.group);
  }

  private createCursorMesh(side: HandSide): {
    group: THREE.Group;
    ringMat: THREE.MeshBasicMaterial;
    dotMat: THREE.MeshBasicMaterial;
  } {
    const group = new THREE.Group();
    group.name = `FingerUICursor_${side}`;
    group.visible = false;
    group.xb = {pointerEvents: 'none'};

    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xe2e8f0,
      transparent: true,
      opacity: 0.72,
      depthTest: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(this.cursorRingGeo, ringMat);
    ring.renderOrder = 30;
    ring.xb = {pointerEvents: 'none'};

    const dotMat = new THREE.MeshBasicMaterial({
      color: 0x60a5fa,
      transparent: true,
      opacity: 0.9,
      depthTest: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const dot = new THREE.Mesh(this.cursorDotGeo, dotMat);
    dot.position.z = 0.0005;
    dot.renderOrder = 31;
    dot.xb = {pointerEvents: 'none'};

    group.add(ring, dot);
    return {group, ringMat, dotMat};
  }

  setTrackedCards(cards: xb.UICard[]): void {
    this.cards = cards;
  }

  updateFromHands(
    leftHand: HandPinchState,
    rightHand: HandPinchState,
    rightSuppressed = false,
    leftSuppressed = false
  ): DirectFingerTouchResult {
    this.updateHand('left', leftHand, leftSuppressed, _handStateLeft);
    this.updateHand('right', rightHand, rightSuppressed, _handStateRight);
    _touchResult.leftHovering = _handStateLeft.hovering;
    _touchResult.rightHovering = _handStateRight.hovering;
    _touchResult.leftTouching = _handStateLeft.touching;
    _touchResult.rightTouching = _handStateRight.touching;
    return _touchResult;
  }

  private updateHand(
    side: HandSide,
    hand: HandPinchState,
    suppressed: boolean,
    out: {hovering: boolean; touching: boolean}
  ): void {
    const session = this.sessions[side];
    const cursor = this.cursors[side];

    if (suppressed || !hand.tracked || !hand.hasFingertips) {
      this.endSession(session, false);
      cursor.group.visible = false;
      out.hovering = false;
      out.touching = false;
      return;
    }

    const tip = hand.indexTip;

    // 1. Continue an active touch session with hysteresis
    if (session.mode !== 'none' && session.card) {
      if (!isEffectivelyVisible(session.card)) {
        this.endSession(session, false);
        cursor.group.visible = false;
        out.hovering = false;
        out.touching = false;
        return;
      }

      const projected = this.projectTipToCard(session.card, tip);
      if (
        !projected ||
        _tipMeters.z > PRESS_EXIT_Z_M ||
        _tipMeters.z < PRESS_MAX_BACK_M
      ) {
        const allowClick = Boolean(projected && _tipMeters.z > PRESS_EXIT_Z_M);
        this.endSession(session, allowClick, tip);
        cursor.group.visible = false;
        out.hovering = false;
        out.touching = false;
        return;
      }

      this.positionCursorOnCard(
        cursor,
        session.card,
        _tipMeters.x,
        _tipMeters.y,
        _tipMeters.z,
        true
      );
      this.continueSession(session, tip, _tipMeters.x, _tipMeters.y);
      out.hovering = true;
      out.touching = true;
      return;
    }

    // 2. Find closest visible card within hover range
    let bestCard: xb.UICard | null = null;
    let bestDistZ = Infinity;
    let bestLocalX = 0;
    let bestLocalY = 0;
    let bestLocalZ = 0;

    for (let i = 0; i < this.cards.length; i++) {
      const card = this.cards[i];
      if (!isEffectivelyVisible(card)) continue;
      if (card instanceof StudioWindowCard && !card.isGazeInteractable) continue;

      card.updateWorldMatrix(true, false);
      card.getWorldPosition(_cardPos);
      if (
        _cardPos.distanceToSquared(tip) >
        CARD_PRECHECK_RADIUS_M * CARD_PRECHECK_RADIUS_M
      ) {
        continue;
      }

      if (!this.projectTipToCard(card, tip)) continue;
      if (_tipMeters.z > HOVER_FRONT_M || _tipMeters.z < HOVER_BACK_M) continue;

      if (!fillCardMetrics(card)) continue;
      const halfW = _cardMetrics.widthM * 0.5 + 0.012;
      const halfH = _cardMetrics.heightM * 0.5 + 0.012;
      if (Math.abs(_tipMeters.x) > halfW || Math.abs(_tipMeters.y) > halfH) {
        continue;
      }

      const absZ = Math.abs(_tipMeters.z);
      if (absZ < bestDistZ) {
        bestDistZ = absZ;
        bestCard = card;
        bestLocalX = _tipMeters.x;
        bestLocalY = _tipMeters.y;
        bestLocalZ = _tipMeters.z;
      }
    }

    if (!bestCard) {
      cursor.group.visible = false;
      out.hovering = false;
      out.touching = false;
      return;
    }

    const enteringPress =
      bestLocalZ <= PRESS_ENTER_Z_M && bestLocalZ >= HOVER_BACK_M;

    this.positionCursorOnCard(
      cursor,
      bestCard,
      bestLocalX,
      bestLocalY,
      bestLocalZ,
      enteringPress
    );

    if (enteringPress) {
      this.beginSession(session, bestCard, tip, bestLocalX, bestLocalY);
      out.hovering = true;
      out.touching = session.mode !== 'none';
      return;
    }

    out.hovering = true;
    out.touching = false;
  }

  private projectTipToCard(card: xb.UICard, worldTip: THREE.Vector3): boolean {
    card.updateWorldMatrix(true, false);
    if (Math.abs(card.matrixWorld.determinant()) < 1e-12) return false;
    _invMat.copy(card.matrixWorld).invert();
    _cardLocal.copy(worldTip).applyMatrix4(_invMat);

    // Convert card-local coordinates into physical meters along card axes
    _col0.setFromMatrixColumn(card.matrixWorld, 0);
    _col1.setFromMatrixColumn(card.matrixWorld, 1);
    _col2.setFromMatrixColumn(card.matrixWorld, 2);
    _tipMeters.x = _cardLocal.x * _col0.length();
    _tipMeters.y = _cardLocal.y * _col1.length();
    _tipMeters.z = _cardLocal.z * _col2.length();
    return true;
  }

  private positionCursorOnCard(
    cursor: {
      group: THREE.Group;
      ringMat: THREE.MeshBasicMaterial;
      dotMat: THREE.MeshBasicMaterial;
    },
    card: xb.UICard,
    localXMeters: number,
    localYMeters: number,
    localZMeters: number,
    pressed: boolean
  ): void {
    card.matrixWorld.decompose(_cardPos, _cardQuat, _cardScale);
    const sx = Math.max(1e-4, Math.abs(_cardScale.x));
    const sy = Math.max(1e-4, Math.abs(_cardScale.y));
    const sz = Math.max(1e-4, Math.abs(_cardScale.z));

    _surfWorld.set(localXMeters / sx, localYMeters / sy, 0.0025 / sz);
    _surfWorld.applyMatrix4(card.matrixWorld);

    cursor.group.position.copy(_surfWorld);
    cursor.group.quaternion.copy(_cardQuat);

    const proximity = THREE.MathUtils.clamp(
      1 - Math.max(0, localZMeters) / HOVER_FRONT_M,
      0,
      1
    );
    const scale = pressed ? 0.68 : THREE.MathUtils.lerp(1.45, 0.78, proximity);
    cursor.group.scale.setScalar(scale);

    cursor.ringMat.color.setHex(pressed ? 0x60a5fa : 0xe2e8f0);
    cursor.ringMat.opacity = pressed ? 0.95 : 0.28 + proximity * 0.52;
    cursor.dotMat.color.setHex(pressed ? 0xffffff : 0x60a5fa);
    cursor.dotMat.opacity = pressed ? 0.96 : 0.25 + proximity * 0.6;
    cursor.group.visible = true;
  }

  /**
   * Tests whether a world fingertip lies inside a UIElement's exact UIKit
   * presentation quad (including scroll clipping planes) and writes local
   * normalized coordinates `[-0.5, +0.5]` into `_elemHit`.
   */
  private testElementHit(
    el: xb.UIElement,
    worldTip: THREE.Vector3,
    padM: number
  ): boolean {
    const node = xb.getUIPresentationObject(el) as UIKitNodeLike | undefined;
    if (!node) return false;
    if (node.isVisible?.peek && !node.isVisible.peek()) return false;
    const sz = node.size?.peek?.();
    if (!sz || sz[0] <= 0 || sz[1] <= 0) return false;

    node.updateWorldMatrix(true, false);
    if (Math.abs(node.matrixWorld.determinant()) < 1e-12) return false;

    _invMat.copy(node.matrixWorld).invert();
    _localPt.copy(worldTip).applyMatrix4(_invMat);

    const xScale = _col0.setFromMatrixColumn(node.matrixWorld, 0).length();
    const yScale = _col1.setFromMatrixColumn(node.matrixWorld, 1).length();
    if (xScale < 1e-5 || yScale < 1e-5) return false;

    if (
      Math.abs(_localPt.x) > 0.5 + padM / xScale ||
      Math.abs(_localPt.y) > 0.5 + padM / yScale
    ) {
      return false;
    }

    // Respect UIKit scroll clipping planes so off-viewport items are never hit
    const planes = node.parentContainer?.peek?.()?.clippingRect?.peek?.()?.planes;
    if (planes && planes.length > 0) {
      const rootComp = node.root?.peek?.()?.component;
      if (rootComp) {
        rootComp.parent?.updateWorldMatrix(true, false);
        rootComp.updateMatrix();
        _globalMat.copy(rootComp.matrix);
        if (rootComp.parent) {
          _globalMat.premultiply(rootComp.parent.matrixWorld);
        }
        if (Math.abs(_globalMat.determinant()) > 1e-12) {
          _globalInv.copy(_globalMat).invert();
          _globalPt.copy(worldTip).applyMatrix4(_globalInv);
          for (let i = 0; i < planes.length; i++) {
            if (planes[i].distanceToPoint(_globalPt) < -1e-6) {
              return false;
            }
          }
        }
      }
    }

    _elemHit.localX = _localPt.x;
    _elemHit.localY = _localPt.y;
    return true;
  }

  private findHitTargetInCard(
    card: xb.UICard,
    worldTip: THREE.Vector3
  ): {
    control: xb.UIElement | null;
    localX: number;
    scrollView: xb.UIScrollView | null;
  } {
    let foundControl: xb.UIElement | null = null;
    let foundLocalX = 0;
    let foundScroll: xb.UIScrollView | null = null;

    const visit = (
      obj: THREE.Object3D,
      activeScroll: xb.UIScrollView | null
    ): void => {
      if (foundControl) return;
      if (!(obj instanceof xb.UIElement)) return;
      // Non-interactive layout containers (pointerEvents: 'none') still allow
      // traversing into their interactive child controls (buttons, sliders, etc.).
      if (!isElementVisibleForTraversal(obj)) return;

      let nextScroll = activeScroll;
      if (obj instanceof xb.UIScrollView) {
        if (!isElementInteractive(obj) || !this.testElementHit(obj, worldTip, 0.002)) {
          return;
        }
        nextScroll = obj;
        if (!foundScroll) foundScroll = obj;
      }

      // Check leaf children first (topmost rendered order)
      const children = obj.children;
      for (let i = children.length - 1; i >= 0; i--) {
        visit(children[i], nextScroll);
        if (foundControl) return;
      }

      if (!isElementInteractive(obj)) return;

      const isSlider =
        obj instanceof StudioSlider || Boolean(obj.userData?.studioSlider);
      const isCode = obj instanceof SyntaxCodeView;
      const isVars = obj instanceof VarsInspectorSurface;
      const isFileList = obj instanceof FileListSurface;
      const isSettings = obj instanceof SettingsCanvasSurface;
      const isKeyboard = obj instanceof KeyboardCanvasSurface;
      const isHierarchy = obj instanceof HierarchyCanvasSurface;
      const isField = obj instanceof SpatialField;
      const isToggle = obj instanceof xb.UIToggle;
      const isButton = obj instanceof xb.UIButton;

      if (
        isSlider ||
        isCode ||
        isVars ||
        isFileList ||
        isSettings ||
        isKeyboard ||
        isHierarchy ||
        isField ||
        isToggle ||
        isButton
      ) {
        if (
          this.testElementHit(
            obj,
            worldTip,
            isSlider ? 0.007 : CONTROL_PAD_M
          )
        ) {
          foundControl = obj;
          foundLocalX = _elemHit.localX;
          if (nextScroll) foundScroll = nextScroll;
        }
      }
    };

    visit(card, null);
    return {
      control: foundControl,
      localX: foundLocalX,
      scrollView: foundScroll,
    };
  }

  private beginSession(
    session: HandTouchSession,
    card: xb.UICard,
    worldTip: THREE.Vector3,
    cardX: number,
    cardY: number
  ): void {
    const {control, localX, scrollView} = this.findHitTargetInCard(
      card,
      worldTip
    );

    session.card = card;
    session.scrollView = scrollView;
    session.pressStartCardX = cardX;
    session.pressStartCardY = cardY;
    session.lastCardY = cardY;
    session.lockedScrollTop = scrollView ? scrollView.scrollTop : 0;

    if (control) {
      const studioSlider =
        control instanceof StudioSlider
          ? control
          : (control.userData?.studioSlider as StudioSlider | undefined);
      if (studioSlider) {
        session.mode = 'slider';
        session.slider = studioSlider;
        studioSlider.applyDirectRatio(THREE.MathUtils.clamp(localX + 0.5, 0, 1));
        return;
      }

      if (control instanceof SyntaxCodeView) {
        if (control.handleDirectFingerDown(worldTip)) {
          session.mode = 'code';
          session.codeView = control;
          return;
        }
      }

      if (control instanceof VarsInspectorSurface) {
        if (control.handleDirectFingerDown(worldTip)) {
          session.mode = 'vars';
          session.varsSurface = control;
          return;
        }
      }

      if (control instanceof FileListSurface) {
        if (control.handleDirectFingerDown(worldTip)) {
          session.mode = 'fileList';
          session.fileListSurface = control;
          return;
        }
      }

      if (control instanceof SettingsCanvasSurface) {
        if (control.handleDirectFingerDown(worldTip)) {
          session.mode = 'settings';
          session.settingsSurface = control;
          return;
        }
      }

      if (control instanceof KeyboardCanvasSurface) {
        if (control.handleDirectFingerDown(worldTip)) {
          session.mode = 'keyboard';
          session.keyboardSurface = control;
          return;
        }
      }

      if (control instanceof HierarchyCanvasSurface) {
        if (control.handleDirectFingerDown(worldTip)) {
          session.mode = 'hierarchy';
          session.hierarchySurface = control;
          return;
        }
      }

      if (control instanceof SpatialField) {
        session.mode = 'field';
        session.field = control;
        const scrubber = control.userData?.studioValueScrubber as
          | LiveValueScrubber
          | undefined;
        if (scrubber) {
          session.scrubber = scrubber;
          session.scrubbing = false;
          session.scrubStartValue = scrubber.getValue();
          session.scrubCurrentValue = session.scrubStartValue;
        }
        return;
      }

      if (control instanceof xb.UIToggle) {
        session.mode = 'toggle';
        session.toggle = control;
        return;
      }

      if (control instanceof xb.UIButton) {
        session.mode = 'button';
        session.button = control;
        session.buttonPrevOpacity = (
          control.style as {opacity?: unknown}
        ).opacity;
        (control.style as {opacity?: number}).opacity = 0.72;
        return;
      }
    }

    if (scrollView) {
      session.mode = 'scroll';
      return;
    }

    session.mode = 'none';
    session.card = null;
  }

  private continueSession(
    session: HandTouchSession,
    worldTip: THREE.Vector3,
    cardX: number,
    cardY: number
  ): void {
    if (session.mode === 'slider' && session.slider) {
      const node = xb.getUIPresentationObject(session.slider);
      if (node) {
        node.updateWorldMatrix(true, false);
        if (Math.abs(node.matrixWorld.determinant()) > 1e-12) {
          _invMat.copy(node.matrixWorld).invert();
          _localPt.copy(worldTip).applyMatrix4(_invMat);
          session.slider.applyDirectRatio(
            THREE.MathUtils.clamp(_localPt.x + 0.5, 0, 1)
          );
        }
      }
      if (session.scrollView) {
        session.scrollView.scrollTop = session.lockedScrollTop;
      }
      return;
    }

    if (session.mode === 'code' && session.codeView) {
      session.codeView.handleDirectFingerMove(worldTip);
      return;
    }

    if (session.mode === 'vars' && session.varsSurface) {
      session.varsSurface.handleDirectFingerMove(worldTip);
      return;
    }

    if (session.mode === 'fileList' && session.fileListSurface) {
      session.fileListSurface.handleDirectFingerMove(worldTip);
      return;
    }

    if (session.mode === 'hierarchy' && session.hierarchySurface) {
      session.hierarchySurface.handleDirectFingerMove(worldTip);
      return;
    }

    if (session.mode === 'field' && session.field) {
      const dx = cardX - session.pressStartCardX;
      const dy = cardY - session.pressStartCardY;

      if (session.scrubber) {
        if (!session.scrubbing && Math.abs(dx) >= SCRUB_START_DELTA_M && Math.abs(dx) >= Math.abs(dy)) {
          session.scrubbing = true;
          session.scrubber.setScrubbing(true);
        }
        if (session.scrubbing) {
          if (session.scrollView) {
            session.scrollView.scrollTop = session.lockedScrollTop;
          }
          const effDx =
            dx > 0 ? dx - SCRUB_START_DELTA_M : dx + SCRUB_START_DELTA_M;
          let nextVal =
            session.scrubStartValue + effDx * session.scrubber.sensitivity;
          if (session.scrubber.step > 0) {
            nextVal =
              Math.round(nextVal / session.scrubber.step) *
              session.scrubber.step;
          }
          if (typeof session.scrubber.min === 'number') {
            nextVal = Math.max(session.scrubber.min, nextVal);
          }
          if (typeof session.scrubber.max === 'number') {
            nextVal = Math.min(session.scrubber.max, nextVal);
          }
          nextVal = Number(nextVal.toFixed(4));
          if (Math.abs(nextVal - session.scrubCurrentValue) > 1e-5) {
            session.scrubCurrentValue = nextVal;
            session.scrubber.applyLive(nextVal);
          }
          return;
        }
      }

      if (session.scrollView && Math.abs(dy) >= SCROLL_START_DELTA_M) {
        session.mode = 'scroll';
        session.field = null;
        session.scrubber = null;
      } else {
        return;
      }
    }

    // Promote button/toggle touch to smooth finger scrolling if user drags vertically
    if (
      (session.mode === 'button' || session.mode === 'toggle') &&
      session.scrollView &&
      Math.abs(cardY - session.pressStartCardY) >= SCROLL_START_DELTA_M
    ) {
      this.restoreButtonVisual(session);
      session.button = null;
      session.toggle = null;
      session.mode = 'scroll';
    }

    if (session.mode === 'scroll' && session.scrollView) {
      const deltaYMeters = cardY - session.lastCardY;
      session.lastCardY = cardY;
      if (Math.abs(deltaYMeters) > 0.0004) {
        // Dragging finger upward (+Y in card space) scrolls content down (+scrollTop)
        session.scrollView.scrollBy(deltaYMeters * 1000);
      }
    }
  }

  private restoreButtonVisual(session: HandTouchSession): void {
    if (!session.button) return;
    const style = session.button.style as {opacity?: unknown};
    if (session.buttonPrevOpacity === undefined) {
      style.opacity = 1;
    } else {
      style.opacity = session.buttonPrevOpacity;
    }
    session.buttonPrevOpacity = undefined;
  }

  private endSession(
    session: HandTouchSession,
    allowClick: boolean,
    worldTip?: THREE.Vector3
  ): void {
    const mode = session.mode;
    if (mode === 'none') return;

    const now = performance.now();

    if (mode === 'slider' && session.slider) {
      session.slider.endDirectDrag();
    } else if (mode === 'code' && session.codeView) {
      session.codeView.handleDirectFingerUp();
    } else if (mode === 'vars' && session.varsSurface) {
      session.varsSurface.handleDirectFingerUp(allowClick);
    } else if (mode === 'fileList' && session.fileListSurface) {
      session.fileListSurface.handleDirectFingerUp(allowClick);
    } else if (mode === 'settings' && session.settingsSurface) {
      session.settingsSurface.handleDirectFingerUp(allowClick);
    } else if (mode === 'keyboard' && session.keyboardSurface) {
      session.keyboardSurface.handleDirectFingerUp(allowClick);
    } else if (mode === 'hierarchy' && session.hierarchySurface) {
      session.hierarchySurface.handleDirectFingerUp(allowClick);
    } else if (mode === 'field' && session.field) {
      if (session.scrubbing && session.scrubber) {
        session.scrubber.setScrubbing(false);
        session.scrubber.commit(session.scrubCurrentValue);
      } else if (allowClick && now - session.lastClickTimeMs >= CLICK_DEBOUNCE_MS) {
        session.lastClickTimeMs = now;
        session.field.focusAndSelectAll();
      }
    } else if (mode === 'toggle' && session.toggle) {
      if (
        allowClick &&
        now - session.lastClickTimeMs >= CLICK_DEBOUNCE_MS &&
        (!worldTip || this.testElementHit(session.toggle, worldTip, 0.02))
      ) {
        session.lastClickTimeMs = now;
        const nextChecked = !session.toggle.checked;
        session.toggle.checked = nextChecked;
        session.toggle.onChange?.(nextChecked);
      }
    } else if (mode === 'button' && session.button) {
      const btn = session.button;
      this.restoreButtonVisual(session);
      if (
        allowClick &&
        now - session.lastClickTimeMs >= CLICK_DEBOUNCE_MS &&
        (!worldTip || this.testElementHit(btn, worldTip, 0.022))
      ) {
        session.lastClickTimeMs = now;
        btn.onClick?.();
      }
    }

    session.mode = 'none';
    session.card = null;
    session.button = null;
    session.buttonPrevOpacity = undefined;
    session.toggle = null;
    session.slider = null;
    session.field = null;
    session.scrubber = null;
    session.scrubbing = false;
    session.codeView = null;
    session.varsSurface = null;
    session.fileListSurface = null;
    session.settingsSurface = null;
    session.keyboardSurface = null;
    session.hierarchySurface = null;
    session.scrollView = null;
  }

  dispose(): void {
    this.endSession(this.sessions.left, false);
    this.endSession(this.sessions.right, false);
    this.cursorRingGeo.dispose();
    this.cursorDotGeo.dispose();
    this.cursors.left.ringMat.dispose();
    this.cursors.left.dotMat.dispose();
    this.cursors.right.ringMat.dispose();
    this.cursors.right.dotMat.dispose();
  }
}
