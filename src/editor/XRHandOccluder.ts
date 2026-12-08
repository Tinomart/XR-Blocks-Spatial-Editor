import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {clone as cloneSkeleton} from 'three/addons/utils/SkeletonUtils.js';
import * as xb from 'xrblocks';

const GENERIC_HAND_PROFILE_PATH =
  'https://cdn.jsdelivr.net/npm/@webxr-input-profiles/assets@1.0/dist/profiles/generic-hand/';

const HAND_JOINT_NAMES: XRHandJoint[] = [
  'wrist',
  'thumb-metacarpal',
  'thumb-phalanx-proximal',
  'thumb-phalanx-distal',
  'thumb-tip',
  'index-finger-metacarpal',
  'index-finger-phalanx-proximal',
  'index-finger-phalanx-intermediate',
  'index-finger-phalanx-distal',
  'index-finger-tip',
  'middle-finger-metacarpal',
  'middle-finger-phalanx-proximal',
  'middle-finger-phalanx-intermediate',
  'middle-finger-phalanx-distal',
  'middle-finger-tip',
  'ring-finger-metacarpal',
  'ring-finger-phalanx-proximal',
  'ring-finger-phalanx-intermediate',
  'ring-finger-phalanx-distal',
  'ring-finger-tip',
  'pinky-finger-metacarpal',
  'pinky-finger-phalanx-proximal',
  'pinky-finger-phalanx-intermediate',
  'pinky-finger-phalanx-distal',
  'pinky-finger-tip',
];

export type HandSide = 'left' | 'right';

export interface HandPinchState {
  side: HandSide;
  tracked: boolean;
  hasFingertips: boolean;
  pinchDistance: number;
  midpoint: THREE.Vector3;
  palmCenter: THREE.Vector3;
  indexTip: THREE.Vector3;
  thumbTip: THREE.Vector3;
  wristPos: THREE.Vector3;
  wristQuat: THREE.Quaternion;
  palmNormal: THREE.Vector3;
  forwardDir: THREE.Vector3;
  acrossDir: THREE.Vector3;
}

interface SkinnedHandRig {
  side: HandSide;
  group: THREE.Group;
  modelRoot: THREE.Object3D | null;
  visualMesh: THREE.SkinnedMesh | null;
  depthPrePassMesh: THREE.SkinnedMesh | null;
  bones: Array<{jointName: XRHandJoint; bone: THREE.Object3D}>;
  loading: boolean;
  pinchState: HandPinchState;
  lastXrHand: THREE.XRHandSpace | null;
}

const _camPos = new THREE.Vector3();
const _camRight = new THREE.Vector3();
const _toHand = new THREE.Vector3();
const _wristPos = new THREE.Vector3();
const _posTmp = new THREE.Vector3();
const _quatTmp = new THREE.Quaternion();
const _scaleTmp = new THREE.Vector3();
const _indexMetaPos = new THREE.Vector3();
const _middleMetaPos = new THREE.Vector3();
const _pinkyMetaPos = new THREE.Vector3();

function createInitialPinchState(side: HandSide): HandPinchState {
  return {
    side,
    tracked: false,
    hasFingertips: false,
    pinchDistance: 1,
    midpoint: new THREE.Vector3(),
    palmCenter: new THREE.Vector3(),
    indexTip: new THREE.Vector3(),
    thumbTip: new THREE.Vector3(),
    wristPos: new THREE.Vector3(),
    wristQuat: new THREE.Quaternion(),
    palmNormal: new THREE.Vector3(0, 1, 0),
    forwardDir: new THREE.Vector3(0, 0, -1),
    acrossDir: new THREE.Vector3(1, 0, 0),
  };
}

/**
 * Pure unlit GPU passthrough-cutout hand occlusion material.
 *
 * Uses `MeshBasicMaterial` (zero lighting, zero shadow maps, zero rim glow,
 * zero tint) with WebGL `CustomBlending` writing `(0, 0, 0, 0)` wherever the
 * hand passes `depthTest`:
 * - Over empty passthrough air: remains `(0, 0, 0, 0)` (100% invisible).
 * - In front of ANY virtual panel, 3D mesh, gizmo, or floor grid (`depthTest`
 *   pass): cleanly punches out the virtual pixel back to transparent
 *   passthrough so the real hand shows through with zero light/shadow artifact.
 * - Behind ANY virtual panel, 3D mesh, gizmo, or floor grid (`depthTest` fail):
 *   cleanly rejected by the GPU depth buffer.
 */
function createAndroidXRPartialOcclusionMaterial(): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color: 0x000000,
    transparent: true,
    opacity: 1.0,
    fog: false,
    toneMapped: false,
    depthTest: true,
    depthWrite: false,
    depthFunc: THREE.LessEqualDepth,
    side: THREE.FrontSide,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.ZeroFactor,
    blendDst: THREE.ZeroFactor,
    blendEquationAlpha: THREE.AddEquation,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.ZeroFactor,
  });
}

function createRoundedUnitPlaneGeo(
  hw: number,
  hh: number,
  r: number
): THREE.ShapeGeometry {
  const cr = Math.min(r, hw, hh);
  const shape = new THREE.Shape();
  shape.moveTo(-hw + cr, -hh);
  shape.lineTo(hw - cr, -hh);
  shape.quadraticCurveTo(hw, -hh, hw, -hh + cr);
  shape.lineTo(hw, hh - cr);
  shape.quadraticCurveTo(hw, hh, hw - cr, hh);
  shape.lineTo(-hw + cr, hh);
  shape.quadraticCurveTo(-hw, hh, -hw, hh - cr);
  shape.lineTo(-hw, -hh + cr);
  shape.quadraticCurveTo(-hw, -hh, -hw + cr, -hh);
  return new THREE.ShapeGeometry(shape, 4);
}

function markPointerPassThrough(root: THREE.Object3D): void {
  root.traverse((obj) => {
    obj.xb = {...obj.xb, pointerEvents: 'none'};
  });
}

function isHandTracked(hand: THREE.XRHandSpace | null | undefined): boolean {
  if (!hand || !hand.visible) return false;
  const wrist = hand.joints?.['wrist'];
  if (!wrist || !wrist.visible) return false;
  wrist.getWorldPosition(_wristPos);
  return _wristPos.lengthSq() > 1e-6;
}

function isObjectEffectivelyVisible(obj: THREE.Object3D): boolean {
  let cursor: THREE.Object3D | null = obj;
  while (cursor) {
    if (!cursor.visible) return false;
    cursor = cursor.parent;
  }
  return true;
}

/**
 * Pure-GPU Android XR partial-occlusion skinned hand rig.
 *
 * - Zero per-frame CPU raycasts (eliminates frame spikes during 6DOF movement).
 * - Automatically occludes EVERY virtual object in the scene (3D meshes,
 *   transform gizmos, wrist watch menu, 3D color picker, and UIKit spatial
 *   windows) strictly on the exact pixels where the hand is in front of virtual
 *   content, staying 100% invisible over empty passthrough air.
 * - Maintains invisible depth-only backing planes synced to visible `UICard`s
 *   (since UIKit renders cards with `depthWrite: false`) so `depthTest: true`
 *   cleanly distinguishes hand-in-front vs hand-behind every UI panel.
 */
export class XRHandOccluder extends xb.Script {
  private readonly loader = new GLTFLoader();
  private readonly handDepthPrePassMat: THREE.MeshBasicMaterial;
  private readonly handPartialOccludeMat: THREE.MeshBasicMaterial;
  private readonly cardDepthPlaneGeo: THREE.BufferGeometry;
  private readonly pillDepthPlaneGeo: THREE.BufferGeometry;
  private readonly cardDepthPlaneMat: THREE.MeshBasicMaterial;
  private readonly cardDepthGroup = new THREE.Group();
  private readonly cardDepthPlanes = new Map<
    THREE.Object3D,
    {
      mesh: THREE.Mesh;
      lastMatrix: THREE.Matrix4;
      lastWidth: number;
      lastHeight: number;
      isPill: boolean;
      initialized: boolean;
    }
  >();
  private readonly rigs: Record<HandSide, SkinnedHandRig>;
  private readonly resolvedHands: {
    left: THREE.XRHandSpace | null;
    right: THREE.XRHandSpace | null;
  } = {left: null, right: null};

  private uiWindows: THREE.Object3D[] = [];
  private disposed = false;

  constructor() {
    super();
    this.name = 'AndroidXRHandOccluder';
    this.xb = {pointerEvents: 'none'};

    // Transparent-pass depth pre-pass for the hand itself (renderOrder 898):
    // writes ONLY frontmost hand pixels that pass depthTest against all virtual
    // geometry + card depth planes.
    this.handDepthPrePassMat = new THREE.MeshBasicMaterial({
      colorWrite: false,
      depthWrite: true,
      depthTest: true,
      transparent: true,
      opacity: 1,
      fog: false,
      side: THREE.FrontSide,
    });

    this.handPartialOccludeMat = createAndroidXRPartialOcclusionMaterial();

    // Always-on opaque-pass depth-only backing planes for ALL visible UICards:
    // coplanar with the card and pushed slightly back in depth via positive
    // polygonOffset so BOTH front faces and backfaces stay 100% visible while
    // every background panel (including code editor gutters/text/scrollbars),
    // grid line, or hand behind the card is cleanly depth-occluded.
    this.cardDepthPlaneGeo = createRoundedUnitPlaneGeo(0.496, 0.496, 0.042);
    this.pillDepthPlaneGeo = createRoundedUnitPlaneGeo(0.485, 0.47, 0.16);
    this.cardDepthPlaneMat = new THREE.MeshBasicMaterial({
      colorWrite: false,
      depthWrite: true,
      depthTest: true,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 4,
    });
    this.cardDepthGroup.name = 'UICardDepthBackingPlanes';
    this.cardDepthGroup.xb = {pointerEvents: 'none'};
    this.add(this.cardDepthGroup);

    this.rigs = {
      left: this.createRig('left'),
      right: this.createRig('right'),
    };
    this.add(this.rigs.left.group, this.rigs.right.group);

    this.loadHandAsset('left');
    this.loadHandAsset('right');
  }

  setTrackedWindows(windows: THREE.Object3D[]): void {
    this.uiWindows = windows;
    const keep = new Set(windows);
    for (const [win, entry] of this.cardDepthPlanes.entries()) {
      if (!keep.has(win)) {
        this.cardDepthGroup.remove(entry.mesh);
        this.cardDepthPlanes.delete(win);
      }
    }
    for (const win of windows) {
      if (!this.cardDepthPlanes.has(win)) {
        const plane = new THREE.Mesh(
          this.cardDepthPlaneGeo,
          this.cardDepthPlaneMat
        );
        plane.name = `DepthBacking_${win.name || 'UICard'}`;
        plane.renderOrder = 20;
        plane.frustumCulled = false;
        plane.visible = false;
        plane.xb = {pointerEvents: 'none'};
        this.cardDepthGroup.add(plane);
        this.cardDepthPlanes.set(win, {
          mesh: plane,
          lastMatrix: new THREE.Matrix4(),
          lastWidth: -1,
          lastHeight: -1,
          isPill: false,
          initialized: false,
        });
      }
    }
  }

  // Retained as lightweight no-ops for API compatibility: GPU partial occlusion
  // automatically works with EVERY 3D object, gizmo, and wrist menu in the scene!
  setTrackedSceneRoot(_root: THREE.Object3D | null): void {}
  setTrackedExtraObjects(_objects: THREE.Object3D[]): void {}

  getHandPinchState(side: HandSide): HandPinchState {
    return this.rigs[side].pinchState;
  }

  getTrackedHand(side: HandSide): THREE.XRHandSpace | null {
    return this.rigs[side].lastXrHand;
  }

  private createRig(side: HandSide): SkinnedHandRig {
    const group = new THREE.Group();
    group.name = `AndroidXRHand_${side}`;
    group.visible = false;
    group.xb = {pointerEvents: 'none'};

    return {
      side,
      group,
      modelRoot: null,
      visualMesh: null,
      depthPrePassMesh: null,
      bones: [],
      loading: false,
      pinchState: createInitialPinchState(side),
      lastXrHand: null,
    };
  }

  private loadHandAsset(side: HandSide): void {
    const rig = this.rigs[side];
    if (rig.loading || rig.modelRoot) return;
    rig.loading = true;

    const url = `${GENERIC_HAND_PROFILE_PATH}${side}.glb`;
    this.loader.load(
      url,
      (gltf) => {
        rig.loading = false;
        if (this.disposed) return;

        const sourceRoot = gltf.scene.children[0] ?? gltf.scene;
        const cloned = cloneSkeleton(sourceRoot);
        const visualMesh = cloned.getObjectByProperty(
          'type',
          'SkinnedMesh'
        ) as THREE.SkinnedMesh | undefined;

        if (!visualMesh) {
          console.warn(`XRHandOccluder: No SkinnedMesh found in ${url}`);
          return;
        }

        visualMesh.material = this.handPartialOccludeMat;
        visualMesh.frustumCulled = false;
        visualMesh.castShadow = false;
        visualMesh.receiveShadow = false;
        visualMesh.renderOrder = 900;
        visualMesh.visible = false;

        const depthPrePassMesh = new THREE.SkinnedMesh(
          visualMesh.geometry,
          this.handDepthPrePassMat
        );
        depthPrePassMesh.name = `AndroidXRHandDepthPrePass_${side}`;
        depthPrePassMesh.bind(visualMesh.skeleton, visualMesh.bindMatrix);
        depthPrePassMesh.frustumCulled = false;
        depthPrePassMesh.castShadow = false;
        depthPrePassMesh.receiveShadow = false;
        depthPrePassMesh.renderOrder = 898;
        depthPrePassMesh.visible = false;
        (visualMesh.parent ?? cloned).add(depthPrePassMesh);

        const bones: Array<{jointName: XRHandJoint; bone: THREE.Object3D}> = [];
        for (const jointName of HAND_JOINT_NAMES) {
          const bone = cloned.getObjectByName(jointName);
          if (bone) {
            bones.push({jointName, bone});
          }
        }

        markPointerPassThrough(cloned);
        rig.modelRoot = cloned;
        rig.visualMesh = visualMesh;
        rig.depthPrePassMesh = depthPrePassMesh;
        rig.bones = bones;
        rig.group.add(cloned);
      },
      undefined,
      (err) => {
        rig.loading = false;
        console.warn(`XRHandOccluder: Failed to load ${url}:`, err);
      }
    );
  }

  private resolveHands(): Record<HandSide, THREE.XRHandSpace | null> {
    let left: THREE.XRHandSpace | null = null;
    let right: THREE.XRHandSpace | null = null;

    const input = xb.core.input as unknown as
      | {
          controllers?: THREE.Group[];
          hands?: THREE.XRHandSpace[];
          controllerHands?: THREE.XRHandSpace[];
        }
      | undefined;
    const renderer = xb.core.renderer;

    if (input?.controllers) {
      for (const controller of input.controllers) {
        const ctrl = controller as THREE.Group & {
          inputSource?: XRInputSource;
          userData: {id?: number; connected?: boolean};
        };
        const src = ctrl.inputSource;
        const slot = ctrl.userData?.id;
        if (!src?.hand || typeof slot !== 'number') continue;

        const candidate =
          input.controllerHands?.[slot] ?? renderer?.xr?.getHand?.(slot);
        if (!isHandTracked(candidate)) continue;

        if (src.handedness === 'left' && !left) {
          left = candidate;
        } else if (src.handedness === 'right' && !right) {
          right = candidate;
        }
      }
    }

    const inputHands = input?.hands;
    if (!left && isHandTracked(inputHands?.[0]) && inputHands![0] !== right) {
      left = inputHands![0];
    }
    if (!right && isHandTracked(inputHands?.[1]) && inputHands![1] !== left) {
      right = inputHands![1];
    }

    if ((!left || !right) && renderer?.xr?.isPresenting) {
      const cam = renderer.xr.getCamera();
      if (cam) {
        cam.getWorldPosition(_camPos);
        _camRight.set(1, 0, 0).applyQuaternion(cam.quaternion);
      }
      for (let slot = 0; slot < 4; slot++) {
        const candidate =
          input?.controllerHands?.[slot] ?? renderer.xr.getHand(slot);
        if (
          !isHandTracked(candidate) ||
          candidate === left ||
          candidate === right
        ) {
          continue;
        }
        const wrist = candidate.joints['wrist'];
        if (!wrist) continue;
        wrist.getWorldPosition(_wristPos);
        _toHand.subVectors(_wristPos, _camPos);
        const isRightSide = _toHand.dot(_camRight) >= 0;
        if (isRightSide && !right) right = candidate;
        else if (!isRightSide && !left) left = candidate;
        else if (!right) right = candidate;
        else if (!left) left = candidate;
      }
    }

    this.resolvedHands.left = left;
    this.resolvedHands.right = right;
    return this.resolvedHands;
  }

  private syncCardDepthBackingPlanes(): void {
    for (let i = 0; i < this.uiWindows.length; i++) {
      const win = this.uiWindows[i];
      const entry = this.cardDepthPlanes.get(win);
      if (!entry) continue;

      if (
        !win.parent ||
        !isObjectEffectivelyVisible(win) ||
        (win instanceof xb.UICard && win.appearance === 'none')
      ) {
        entry.mesh.visible = false;
        continue;
      }

      let widthM = 0;
      let heightM = 0;
      const pres = xb.getUIPresentationObject(win) as
        | {size?: {peek?: () => [number, number] | undefined}}
        | undefined;
      const layoutSize = pres?.size?.peek?.();
      if (
        layoutSize &&
        Number.isFinite(layoutSize[0]) &&
        Number.isFinite(layoutSize[1]) &&
        layoutSize[0] > 4 &&
        layoutSize[1] > 4
      ) {
        const px = win instanceof xb.UICard ? win.pixelSize || 0.001 : 0.001;
        widthM = layoutSize[0] * px;
        heightM = layoutSize[1] * px;
      } else if (
        win instanceof xb.UICard &&
        typeof win.size.width === 'number' &&
        typeof win.size.height === 'number'
      ) {
        widthM = win.size.width;
        heightM = win.size.height;
      }

      // Never fall back to a guessed rectangle before layout resolves!
      if (widthM <= 0.01 || heightM <= 0.01) {
        entry.mesh.visible = false;
        continue;
      }

      const wantPill = heightM < 0.06;
      if (entry.isPill !== wantPill) {
        entry.isPill = wantPill;
        entry.mesh.geometry = wantPill
          ? this.pillDepthPlaneGeo
          : this.cardDepthPlaneGeo;
      }

      win.updateWorldMatrix(true, false);
      if (
        !entry.initialized ||
        !entry.lastMatrix.equals(win.matrixWorld) ||
        Math.abs(widthM - entry.lastWidth) > 0.001 ||
        Math.abs(heightM - entry.lastHeight) > 0.001
      ) {
        entry.initialized = true;
        entry.lastMatrix.copy(win.matrixWorld);
        entry.lastWidth = widthM;
        entry.lastHeight = heightM;
        win.matrixWorld.decompose(_posTmp, _quatTmp, _scaleTmp);
        // Coplanar with the card (positive polygonOffset pushes depth slightly
        // away from camera on both front and back sides with zero z-fighting).
        entry.mesh.position.copy(_posTmp);
        entry.mesh.quaternion.copy(_quatTmp);
        entry.mesh.scale.set(
          Math.max(0.02, widthM * Math.abs(_scaleTmp.x)),
          Math.max(0.02, heightM * Math.abs(_scaleTmp.y)),
          1
        );
      }
      entry.mesh.visible = true;
    }
  }

  update(): void {
    // Always sync card depth planes so overlapping spatial windows occlude
    // each other cleanly even when hands are outside tracking FOV.
    this.syncCardDepthBackingPlanes();

    const resolved = this.resolveHands();
    this.updateRig(this.rigs.left, resolved.left);
    this.updateRig(this.rigs.right, resolved.right);
  }

  private updateHandPoseState(
    rig: SkinnedHandRig,
    xrHand: THREE.XRHandSpace | null
  ): void {
    const st = rig.pinchState;
    const joints = xrHand?.joints;
    const wrist = joints?.['wrist'];
    if (!xrHand || !joints || !wrist || !wrist.visible) {
      st.tracked = false;
      st.hasFingertips = false;
      st.pinchDistance = 1;
      return;
    }

    st.tracked = true;
    wrist.getWorldPosition(st.wristPos);
    wrist.getWorldQuaternion(st.wristQuat);

    const indexTip = joints['index-finger-tip'];
    const thumbTip = joints['thumb-tip'];
    if (indexTip?.visible && thumbTip?.visible) {
      indexTip.getWorldPosition(st.indexTip);
      thumbTip.getWorldPosition(st.thumbTip);
      st.midpoint.addVectors(st.indexTip, st.thumbTip).multiplyScalar(0.5);
      st.pinchDistance = st.indexTip.distanceTo(st.thumbTip);
      st.hasFingertips = true;
    } else {
      st.hasFingertips = false;
      st.pinchDistance = 1;
    }

    const indexMeta = joints['index-finger-metacarpal'];
    const middleMeta = joints['middle-finger-metacarpal'];
    const pinkyMeta = joints['pinky-finger-metacarpal'];
    if (indexMeta?.visible && middleMeta?.visible && pinkyMeta?.visible) {
      indexMeta.getWorldPosition(_indexMetaPos);
      middleMeta.getWorldPosition(_middleMetaPos);
      pinkyMeta.getWorldPosition(_pinkyMetaPos);

      // True center of palm for interior object grabbing
      st.palmCenter
        .copy(st.wristPos)
        .lerp(_middleMetaPos, 0.72);

      st.forwardDir.subVectors(_middleMetaPos, st.wristPos);
      if (st.forwardDir.lengthSq() > 1e-6) {
        st.forwardDir.normalize();
      }
      st.acrossDir.subVectors(_indexMetaPos, _pinkyMetaPos);
      if (st.acrossDir.lengthSq() > 1e-6) {
        st.acrossDir.normalize();
        if (rig.side === 'left') {
          st.palmNormal.crossVectors(st.forwardDir, st.acrossDir);
        } else {
          st.palmNormal.crossVectors(st.acrossDir, st.forwardDir);
        }
        if (st.palmNormal.lengthSq() > 1e-6) {
          st.palmNormal.normalize();
        }
      }
    } else {
      st.palmCenter.copy(st.hasFingertips ? st.midpoint : st.wristPos);
      st.forwardDir.set(0, 0, -1).applyQuaternion(st.wristQuat).normalize();
      st.palmNormal.set(0, -1, 0).applyQuaternion(st.wristQuat).normalize();
      st.acrossDir.set(1, 0, 0).applyQuaternion(st.wristQuat).normalize();
    }
  }

  private updateRig(
    rig: SkinnedHandRig,
    xrHand: THREE.XRHandSpace | null
  ): void {
    rig.lastXrHand = xrHand;
    this.updateHandPoseState(rig, xrHand);

    if (
      !xrHand ||
      !rig.modelRoot ||
      !rig.visualMesh ||
      !rig.depthPrePassMesh
    ) {
      rig.group.visible = false;
      return;
    }

    const joints = xrHand.joints;
    const wrist = joints?.['wrist'];
    if (!joints || !wrist || !wrist.visible) {
      rig.group.visible = false;
      return;
    }

    xrHand.updateWorldMatrix(true, false);
    xrHand.matrixWorld.decompose(_posTmp, _quatTmp, _scaleTmp);
    rig.group.position.copy(_posTmp);
    rig.group.quaternion.copy(_quatTmp);
    rig.group.scale.copy(_scaleTmp);

    let updatedBones = 0;
    for (let i = 0; i < rig.bones.length; i++) {
      const {jointName, bone} = rig.bones[i];
      const xrJoint = joints[jointName];
      if (xrJoint && xrJoint.visible) {
        bone.position.copy(xrJoint.position);
        bone.quaternion.copy(xrJoint.quaternion);
        updatedBones++;
      }
    }

    const shouldRender = updatedBones >= 5;
    rig.group.visible = shouldRender;
    rig.visualMesh.visible = shouldRender;
    rig.depthPrePassMesh.visible = shouldRender;
  }

  dispose(): void {
    this.disposed = true;
    this.handDepthPrePassMat.dispose();
    this.handPartialOccludeMat.dispose();
    this.cardDepthPlaneGeo.dispose();
    this.pillDepthPlaneGeo.dispose();
    this.cardDepthPlaneMat.dispose();
    this.cardDepthPlanes.clear();
    for (const side of ['left', 'right'] as HandSide[]) {
      const rig = this.rigs[side];
      if (rig.visualMesh) {
        rig.visualMesh.geometry.dispose();
      }
    }
  }
}
