import * as THREE from 'three';
import * as xb from 'xrblocks';

import {
  BUTTON_PALETTE,
  createStatusFooter,
  getStudioButtonStyle,
  STUDIO_COLORS,
  STUDIO_METRICS,
  type StudioButtonVariant,
  WINDOW_CARD_STYLE,
} from './StudioTheme';

const QUICK_PULL_ARMS_REACH_M = 0.46;
const QUICK_PULL_MIN_START_DIST_M = 0.55;
const QUICK_PUSH_AWAY_DIST_M = 1.38;
const QUICK_PUSH_MAX_START_DIST_M = 1.15;
const QUICK_FLICK_SPEED_MID_DRAG_MPS = 0.85;
const QUICK_FLICK_SPEED_RELEASE_MPS = 0.50;
const QUICK_FLICK_MIN_DELTA_M = 0.075;
const QUICK_PULL_ANIM_MS = 240;
const QUICK_PUSH_ANIM_MS = 260;

const _pullCamPos = new THREE.Vector3();
const _pullCamFwd = new THREE.Vector3();
const _pullCtrlPos = new THREE.Vector3();
const _pullCardPos = new THREE.Vector3();
const _pullPushDir = new THREE.Vector3();
const _pullTargetWorld = new THREE.Vector3();
const _pullLookEye = new THREE.Vector3();
const _pullLookMat = new THREE.Matrix4();
const _pullWorldQuat = new THREE.Quaternion();
const _pullParentQuatInv = new THREE.Quaternion();
const _pullUp = new THREE.Vector3(0, 1, 0);

interface UIKitCardNodeLike extends THREE.Object3D {
  size?: {peek?: () => [number, number] | undefined};
}

interface UICardEdgeLike extends THREE.Object3D {
  resizeHandle?: THREE.Object3D;
  setCursorPoints?: (
    first?: THREE.Vector3,
    second?: THREE.Vector3,
    holding?: readonly [boolean, boolean]
  ) => void;
}

function getActivePullCamera(): THREE.Camera | null {
  return xb.core.renderer?.xr?.isPresenting
    ? xb.core.renderer.xr.getCamera()
    : (xb.core.camera ?? null);
}

export interface StudioButtonOptions {
  label?: string;
  icon?: string;
  ariaLabel?: string;
  variant?: StudioButtonVariant;
  compact?: boolean;
  iconOnly?: boolean;
  iconSize?: number;
  fontSize?: number;
  visible?: boolean;
  style?: Record<string, unknown>;
  onClick: () => void;
}

/**
 * Reusable spatial button component shared across every window and keyboard.
 *
 * Uses explicit `xb.UIIcon` and `xb.UIText` children instead of `UIButton`'s
 * convenience `icon`/`label` props (which hardcode oversized 24x24 icons in
 * XR Blocks' UIKit backend) so icons and text stay strictly proportional and
 * never stretch buttons or rows.
 */
export class StudioButton extends xb.UIButton {
  private readonly iconEl: xb.UIIcon | null;
  private readonly labelEl: xb.UIText | null;
  private currentVariant: StudioButtonVariant;
  private readonly defaultHeight: number;
  private readonly compactPaddingX: number;

  constructor(options: StudioButtonOptions) {
    const variant = options.variant ?? 'secondary';
    const colors = BUTTON_PALETTE[variant];
    const compact = Boolean(options.compact);
    const iconOnly = Boolean(options.iconOnly || (!options.label && options.icon));
    const height = compact
      ? STUDIO_METRICS.compactButtonHeight
      : STUDIO_METRICS.buttonHeight;
    const iconSize =
      options.iconSize ??
      (compact
        ? STUDIO_METRICS.compactIconSize
        : iconOnly
          ? STUDIO_METRICS.headerIconSize
          : STUDIO_METRICS.iconSize);
    const fontSize =
      options.fontSize ??
      (compact ? STUDIO_METRICS.compactFontSize : STUDIO_METRICS.bodyFontSize);

    const children: xb.UIElement[] = [];
    let iconEl: xb.UIIcon | null = null;
    let labelEl: xb.UIText | null = null;

    if (options.icon) {
      iconEl = new xb.UIIcon({
        icon: options.icon,
        pointerEvents: 'none',
        style: {
          width: iconSize,
          height: iconSize,
          color: colors.color,
          flexShrink: 0,
        },
      });
      children.push(iconEl);
    }

    if (options.label !== undefined) {
      labelEl = new xb.UIText({
        text: options.label,
        pointerEvents: 'none',
        style: {
          fontSize,
          lineHeight: 1.1,
          color: colors.color,
          whiteSpace: 'nowrap',
          flexShrink: 0,
        },
      });
      children.push(labelEl);
    }

    const padX = compact ? 10 : 12;
    const baseExtra: Record<string, unknown> = iconOnly
      ? {
          width: height,
          minWidth: height,
          height,
          minHeight: height,
          paddingLeft: 0,
          paddingRight: 0,
          borderRadius: Math.round(height / 2),
          flexShrink: 0,
        }
      : {
          height,
          minHeight: height,
          paddingLeft: padX,
          paddingRight: padX,
          borderRadius: Math.round(height / 2),
        };

    super({
      ariaLabel: options.ariaLabel ?? options.label ?? options.icon ?? 'Button',
      visible: options.visible ?? true,
      style: getStudioButtonStyle(variant, {
        ...baseExtra,
        ...(options.style ?? {}),
      }),
      onClick: options.onClick,
      children,
    });

    this.iconEl = iconEl;
    this.labelEl = labelEl;
    this.currentVariant = variant;
    this.defaultHeight = height;
    this.compactPaddingX = padX;
  }

  setLabel(text: string): void {
    if (this.labelEl) {
      this.labelEl.text = text;
    }
  }

  setIcon(icon: string): void {
    if (this.iconEl) {
      this.iconEl.icon = icon;
    }
  }

  /**
   * Switches a labeled icon button cleanly between full pill and compact
   * icon-only mode (used when resizing narrow windows like the Main Panel).
   */
  setIconOnlyCompact(iconOnly: boolean): void {
    if (!this.iconEl || !this.labelEl) return;
    this.labelEl.visible = !iconOnly;
    this.labelEl.style.display = iconOnly ? 'none' : 'flex';
    if (iconOnly) {
      this.style.width = this.defaultHeight;
      this.style.minWidth = this.defaultHeight;
      this.style.paddingLeft = 0;
      this.style.paddingRight = 0;
    } else {
      this.style.width = undefined;
      this.style.minWidth = undefined;
      this.style.paddingLeft = this.compactPaddingX;
      this.style.paddingRight = this.compactPaddingX;
    }
  }

  setVariant(variant: StudioButtonVariant): void {
    if (this.currentVariant === variant) return;
    this.currentVariant = variant;
    const p = BUTTON_PALETTE[variant];
    this.style.backgroundColor = p.bg;
    this.style.color = p.color;
    this.style[':hover'] = {backgroundColor: p.hover, color: p.hoverColor};
    this.style[':active'] = {backgroundColor: p.hover, color: p.hoverColor};
    if (this.iconEl) this.iconEl.style.color = p.color;
    if (this.labelEl) this.labelEl.style.color = p.color;
  }
}

export interface StudioWindowOptions {
  name: string;
  icon: string;
  title: string;
  subtitle?: string;
  size: {width: number; height: number | 'auto'};
  minSize?: {width?: number; height?: number};
  maxSize?: {width?: number; height?: number};
  visible?: boolean;
  closable?: boolean;
  onClose?: () => void;
  closeAriaLabel?: string;
  headerActions?: xb.UIElement[];
  body: xb.UIElement[];
  footerText?: string;
  style?: Record<string, unknown>;
}

/**
 * Reusable high-performance base spatial window card (`StudioWindowCard`).
 *
 * Centralizes every window capability so ALL studio panels stay fast and consistent:
 * - Zero-overhead decorative containers (strips non-interactive layout panels from
 *   XR Blocks `HitRegistry` and avoids redundant `GradientPanel` shader overdraw).
 * - Locked-72FPS GPU-scale resize preview (bypasses per-frame Yoga/UIKit rebuilds
 *   and commits `card.size` once upon release, with explicit `minSize` so narrow
 *   horizontal resizing always works cleanly).
 * - Quick-Pull to arm's reach AND Quick-Push away border gestures.
 * - Head-gaze interactability gating (`setGazeInteractable`) so background panels
 *   cost 0 raycast time, 0 edge-glow overdraw, and never steal navigation grabs.
 */
export class StudioWindowCard extends xb.UICard {
  protected readonly windowTitleText: xb.UIText;
  protected readonly windowSubtitleText: xb.UIText | null;
  protected readonly windowFooterText: xb.UIText | null;
  protected readonly windowCloseButton: StudioButton | null;

  // Quick-pull & quick-push border drag detection + fly animation
  private translateActive = false;
  private pullStartPanelDist = 0;
  private pullStartHandDist = 0;
  private flickTriggeredThisGrab = false;
  private readonly pullSamples: Array<{
    t: number;
    handDist: number;
    panelDist: number;
  }> = [];

  private flyAnimActive = false;
  private flyAnimStartMs = 0;
  private flyAnimDurationMs = QUICK_PULL_ANIM_MS;
  private readonly flyStartPos = new THREE.Vector3();
  private readonly flyStartQuat = new THREE.Quaternion();
  private readonly flyStartScale = new THREE.Vector3(1, 1, 1);
  private readonly flyTargetPos = new THREE.Vector3();
  private readonly flyTargetQuat = new THREE.Quaternion();
  private readonly flyTargetScale = new THREE.Vector3(1, 1, 1);

  // Zero-layout GPU-scale resize preview state
  private resizeActive = false;
  private resizeStartW = 0.5;
  private resizeStartH = 0.4;
  private resizePendingW = 0.5;
  private resizePendingH: number | 'auto' = 0.4;
  private readonly resizeStartPos = new THREE.Vector3();
  private readonly resizePendingPos = new THREE.Vector3();
  private readonly resizeStartScale = new THREE.Vector3(1, 1, 1);

  // Gaze-gated interactability state (zero raycast cost when not looked at!)
  private gazeInteractable = true;
  private gazeEdgeApplied = true;
  private readonly savedPointerEvents = new WeakMap<
    THREE.Object3D,
    'auto' | 'none' | undefined
  >();

  constructor(options: StudioWindowOptions) {
    const titleText = new xb.UIText({
      text: options.title,
      pointerEvents: 'none',
      style: {
        fontSize: STUDIO_METRICS.titleFontSize,
        lineHeight: 1.2,
        fontWeight: 'medium',
        color: STUDIO_COLORS.text,
        whiteSpace: 'nowrap',
      },
    });
    titleText.xb = {pointerEvents: 'none'};

    const titleChildren: xb.UIElement[] = [titleText];
    let subtitleText: xb.UIText | null = null;
    if (options.subtitle !== undefined) {
      subtitleText = new xb.UIText({
        text: options.subtitle,
        pointerEvents: 'none',
        style: {
          fontSize: STUDIO_METRICS.captionFontSize,
          lineHeight: 1.2,
          color: STUDIO_COLORS.mutedText,
          whiteSpace: 'nowrap',
        },
      });
      subtitleText.xb = {pointerEvents: 'none'};
      titleChildren.push(subtitleText);
    }

    // Direct icon without extra GradientPanel background shader layer
    const headerIcon = new xb.UIIcon({
      icon: options.icon,
      pointerEvents: 'none',
      style: {
        width: STUDIO_METRICS.headerIconSize,
        height: STUDIO_METRICS.headerIconSize,
        color: STUDIO_COLORS.text,
        flexShrink: 0,
      },
    });
    headerIcon.xb = {pointerEvents: 'none'};

    const titleStack = new xb.UIPanel({
      pointerEvents: 'none',
      style: {
        flexGrow: 1,
        flexBasis: 0,
        minWidth: 0,
        overflow: 'hidden',
        flexDirection: 'column',
        alignItems: 'flex-start',
        justifyContent: 'center',
        gap: 2,
      },
      children: titleChildren,
    });
    titleStack.xb = {pointerEvents: 'none'};

    const headerChildren: xb.UIElement[] = [
      headerIcon,
      titleStack,
      ...(options.headerActions ?? []),
    ];

    let closeBtn: StudioButton | null = null;
    if (options.closable) {
      closeBtn = new StudioButton({
        icon: 'close',
        iconOnly: true,
        variant: 'danger',
        iconSize: STUDIO_METRICS.iconSize,
        ariaLabel: options.closeAriaLabel ?? `Close ${options.title}`,
        style: {
          width: STUDIO_METRICS.closeButtonSize,
          minWidth: STUDIO_METRICS.closeButtonSize,
          height: STUDIO_METRICS.closeButtonSize,
          minHeight: STUDIO_METRICS.closeButtonSize,
          borderRadius: Math.round(STUDIO_METRICS.closeButtonSize / 2),
          flexShrink: 0,
        },
        onClick: () => {
          if (options.onClose) {
            options.onClose();
          } else {
            this.close();
          }
        },
      });
      headerChildren.push(closeBtn);
    }

    const headerPanel = new xb.UIPanel({
      style: {
        width: '100%',
        minHeight: 36,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        flexShrink: 0,
        overflow: 'hidden',
      },
      children: headerChildren,
    });

    const footerText =
      options.footerText !== undefined
        ? createStatusFooter(options.footerText)
        : null;
    if (footerText) {
      footerText.xb = {pointerEvents: 'none'};
    }

    const children: xb.UIElement[] = [headerPanel, ...options.body];
    if (footerText) {
      children.push(footerText);
    }

    // Explicit minSize/maxSize skips expensive Yoga min-content binary searches
    // & per-frame height-floor reflows on every window automatically!
    const resolvedMinSize = {
      width: options.minSize?.width ?? 0.3,
      height: options.minSize?.height ?? 0.2,
    };
    const resolvedMaxSize = {
      width: options.maxSize?.width ?? 1.5,
      height: options.maxSize?.height ?? 1.15,
    };

    super({
      size: options.size,
      visible: options.visible ?? false,
      manipulation: {
        actions: {
          translate: {
            faceCamera: true,
            smoothing: 1,
            scaleWithDistance: true,
            pushPull: true,
            minDistance: 0.52,
            maxDistance: 5,
            raySmoothing: true,
          },
          scale: true,
          resize: {
            smoothing: false,
            overshoot: false,
            minSize: resolvedMinSize,
            maxSize: resolvedMaxSize,
          },
        },
        handle: {action: xb.ManipulationAction.Translate},
      },
      edge: true,
      style: {
        ...WINDOW_CARD_STYLE,
        ...(options.style ?? {}),
      },
      children,
    });

    this.name = options.name;
    this.windowTitleText = titleText;
    this.windowSubtitleText = subtitleText;
    this.windowFooterText = footerText;
    this.windowCloseButton = closeBtn;
  }

  get isActivelyManipulated(): boolean {
    return this.translateActive || this.resizeActive || this.flyAnimActive;
  }

  get isGazeInteractable(): boolean {
    return this.gazeInteractable;
  }

  /**
   * Enables or disables ALL raycast & border-handle interaction on this panel.
   * Because XR Blocks' `isExcluded(path)` checks every logical ancestor on the
   * hit path, toggling `pointerEvents: 'none'` on the card root alone gates
   * every button/input/surface inside the window (including dynamic children)
   * without ever touching or corrupting child buttons' `pointerEvents`!
   * We also toggle the physical `UICardEdge` and `resizeHandle` so background
   * cards skip edge raycasts and turn off edge spotlight glow.
   */
  setGazeInteractable(enabled: boolean): void {
    if (this.gazeInteractable === enabled && this.gazeEdgeApplied) return;
    this.gazeInteractable = enabled;

    const applyToObj = (obj: THREE.Object3D): void => {
      if (!enabled) {
        if (!this.savedPointerEvents.has(obj)) {
          this.savedPointerEvents.set(obj, obj.xb?.pointerEvents);
        }
        obj.xb = {...(obj.xb ?? {}), pointerEvents: 'none'};
      } else if (this.savedPointerEvents.has(obj)) {
        const prev = this.savedPointerEvents.get(obj);
        this.savedPointerEvents.delete(obj);
        if (prev === undefined) {
          if (obj.xb) {
            const next = {...obj.xb};
            delete next.pointerEvents;
            obj.xb = next;
          }
        } else {
          obj.xb = {...(obj.xb ?? {}), pointerEvents: prev};
        }
      }
    };

    // 1. Card root ONLY — cascades cleanly via XR Blocks' ancestor isExcluded(path)
    applyToObj(this);

    // 2. Physical UICardEdge & resizeHandle (registered directly in HitRegistry)
    this.gazeEdgeApplied = this.syncPhysicalEdgeInteractable(enabled, applyToObj);
  }

  private syncPhysicalEdgeInteractable(
    enabled: boolean,
    applyToObj?: (obj: THREE.Object3D) => void
  ): boolean {
    const pres = xb.getUIPresentationObject(this);
    if (!pres) return false;

    const fn =
      applyToObj ??
      ((obj: THREE.Object3D) => {
        if (!enabled) {
          if (!this.savedPointerEvents.has(obj)) {
            this.savedPointerEvents.set(obj, obj.xb?.pointerEvents);
          }
          obj.xb = {...(obj.xb ?? {}), pointerEvents: 'none'};
        } else if (this.savedPointerEvents.has(obj)) {
          const prev = this.savedPointerEvents.get(obj);
          this.savedPointerEvents.delete(obj);
          if (prev === undefined) {
            if (obj.xb) {
              const next = {...obj.xb};
              delete next.pointerEvents;
              obj.xb = next;
            }
          } else {
            obj.xb = {...(obj.xb ?? {}), pointerEvents: prev};
          }
        }
      });

    let foundEdge = false;
    for (let i = 0; i < pres.children.length; i++) {
      const child = pres.children[i] as UICardEdgeLike;
      if (child.name === 'UICardEdge' || child.resizeHandle) {
        foundEdge = true;
        fn(child);
        if (!enabled) {
          child.setCursorPoints?.(undefined, undefined);
        }
        if (child.resizeHandle) {
          fn(child.resizeHandle);
        }
      }
    }
    return foundEdge;
  }

  /**
   * Optional hook invoked once when a resize drag commits its final size.
   */
  protected onWindowResized(_width: number, _height: number): void {
    // Subclasses (like StudioWorkspaceCard) may adapt compact header layouts.
  }

  private resolveCurrentMetersSize(): {width: number; height: number} {
    const pres = xb.getUIPresentationObject(this) as
      | UIKitCardNodeLike
      | undefined;
    const sz = pres?.size?.peek?.();
    const w =
      typeof this.size.width === 'number'
        ? this.size.width
        : sz && Number.isFinite(sz[0]) && sz[0] > 4
          ? sz[0] * 0.001
          : 0.48;
    const h =
      typeof this.size.height === 'number'
        ? this.size.height
        : sz && Number.isFinite(sz[1]) && sz[1] > 4
          ? sz[1] * 0.001
          : w * 0.72;
    return {width: Math.max(0.12, w), height: Math.max(0.12, h)};
  }

  onObjectManipulate(event: xb.ManipulationEvent): void {
    super.onObjectManipulate(event);

    // 1. Zero-layout GPU-scale Resize Preview (commits Yoga layout ONCE on release!)
    if (event.action === xb.ManipulationAction.Resize) {
      if (event.phase === 'start') {
        event.preventDefault();
        this.flyAnimActive = false;
        const cur = this.resolveCurrentMetersSize();
        this.resizeActive = true;
        this.resizeStartW = cur.width;
        this.resizeStartH = cur.height;
        this.resizePendingW = cur.width;
        this.resizePendingH =
          typeof this.size.height === 'number' ? cur.height : event.height;
        this.resizeStartPos.copy(this.position);
        this.resizePendingPos.copy(this.position);
        this.resizeStartScale.copy(this.scale);
        return;
      }

      if (event.phase === 'update' && this.resizeActive) {
        const nextW = Math.max(0.12, event.width);
        const nextH =
          typeof event.height === 'number'
            ? Math.max(0.12, event.height)
            : this.resizeStartH;
        this.resizePendingW = nextW;
        this.resizePendingH = event.height;
        this.resizePendingPos.copy(event.position);
        this.scale.set(
          this.resizeStartScale.x * (nextW / this.resizeStartW),
          typeof event.height === 'number'
            ? this.resizeStartScale.y * (nextH / this.resizeStartH)
            : this.resizeStartScale.y,
          this.resizeStartScale.z
        );
        this.position.copy(event.position);
        return;
      }

      if (event.phase === 'end' && this.resizeActive) {
        this.resizeActive = false;
        const finalW = Math.max(0.12, event.width || this.resizePendingW);
        const finalH: number | 'auto' =
          typeof event.height === 'number'
            ? Math.max(0.12, event.height)
            : this.resizePendingH;
        this.scale.copy(this.resizeStartScale);
        this.position.copy(event.position ?? this.resizePendingPos);
        this.size = {width: finalW, height: finalH};
        this.onWindowResized(
          finalW,
          typeof finalH === 'number' ? finalH : this.resizeStartH
        );
        return;
      }

      if (event.phase === 'cancel' && this.resizeActive) {
        this.resizeActive = false;
        this.scale.copy(this.resizeStartScale);
        this.position.copy(this.resizeStartPos);
        return;
      }
      return;
    }

    // 2. Border Translate: Quick-Pull to arm's reach AND Quick-Push away
    if (event.action !== xb.ManipulationAction.Translate) return;

    const cam = getActivePullCamera();
    if (!cam) return;
    cam.updateWorldMatrix(true, false);
    cam.getWorldPosition(_pullCamPos);

    const ctrl = event.source?.controller;
    const hasCtrlPos =
      ctrl &&
      typeof ctrl.updateWorldMatrix === 'function' &&
      typeof ctrl.getWorldPosition === 'function';
    if (hasCtrlPos) {
      ctrl.updateWorldMatrix(true, false);
      ctrl.getWorldPosition(_pullCtrlPos);
    }

    this.updateWorldMatrix(true, false);
    this.getWorldPosition(_pullCardPos);

    const panelDist = _pullCardPos.distanceTo(_pullCamPos);
    const handDist = hasCtrlPos
      ? _pullCtrlPos.distanceTo(_pullCamPos)
      : panelDist;
    const now = performance.now();

    if (event.phase === 'start') {
      this.translateActive = true;
      this.flyAnimActive = false;
      this.flickTriggeredThisGrab = false;
      this.pullStartPanelDist = panelDist;
      this.pullStartHandDist = handDist;
      this.pullSamples.length = 0;
      this.pullSamples.push({t: now, handDist, panelDist});
      return;
    }

    if (event.phase === 'update') {
      if (this.flickTriggeredThisGrab) {
        this.applyFlyPose(now);
        return;
      }

      this.pullSamples.push({t: now, handDist, panelDist});
      while (
        this.pullSamples.length > 2 &&
        now - this.pullSamples[0].t > 125
      ) {
        this.pullSamples.shift();
      }

      const pullDelta = Math.max(
        this.pullStartHandDist - handDist,
        this.pullStartPanelDist - panelDist
      );
      const pushDelta = Math.max(
        handDist - this.pullStartHandDist,
        panelDist - this.pullStartPanelDist
      );
      const {pullSpeed, pushSpeed} = this.computeRecentFlickSpeeds();

      if (
        this.pullStartPanelDist >= QUICK_PULL_MIN_START_DIST_M &&
        pullDelta >= QUICK_FLICK_MIN_DELTA_M &&
        pullSpeed >= QUICK_FLICK_SPEED_MID_DRAG_MPS
      ) {
        this.flickTriggeredThisGrab = true;
        this.summonToArmsReach();
        this.applyFlyPose(now);
      } else if (
        this.pullStartPanelDist <= QUICK_PUSH_MAX_START_DIST_M &&
        pushDelta >= QUICK_FLICK_MIN_DELTA_M &&
        pushSpeed >= QUICK_FLICK_SPEED_MID_DRAG_MPS
      ) {
        this.flickTriggeredThisGrab = true;
        this.pushAwayToWorkspace();
        this.applyFlyPose(now);
      }
      return;
    }

    if (event.phase === 'end') {
      this.translateActive = false;
      if (this.flickTriggeredThisGrab) {
        this.applyFlyPose(now);
      } else if (this.pullSamples.length >= 2) {
        const latest = this.pullSamples[this.pullSamples.length - 1];
        const pullDelta = Math.max(
          this.pullStartHandDist - latest.handDist,
          this.pullStartPanelDist - latest.panelDist
        );
        const pushDelta = Math.max(
          latest.handDist - this.pullStartHandDist,
          latest.panelDist - this.pullStartPanelDist
        );
        const {pullSpeed, pushSpeed} = this.computeRecentFlickSpeeds();
        if (
          this.pullStartPanelDist >= QUICK_PULL_MIN_START_DIST_M &&
          pullDelta >= QUICK_FLICK_MIN_DELTA_M &&
          pullSpeed >= QUICK_FLICK_SPEED_RELEASE_MPS
        ) {
          this.summonToArmsReach();
        } else if (
          this.pullStartPanelDist <= QUICK_PUSH_MAX_START_DIST_M &&
          pushDelta >= QUICK_FLICK_MIN_DELTA_M &&
          pushSpeed >= QUICK_FLICK_SPEED_RELEASE_MPS
        ) {
          this.pushAwayToWorkspace();
        }
      }
      this.flickTriggeredThisGrab = false;
      this.pullSamples.length = 0;
      return;
    }

    if (event.phase === 'cancel') {
      this.translateActive = false;
      this.flickTriggeredThisGrab = false;
      this.pullSamples.length = 0;
    }
  }

  private computeRecentFlickSpeeds(): {pullSpeed: number; pushSpeed: number} {
    if (this.pullSamples.length < 2) return {pullSpeed: 0, pushSpeed: 0};
    const first = this.pullSamples[0];
    const last = this.pullSamples[this.pullSamples.length - 1];
    const dtSec = (last.t - first.t) * 0.001;
    if (dtSec < 0.015) return {pullSpeed: 0, pushSpeed: 0};
    const handPull = (first.handDist - last.handDist) / dtSec;
    const panelPull = (first.panelDist - last.panelDist) / dtSec;
    return {
      pullSpeed: Math.max(handPull, panelPull),
      pushSpeed: Math.max(-handPull, -panelPull),
    };
  }

  private startFlyToWorldPose(
    targetWorldPos: THREE.Vector3,
    camWorldPos: THREE.Vector3,
    durationMs: number
  ): void {
    _pullLookEye.set(camWorldPos.x, targetWorldPos.y, camWorldPos.z);
    _pullLookMat.lookAt(_pullLookEye, targetWorldPos, _pullUp);
    _pullWorldQuat.setFromRotationMatrix(_pullLookMat);

    this.flyStartPos.copy(this.position);
    this.flyStartQuat.copy(this.quaternion);
    this.flyStartScale.copy(this.scale);
    this.flyTargetScale.set(1, 1, 1);

    if (this.parent) {
      this.parent.updateWorldMatrix(true, false);
      this.flyTargetPos.copy(targetWorldPos);
      this.parent.worldToLocal(this.flyTargetPos);
      this.parent.getWorldQuaternion(_pullParentQuatInv).invert();
      this.flyTargetQuat
        .copy(_pullParentQuatInv)
        .multiply(_pullWorldQuat)
        .normalize();
    } else {
      this.flyTargetPos.copy(targetWorldPos);
      this.flyTargetQuat.copy(_pullWorldQuat);
    }

    this.flyAnimDurationMs = durationMs;
    this.flyAnimStartMs = performance.now();
    this.flyAnimActive = true;
  }

  /**
   * Smoothly flies this panel straight in front of the user at comfortable
   * arm's reach (~0.46m) facing their head so they can interact directly with
   * their index finger.
   */
  summonToArmsReach(): void {
    const cam = getActivePullCamera();
    if (!cam) return;
    cam.updateWorldMatrix(true, false);
    cam.getWorldPosition(_pullCamPos);
    cam.getWorldDirection(_pullCamFwd);
    _pullCamFwd.y = 0;
    if (_pullCamFwd.lengthSq() < 1e-4) _pullCamFwd.set(0, 0, -1);
    else _pullCamFwd.normalize();

    _pullTargetWorld
      .copy(_pullCamPos)
      .addScaledVector(_pullCamFwd, QUICK_PULL_ARMS_REACH_M);
    _pullTargetWorld.y = THREE.MathUtils.clamp(_pullCamPos.y - 0.07, 0.85, 1.85);
    this.startFlyToWorldPose(_pullTargetWorld, _pullCamPos, QUICK_PULL_ANIM_MS);
  }

  /**
   * Smoothly pushes this panel back out to comfortable floating workspace
   * distance (~1.38m) along the direction the user pushed it.
   */
  pushAwayToWorkspace(): void {
    const cam = getActivePullCamera();
    if (!cam) return;
    cam.updateWorldMatrix(true, false);
    cam.getWorldPosition(_pullCamPos);
    cam.getWorldDirection(_pullCamFwd);
    _pullCamFwd.y = 0;
    if (_pullCamFwd.lengthSq() < 1e-4) _pullCamFwd.set(0, 0, -1);
    else _pullCamFwd.normalize();

    this.updateWorldMatrix(true, false);
    this.getWorldPosition(_pullCardPos);
    _pullPushDir.subVectors(_pullCardPos, _pullCamPos);
    _pullPushDir.y = 0;
    if (_pullPushDir.lengthSq() < 0.02) {
      _pullPushDir.copy(_pullCamFwd);
    } else {
      _pullPushDir.normalize();
      // Keep push direction comfortably in front of camera
      if (_pullPushDir.dot(_pullCamFwd) < 0.25) {
        _pullPushDir.lerp(_pullCamFwd, 0.65).normalize();
      }
    }

    _pullTargetWorld
      .copy(_pullCamPos)
      .addScaledVector(_pullPushDir, QUICK_PUSH_AWAY_DIST_M);
    _pullTargetWorld.y = THREE.MathUtils.clamp(_pullCamPos.y - 0.03, 0.95, 1.95);
    this.startFlyToWorldPose(_pullTargetWorld, _pullCamPos, QUICK_PUSH_ANIM_MS);
  }

  private applyFlyPose(nowMs: number): void {
    const elapsed = nowMs - this.flyAnimStartMs;
    const rawT = THREE.MathUtils.clamp(elapsed / this.flyAnimDurationMs, 0, 1);
    const ease = 1 - Math.pow(1 - rawT, 3);
    this.position.lerpVectors(this.flyStartPos, this.flyTargetPos, ease);
    this.quaternion.slerpQuaternions(
      this.flyStartQuat,
      this.flyTargetQuat,
      ease
    );
    this.scale.lerpVectors(this.flyStartScale, this.flyTargetScale, ease);
    if (rawT >= 1) {
      this.flyAnimActive = false;
    }
  }

  update(): void {
    super.update();
    if (!this.gazeInteractable && !this.gazeEdgeApplied && this.visible) {
      this.gazeEdgeApplied = this.syncPhysicalEdgeInteractable(false);
    }
    if (!this.flyAnimActive) return;
    if (!this.visible) {
      this.flyAnimActive = false;
      return;
    }
    this.applyFlyPose(performance.now());
  }

  setWindowTitle(title: string): void {
    this.windowTitleText.text = title;
  }

  setWindowSubtitle(subtitle: string): void {
    if (this.windowSubtitleText) {
      this.windowSubtitleText.text = subtitle;
    }
  }

  setStatus(message: string, isError = false): void {
    if (!this.windowFooterText) return;
    this.windowFooterText.text = message;
    this.windowFooterText.style.color = isError
      ? STUDIO_COLORS.errorText
      : STUDIO_COLORS.mutedText;
  }

  applyTextScale(scale: number): void {
    const clamped = THREE.MathUtils.clamp(scale, 0.75, 1.45);
    this.traverse((obj) => {
      if (!(obj instanceof xb.UIText)) return;
      const ud = obj.userData as {baseFontSize?: number};
      if (ud.baseFontSize === undefined) {
        const cur = obj.style?.fontSize;
        ud.baseFontSize =
          typeof cur === 'number' && Number.isFinite(cur) && cur > 0 ? cur : 14;
      }
      const next = Math.max(8, Math.round(ud.baseFontSize * clamped));
      if (obj.style.fontSize !== next) {
        obj.style.fontSize = next;
      }
    });
  }

  close(): void {
    this.flyAnimActive = false;
    this.translateActive = false;
    this.resizeActive = false;
    this.visible = false;
  }
}
