import * as THREE from 'three';
import * as xb from 'xrblocks';

const _anchorPos = new THREE.Vector3();
const _anchorQuat = new THREE.Quaternion();
const _anchorRight = new THREE.Vector3();
const _anchorFwd = new THREE.Vector3();
const _camPos = new THREE.Vector3();
const _camFwd = new THREE.Vector3();
const _spawnWorld = new THREE.Vector3();
const _lookMat = new THREE.Matrix4();
const _worldQuat = new THREE.Quaternion();
const _parentQuatInv = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);

interface UIKitSizedNode extends THREE.Object3D {
  size?: {peek?: () => [number, number] | undefined};
}

export function getActiveXRCamera(): THREE.Camera | null {
  return xb.core.renderer?.xr?.isPresenting
    ? xb.core.renderer.xr.getCamera()
    : (xb.core.camera ?? null);
}

/**
 * Resolves the world-space horizontal width (meters) of a `UICard` or 3D object.
 */
export function resolveObjectWidthMeters(
  obj: THREE.Object3D | null | undefined,
  fallback = 0.45
): number {
  if (!obj) return fallback;
  if (obj instanceof xb.UICard) {
    const pres = xb.getUIPresentationObject(obj) as UIKitSizedNode | undefined;
    const sz = pres?.size?.peek?.();
    if (sz && Number.isFinite(sz[0]) && sz[0] > 4) {
      return sz[0] * (obj.pixelSize || 0.001) * Math.abs(obj.scale.x || 1);
    }
    if (typeof obj.size.width === 'number') {
      return obj.size.width * Math.abs(obj.scale.x || 1);
    }
  }
  return fallback;
}

/**
 * Resolves the exact world position of a UI button/row inside a `UICard`
 * (falling back to the card's world position if layout is not ready).
 */
export function getUIControlWorldPosition(
  el: xb.UIElement | THREE.Object3D,
  out = new THREE.Vector3()
): THREE.Vector3 {
  if (el instanceof xb.UIElement) {
    const pres = xb.getUIPresentationObject(el);
    if (pres) {
      pres.updateWorldMatrix(true, false);
      return pres.getWorldPosition(out);
    }
  }
  el.updateWorldMatrix(true, false);
  return el.getWorldPosition(out);
}

export interface PlaceWindowOptions {
  /** Which side of the anchor card to place the window on. Default: `'right'`. */
  side?: 'right' | 'left';
  /** Edge-to-edge gap in meters between the anchor and new window. Default: `0.06`. */
  gapM?: number;
  /** Pull slightly toward the user so the new window pops forward cleanly. Default: `0.06`. */
  forwardPopM?: number;
  /** Vertical offset in meters relative to anchor center (or `anchorWorldPoint`). Default: `0`. */
  yOffsetM?: number;
  /** Optional exact world point of the button/row that triggered the window (used for Y alignment). */
  anchorWorldPoint?: THREE.Vector3 | null;
  /** Fallback distance in front of camera if no anchor is supplied. Default: `0.95`. */
  fallbackDistanceM?: number;
}

/**
 * Places a floating spatial window cleanly right beside the card/button/input
 * that triggered it, facing the user horizontally and converted properly into
 * the window's parent coordinate space (e.g. `worldStage`).
 */
export function placeWindowNearAnchor(
  win: THREE.Object3D,
  anchorObj: THREE.Object3D | null | undefined,
  options: PlaceWindowOptions = {}
): void {
  const side = options.side ?? 'right';
  const gapM = options.gapM ?? 0.06;
  const forwardPopM = options.forwardPopM ?? 0.06;
  const yOffsetM = options.yOffsetM ?? 0;
  const fallbackDist = options.fallbackDistanceM ?? 0.95;

  const cam = getActiveXRCamera();
  const hasCam = Boolean(cam);
  if (cam) {
    cam.updateWorldMatrix(true, false);
    cam.getWorldPosition(_camPos);
  }

  if (anchorObj) {
    anchorObj.updateWorldMatrix(true, false);
    anchorObj.getWorldPosition(_anchorPos);
    anchorObj.getWorldQuaternion(_anchorQuat);

    _anchorRight.set(1, 0, 0).applyQuaternion(_anchorQuat);
    _anchorRight.y = 0;
    if (_anchorRight.lengthSq() > 1e-4) {
      _anchorRight.normalize();
    } else if (cam) {
      _anchorRight.set(1, 0, 0).applyQuaternion(cam.quaternion);
      _anchorRight.y = 0;
      if (_anchorRight.lengthSq() > 1e-4) _anchorRight.normalize();
      else _anchorRight.set(1, 0, 0);
    } else {
      _anchorRight.set(1, 0, 0);
    }

    // Forward direction points toward the user
    if (hasCam) {
      _anchorFwd.subVectors(_camPos, _anchorPos);
      _anchorFwd.y = 0;
      if (_anchorFwd.lengthSq() > 1e-4) {
        _anchorFwd.normalize();
      } else {
        _anchorFwd.set(0, 0, 1).applyQuaternion(_anchorQuat);
        _anchorFwd.y = 0;
        if (_anchorFwd.lengthSq() > 1e-4) _anchorFwd.normalize();
        else _anchorFwd.set(0, 0, 1);
      }
    } else {
      _anchorFwd.set(0, 0, 1).applyQuaternion(_anchorQuat);
      _anchorFwd.y = 0;
      if (_anchorFwd.lengthSq() > 1e-4) _anchorFwd.normalize();
      else _anchorFwd.set(0, 0, 1);
    }

    const anchorW = resolveObjectWidthMeters(anchorObj, 0.3);
    const winW = resolveObjectWidthMeters(win, 0.48);
    const sideSign = side === 'left' ? -1 : 1;
    const centerToCenterM = anchorW * 0.5 + winW * 0.5 + gapM;

    const baseY = options.anchorWorldPoint
      ? options.anchorWorldPoint.y
      : _anchorPos.y;

    _spawnWorld
      .copy(_anchorPos)
      .addScaledVector(_anchorRight, sideSign * centerToCenterM)
      .addScaledVector(_anchorFwd, forwardPopM);
    _spawnWorld.y = THREE.MathUtils.clamp(baseY + yOffsetM, 0.98, 1.72);
  } else if (cam) {
    cam.getWorldDirection(_camFwd);
    _camFwd.y = 0;
    if (_camFwd.lengthSq() < 1e-4) _camFwd.set(0, 0, -1);
    else _camFwd.normalize();
    _spawnWorld.copy(_camPos).addScaledVector(_camFwd, fallbackDist);
    _spawnWorld.y = THREE.MathUtils.clamp(_camPos.y - 0.04 + yOffsetM, 0.98, 1.72);
  } else {
    _spawnWorld.set(0, 1.38 + yOffsetM, -0.96);
  }

  // Convert world position into parent-local coordinates (handles worldStage teleport)
  if (win.parent) {
    win.parent.updateWorldMatrix(true, false);
    win.position.copy(_spawnWorld);
    win.parent.worldToLocal(win.position);
  } else {
    win.position.copy(_spawnWorld);
  }

  // Orient window horizontally toward the user's head in world space, then
  // convert to parent-local quaternion so worldStage transforms never skew it.
  if (hasCam) {
    const targetX = _camPos.x;
    const targetZ = _camPos.z;
    const dx = targetX - _spawnWorld.x;
    const dz = targetZ - _spawnWorld.z;
    if (dx * dx + dz * dz > 1e-5) {
      // Three.js Object3D.lookAt faces +Z toward target; Matrix4.lookAt(eye, target) faces -Z,
      // so lookAt(target, eye) gives the exact +Z-facing-target rotation matrix.
      _lookMat.lookAt(
        _camPos.set(targetX, _spawnWorld.y, targetZ),
        _spawnWorld,
        _up
      );
      _worldQuat.setFromRotationMatrix(_lookMat);
      if (win.parent) {
        win.parent.getWorldQuaternion(_parentQuatInv).invert();
        win.quaternion.copy(_parentQuatInv).multiply(_worldQuat).normalize();
      } else {
        win.quaternion.copy(_worldQuat);
      }
    }
  }
}

export interface PlaceNearButtonOptions {
  /**
   * `'above'` places the window directly above the clicked button (ideal for
   * buttons on the lower Spatial Keyboard).
   * `'left'` / `'right'` places the window immediately beside the clicked button.
   */
  placement?: 'above' | 'left' | 'right';
  /** Edge gap in meters between the button and the spawned window. Default: `0.05`. */
  gapM?: number;
  /** Pull slightly toward the user so the spawned window sits cleanly in front. Default: `0.055`. */
  forwardPopM?: number;
}

function resolveObjectHeightMeters(
  obj: THREE.Object3D | null | undefined,
  fallback = 0.42
): number {
  if (!obj) return fallback;
  if (obj instanceof xb.UICard) {
    const pres = xb.getUIPresentationObject(obj) as UIKitSizedNode | undefined;
    const sz = pres?.size?.peek?.();
    if (sz && Number.isFinite(sz[1]) && sz[1] > 4) {
      return sz[1] * (obj.pixelSize || 0.001) * Math.abs(obj.scale.y || 1);
    }
    if (typeof obj.size.height === 'number') {
      return obj.size.height * Math.abs(obj.scale.y || 1);
    }
  }
  return fallback;
}

/**
 * Places a floating window directly next to the exact button that opened it,
 * facing the user cleanly without drifting away from the clicked control.
 */
export function placeWindowNearButton(
  win: THREE.Object3D,
  anchorCard: THREE.Object3D | null | undefined,
  triggerButton: xb.UIElement | THREE.Object3D | null | undefined,
  options: PlaceNearButtonOptions = {}
): void {
  const placement = options.placement ?? 'left';
  const gapM = options.gapM ?? 0.05;
  const forwardPopM = options.forwardPopM ?? 0.055;

  const cam = getActiveXRCamera();
  const hasCam = Boolean(cam);
  if (cam) {
    cam.updateWorldMatrix(true, false);
    cam.getWorldPosition(_camPos);
  }

  // Resolve exact world position of the button that was clicked
  if (triggerButton) {
    getUIControlWorldPosition(triggerButton, _anchorPos);
  } else if (anchorCard) {
    anchorCard.updateWorldMatrix(true, false);
    anchorCard.getWorldPosition(_anchorPos);
  } else if (cam) {
    cam.getWorldDirection(_camFwd);
    _camFwd.y = 0;
    if (_camFwd.lengthSq() < 1e-4) _camFwd.set(0, 0, -1);
    else _camFwd.normalize();
    _anchorPos.copy(_camPos).addScaledVector(_camFwd, 0.85);
    _anchorPos.y = _camPos.y - 0.04;
  } else {
    _anchorPos.set(0, 1.35, -0.9);
  }

  if (anchorCard) {
    anchorCard.updateWorldMatrix(true, false);
    anchorCard.getWorldQuaternion(_anchorQuat);
    _anchorRight.set(1, 0, 0).applyQuaternion(_anchorQuat);
    _anchorRight.y = 0;
  } else if (cam) {
    _anchorRight.set(1, 0, 0).applyQuaternion(cam.quaternion);
    _anchorRight.y = 0;
  } else {
    _anchorRight.set(1, 0, 0);
  }
  if (_anchorRight.lengthSq() > 1e-4) _anchorRight.normalize();
  else _anchorRight.set(1, 0, 0);

  if (hasCam) {
    _anchorFwd.subVectors(_camPos, _anchorPos);
    _anchorFwd.y = 0;
    if (_anchorFwd.lengthSq() > 1e-4) _anchorFwd.normalize();
    else _anchorFwd.set(0, 0, 1);
  } else if (anchorCard) {
    _anchorFwd.set(0, 0, 1).applyQuaternion(_anchorQuat);
    _anchorFwd.y = 0;
    if (_anchorFwd.lengthSq() > 1e-4) _anchorFwd.normalize();
    else _anchorFwd.set(0, 0, 1);
  } else {
    _anchorFwd.set(0, 0, 1);
  }

  const winW = resolveObjectWidthMeters(win, 0.56);
  const winH = resolveObjectHeightMeters(win, 0.42);

  _spawnWorld.copy(_anchorPos).addScaledVector(_anchorFwd, forwardPopM);

  if (placement === 'above') {
    _spawnWorld.y = _anchorPos.y + winH * 0.5 + gapM + 0.02;
  } else {
    const sign = placement === 'left' ? -1 : 1;
    _spawnWorld.addScaledVector(_anchorRight, sign * (winW * 0.5 + gapM + 0.04));
    // Align window top edge comfortably near the clicked button's height
    _spawnWorld.y = _anchorPos.y - winH * 0.32;
  }

  if (hasCam) {
    _spawnWorld.y = THREE.MathUtils.clamp(
      _spawnWorld.y,
      _camPos.y - 0.52,
      _camPos.y + 0.32
    );
  } else {
    _spawnWorld.y = THREE.MathUtils.clamp(_spawnWorld.y, 0.96, 1.72);
  }

  if (win.parent) {
    win.parent.updateWorldMatrix(true, false);
    win.position.copy(_spawnWorld);
    win.parent.worldToLocal(win.position);
  } else {
    win.position.copy(_spawnWorld);
  }

  if (hasCam) {
    const dx = _camPos.x - _spawnWorld.x;
    const dz = _camPos.z - _spawnWorld.z;
    if (dx * dx + dz * dz > 1e-5) {
      _lookMat.lookAt(
        _camPos.set(_camPos.x, _spawnWorld.y, _camPos.z),
        _spawnWorld,
        _up
      );
      _worldQuat.setFromRotationMatrix(_lookMat);
      if (win.parent) {
        win.parent.getWorldQuaternion(_parentQuatInv).invert();
        win.quaternion.copy(_parentQuatInv).multiply(_worldQuat).normalize();
      } else {
        win.quaternion.copy(_worldQuat);
      }
    }
  }
}
