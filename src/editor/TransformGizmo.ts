import * as THREE from 'three';
import * as xb from 'xrblocks';

export type GizmoMode = 'translate' | 'rotate' | 'scale';
export type GizmoAxis = 'x' | 'y' | 'z' | 'all';

export interface GizmoHandleMeta {
  mode: GizmoMode;
  axis: GizmoAxis;
  baseColor: number;
  hoverColor: number;
  hitBox?: THREE.Box3;
}

export interface GizmoSnapConfig {
  enabled: boolean;
  gridSize: number;
  angleSnapDeg: number;
}

interface GizmoDragSession {
  handle: THREE.Object3D;
  meta: GizmoHandleMeta;
  target: THREE.Object3D;
  originWorld: THREE.Vector3;
  axisWorld: THREE.Vector3;
  plane: THREE.Plane;
  startHitPoint: THREE.Vector3;
  startVector: THREE.Vector3;
  startLocalPos: THREE.Vector3;
  startWorldPos: THREE.Vector3;
  startWorldQuat: THREE.Quaternion;
  startScale: THREE.Vector3;
  startGrabHandPos: THREE.Vector3;
  startGrabDist: number;
  startPlaneDist: number;
  startBoxCenterOffset: THREE.Vector3;
  gizmoScale: number;
  changed: boolean;
}

const AXIS_COLORS: Record<'x' | 'y' | 'z', number> = {
  x: 0xe53935,
  y: 0x16a34a,
  z: 0x2563eb,
};

const AXIS_HOVER_COLORS: Record<'x' | 'y' | 'z', number> = {
  x: 0xff7b73,
  y: 0x6ee7b7,
  z: 0x93c5fd,
};

const _box = new THREE.Box3();
const _size = new THREE.Vector3();
const _center = new THREE.Vector3();
const _worldPos = new THREE.Vector3();
const _worldScale = new THREE.Vector3();
const _worldQuat = new THREE.Quaternion();
const _toEye = new THREE.Vector3();
const _planeNormal = new THREE.Vector3();
const _hit = new THREE.Vector3();
const _delta = new THREE.Vector3();
const _vecA = new THREE.Vector3();
const _cross = new THREE.Vector3();
const _deltaQuat = new THREE.Quaternion();
const _newWorldQuat = new THREE.Quaternion();
const _parentQuatInv = new THREE.Quaternion();
const _clampedPt = new THREE.Vector3();
const _localPt = new THREE.Vector3();
const _rayInvMat = new THREE.Matrix4();
const _localRay = new THREE.Ray();
const _localHit = new THREE.Vector3();
const _worldHit = new THREE.Vector3();
const _ringPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
const _ringClosest = new THREE.Vector3();
const _ringDirXY = new THREE.Vector3();
const _targetInvMat = new THREE.Matrix4();
const _relMat = new THREE.Matrix4();
const _meshBox = new THREE.Box3();

const RING_MAJOR_RADIUS = 0.74;
const RING_VISUAL_TUBE_RADIUS = 0.036;
const RING_HIT_HALF_BAND = 0.042;

// Tight hitboxes matching the visible handle geometry.
// Note: shaft starts at y = -0.12 (outer portion outside object bounds) so
// the inner root buried inside small objects never steals clicks or grabs.
const SHAFT_HIT_BOX = new THREE.Box3(
  new THREE.Vector3(-0.032, -0.12, -0.032),
  new THREE.Vector3(0.032, 0.39, 0.032)
);
const CONE_HIT_BOX = new THREE.Box3(
  new THREE.Vector3(-0.075, -0.12, -0.075),
  new THREE.Vector3(0.075, 0.12, 0.075)
);
const SCALE_CUBE_HIT_BOX = new THREE.Box3(
  new THREE.Vector3(-0.06, -0.06, -0.06),
  new THREE.Vector3(0.06, 0.06, 0.06)
);
const CENTER_CUBE_HIT_BOX = new THREE.Box3(
  new THREE.Vector3(-0.07, -0.07, -0.07),
  new THREE.Vector3(0.07, 0.07, 0.07)
);

function raycastAnalyticBox(
  mesh: THREE.Mesh,
  box: THREE.Box3,
  raycaster: THREE.Raycaster,
  intersects: THREE.Intersection[]
): void {
  if (!mesh.visible) return;
  if (Math.abs(mesh.matrixWorld.determinant()) < 1e-12) return;
  _rayInvMat.copy(mesh.matrixWorld).invert();
  _localRay.copy(raycaster.ray).applyMatrix4(_rayInvMat);
  if (!_localRay.intersectBox(box, _localHit)) return;
  _worldHit.copy(_localHit).applyMatrix4(mesh.matrixWorld);
  const distance = raycaster.ray.origin.distanceTo(_worldHit);
  if (distance < raycaster.near || distance > raycaster.far) return;
  intersects.push({
    distance,
    point: _worldHit.clone(),
    object: mesh,
  });
}

function raycastAnalyticTorusRing(
  mesh: THREE.Mesh,
  raycaster: THREE.Raycaster,
  intersects: THREE.Intersection[]
): void {
  if (!mesh.visible) return;
  if (Math.abs(mesh.matrixWorld.determinant()) < 1e-12) return;
  _rayInvMat.copy(mesh.matrixWorld).invert();
  _localRay.copy(raycaster.ray).applyMatrix4(_rayInvMat);

  let hitFound = false;

  // Primary: fast ray-plane z=0 intersection when not nearly coplanar with ring
  if (Math.abs(_localRay.direction.z) > 0.08) {
    if (_localRay.intersectPlane(_ringPlane, _localHit)) {
      const radial = Math.hypot(_localHit.x, _localHit.y);
      if (Math.abs(radial - RING_MAJOR_RADIUS) <= RING_HIT_HALF_BAND) {
        hitFound = true;
      }
    }
  }

  // Fallback for grazing rays nearly coplanar with the ring plane:
  // test closest point on ray to the ring circle in XY.
  if (!hitFound) {
    const tPlane =
      Math.abs(_localRay.direction.z) > 1e-5
        ? -_localRay.origin.z / _localRay.direction.z
        : 0;
    const tOrigin = Math.max(0, -_localRay.origin.dot(_localRay.direction));
    const tCenter = tPlane > 0 ? tPlane : tOrigin;
    _ringClosest
      .copy(_localRay.origin)
      .addScaledVector(_localRay.direction, Math.max(0, tCenter));
    const rLen = Math.hypot(_ringClosest.x, _ringClosest.y);
    if (rLen > 1e-4) {
      _ringDirXY.set(
        (_ringClosest.x / rLen) * RING_MAJOR_RADIUS,
        (_ringClosest.y / rLen) * RING_MAJOR_RADIUS,
        0
      );
      _localRay.closestPointToPoint(_ringDirXY, _localHit);
      const radial = Math.hypot(_localHit.x, _localHit.y);
      const tubeDist = Math.hypot(radial - RING_MAJOR_RADIUS, _localHit.z);
      if (tubeDist <= RING_HIT_HALF_BAND) {
        hitFound = true;
      }
    }
  }

  if (!hitFound) return;
  _worldHit.copy(_localHit).applyMatrix4(mesh.matrixWorld);
  const distance = raycaster.ray.origin.distanceTo(_worldHit);
  if (distance < raycaster.near || distance > raycaster.far) return;
  intersects.push({
    distance,
    point: _worldHit.clone(),
    object: mesh,
  });
}

function isUIObject(object: THREE.Object3D): boolean {
  return object instanceof xb.UIElement;
}

function getLocalAxisVector(axis: GizmoAxis, out: THREE.Vector3): THREE.Vector3 {
  if (axis === 'x') return out.set(1, 0, 0);
  if (axis === 'y') return out.set(0, 1, 0);
  if (axis === 'z') return out.set(0, 0, 1);
  return out.set(0, 1, 0);
}

export class TransformGizmo extends THREE.Group {
  private readonly boxEdges: THREE.LineSegments;
  private readonly boxGeometry: THREE.EdgesGeometry;
  private readonly boxMaterial: THREE.LineBasicMaterial;
  private readonly gizmoRoot = new THREE.Group();
  private readonly handleMeshes: THREE.Mesh[] = [];
  private readonly handleRaycaster = new THREE.Raycaster();
  private readonly raycastHits: THREE.Intersection[] = [];
  private readonly disposableGeometries: THREE.BufferGeometry[] = [];
  private readonly disposableMaterials: THREE.Material[] = [];

  private target: THREE.Object3D | null = null;
  private hoveredHandle: THREE.Mesh | null = null;
  private dragSession: GizmoDragSession | null = null;
  private currentGizmoScale = 0.36;
  private suppressed = false;
  private gizmoMatricesDirty = true;
  private readonly lastSyncedTargetMatrix = new THREE.Matrix4();
  private lastSyncedTargetRef: THREE.Object3D | null = null;
  private cachedTargetLocalBox: THREE.Box3 | null = null;
  private snapConfig: GizmoSnapConfig = {
    enabled: false,
    gridSize: 0.25,
    angleSnapDeg: 15,
  };

  constructor() {
    super();
    this.name = 'XRStudioTransformGizmo';
    this.visible = false;

    // Depth-tested so hands in front of the gizmo cleanly occlude it.
    this.boxGeometry = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1));
    this.boxMaterial = new THREE.LineBasicMaterial({
      color: 0xe1e2e8,
      transparent: true,
      opacity: 0.52,
      depthTest: true,
      depthWrite: false,
    });
    this.boxEdges = new THREE.LineSegments(this.boxGeometry, this.boxMaterial);
    this.boxEdges.xb = {pointerEvents: 'none'};
    this.boxEdges.renderOrder = 8;
    this.add(this.boxEdges);

    this.gizmoRoot.name = 'GodotStyleRGBHandles';
    this.add(this.gizmoRoot);

    this.buildGodotHandles();
  }

  private createHandleMaterial(color: number): THREE.MeshBasicMaterial {
    // Opaque FrontSide MeshBasicMaterial runs in the fast early-Z opaque pass
    // with zero alpha overdraw on mobile XR GPUs (Snapdragon Adreno).
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: false,
      depthTest: true,
      depthWrite: true,
      side: THREE.FrontSide,
    });
    this.disposableMaterials.push(mat);
    return mat;
  }

  private registerHandleMesh(
    mesh: THREE.Mesh,
    mode: GizmoMode,
    axis: GizmoAxis,
    baseColor: number,
    hoverColor: number,
    hitShape: 'shaft' | 'cone' | 'ring' | 'scaleCube' | 'centerCube' = 'scaleCube'
  ): THREE.Mesh {
    const hitBox =
      hitShape === 'ring'
        ? undefined
        : hitShape === 'shaft'
          ? SHAFT_HIT_BOX
          : hitShape === 'cone'
            ? CONE_HIT_BOX
            : hitShape === 'centerCube'
              ? CENTER_CUBE_HIT_BOX
              : SCALE_CUBE_HIT_BOX;
    const meta: GizmoHandleMeta = {mode, axis, baseColor, hoverColor, hitBox};
    mesh.userData.gizmoHandle = meta;
    mesh.xb = {pointerEvents: 'auto'};
    // O(1) analytic raycast override eliminates thousands of per-frame JS
    // triangle-ray tests in both XR Blocks HitRegistry and gizmo hover checks.
    if (hitShape === 'ring') {
      mesh.raycast = (raycaster, intersects) =>
        raycastAnalyticTorusRing(mesh, raycaster, intersects);
    } else if (hitBox) {
      mesh.raycast = (raycaster, intersects) =>
        raycastAnalyticBox(mesh, hitBox, raycaster, intersects);
    }
    this.handleMeshes.push(mesh);
    this.gizmoRoot.add(mesh);
    return mesh;
  }

  private buildGodotHandles(): void {
    const shaftGeo = new THREE.CylinderGeometry(0.026, 0.026, 0.78, 8);
    const coneGeo = new THREE.ConeGeometry(0.078, 0.24, 10);
    const ringGeo = new THREE.TorusGeometry(RING_MAJOR_RADIUS, 0.036, 8, 24);
    const scaleCubeGeo = new THREE.BoxGeometry(0.114, 0.114, 0.114);
    const centerCubeGeo = new THREE.BoxGeometry(0.135, 0.135, 0.135);
    const spokeGeo = new THREE.CylinderGeometry(0.014, 0.014, 0.94, 6);

    this.disposableGeometries.push(
      shaftGeo,
      coneGeo,
      ringGeo,
      scaleCubeGeo,
      centerCubeGeo,
      spokeGeo
    );

    const axes: Array<'x' | 'y' | 'z'> = ['x', 'y', 'z'];
    for (const axis of axes) {
      const color = AXIS_COLORS[axis];
      const hoverColor = AXIS_HOVER_COLORS[axis];
      const axisDir = getLocalAxisVector(axis, new THREE.Vector3());
      const alignQuat = new THREE.Quaternion().setFromUnitVectors(
        new THREE.Vector3(0, 1, 0),
        axisDir
      );

      // 1. Translation Arrow (shaft + cone tip share one material)
      const translateMat = this.createHandleMaterial(color);
      const shaft = new THREE.Mesh(shaftGeo, translateMat);
      shaft.name = `GizmoTranslateShaft_${axis.toUpperCase()}`;
      shaft.position.copy(axisDir).multiplyScalar(0.62);
      shaft.quaternion.copy(alignQuat);
      this.registerHandleMesh(
        shaft,
        'translate',
        axis,
        color,
        hoverColor,
        'shaft'
      );

      const cone = new THREE.Mesh(coneGeo, translateMat);
      cone.name = `GizmoTranslateCone_${axis.toUpperCase()}`;
      cone.position.copy(axisDir).multiplyScalar(1.12);
      cone.quaternion.copy(alignQuat);
      this.registerHandleMesh(
        cone,
        'translate',
        axis,
        color,
        hoverColor,
        'cone'
      );

      // 2. Rotation Circle (orthogonal torus ring outside mesh bounds)
      const rotateMat = this.createHandleMaterial(color);
      const ring = new THREE.Mesh(ringGeo, rotateMat);
      ring.name = `GizmoRotateRing_${axis.toUpperCase()}`;
      if (axis === 'x') {
        ring.rotation.y = Math.PI / 2;
      } else if (axis === 'y') {
        ring.rotation.x = Math.PI / 2;
      }
      this.registerHandleMesh(ring, 'rotate', axis, color, hoverColor, 'ring');

      // 3. Axis Scale Cube (positioned clearly outside the rotation ring & object)
      const scaleMat = this.createHandleMaterial(color);
      const cube = new THREE.Mesh(scaleCubeGeo, scaleMat);
      cube.name = `GizmoScaleCube_${axis.toUpperCase()}`;
      cube.position.copy(axisDir).multiplyScalar(0.86);
      this.registerHandleMesh(
        cube,
        'scale',
        axis,
        color,
        hoverColor,
        'scaleCube'
      );
    }

    // Uniform scale corner cube (placed outside the mesh corner so depthTest:true
    // keeps it clearly visible while still letting the user's hand occlude it!)
    const diagDir = new THREE.Vector3(1, 1, 1).normalize();
    const spokeMat = this.createHandleMaterial(0x9ca3af);
    const spoke = new THREE.Mesh(spokeGeo, spokeMat);
    spoke.name = 'GizmoScaleUniformSpoke';
    spoke.position.copy(diagDir).multiplyScalar(0.47);
    spoke.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), diagDir);
    spoke.xb = {pointerEvents: 'none'};
    this.gizmoRoot.add(spoke);

    const centerMat = this.createHandleMaterial(0xdde1ea);
    const centerCube = new THREE.Mesh(centerCubeGeo, centerMat);
    centerCube.name = 'GizmoScaleCenter';
    centerCube.position.copy(diagDir).multiplyScalar(0.95);
    this.registerHandleMesh(
      centerCube,
      'scale',
      'all',
      0xdde1ea,
      0xffffff,
      'centerCube'
    );
  }

  setSuppressed(suppressed: boolean): void {
    if (this.suppressed === suppressed) return;
    this.suppressed = suppressed;
    if (suppressed) {
      this.endDrag();
      this.setHoveredHandle(undefined);
      this.visible = false;
      this.xb = {pointerEvents: 'none'};
    } else if (this.target) {
      this.visible = true;
      this.xb = {pointerEvents: 'auto'};
      this.lastSyncedTargetRef = null;
      this.syncTransforms(true);
    }
  }

  isGizmoHandle(object: THREE.Object3D | undefined): boolean {
    if (!object) return false;
    let cursor: THREE.Object3D | null = object;
    while (cursor) {
      if (cursor.userData?.gizmoHandle) return true;
      if (cursor === this) return false;
      cursor = cursor.parent;
    }
    return false;
  }

  getHandleObject(object: THREE.Object3D | undefined): THREE.Mesh | null {
    let cursor: THREE.Object3D | null = object ?? null;
    while (cursor) {
      if (cursor.userData?.gizmoHandle) return cursor as THREE.Mesh;
      if (cursor === this) return null;
      cursor = cursor.parent;
    }
    return null;
  }

  setHoveredHandle(object: THREE.Object3D | undefined): void {
    const next = this.getHandleObject(object);
    if (this.hoveredHandle === next) return;

    if (this.hoveredHandle) {
      this.applyHandleHighlight(this.hoveredHandle, false);
    }
    this.hoveredHandle = next;
    if (this.hoveredHandle) {
      this.applyHandleHighlight(this.hoveredHandle, true);
    }
  }

  private applyHandleHighlight(handle: THREE.Mesh, highlighted: boolean): void {
    const meta = handle.userData?.gizmoHandle as GizmoHandleMeta | undefined;
    if (!meta) return;
    const mat = handle.material as THREE.MeshBasicMaterial;
    const targetHex = highlighted ? meta.hoverColor : meta.baseColor;
    mat.color.setHex(targetHex);
    for (let i = 0; i < this.handleMeshes.length; i++) {
      const peer = this.handleMeshes[i];
      const peerMeta = peer.userData?.gizmoHandle as GizmoHandleMeta | undefined;
      if (
        peerMeta &&
        peerMeta.mode === meta.mode &&
        peerMeta.axis === meta.axis
      ) {
        (peer.material as THREE.MeshBasicMaterial).color.setHex(
          highlighted ? peerMeta.hoverColor : peerMeta.baseColor
        );
      }
    }
  }

  /**
   * Computes a target's bounding box ONCE in the target's own local space by
   * unioning descendant mesh geometry boundingBoxes (no per-vertex loops!).
   * Allows O(1) world-box updates during every drag frame.
   */
  private computeTargetLocalBox(target: THREE.Object3D): THREE.Box3 | null {
    if (isUIObject(target)) return null;
    target.updateWorldMatrix(true, true);
    if (Math.abs(target.matrixWorld.determinant()) < 1e-12) return null;
    _targetInvMat.copy(target.matrixWorld).invert();

    const localBox = new THREE.Box3();
    target.traverse((node) => {
      const mesh = node as THREE.Mesh;
      if (!mesh.isMesh || !mesh.visible || !mesh.geometry) return;
      if (!mesh.geometry.boundingBox) {
        mesh.geometry.computeBoundingBox();
      }
      const gBox = mesh.geometry.boundingBox;
      if (!gBox || gBox.isEmpty()) return;
      if (mesh === target) {
        localBox.union(gBox);
      } else {
        _relMat.multiplyMatrices(_targetInvMat, mesh.matrixWorld);
        _meshBox.copy(gBox).applyMatrix4(_relMat);
        localBox.union(_meshBox);
      }
    });
    return localBox.isEmpty() ? null : localBox;
  }

  setTarget(target: THREE.Object3D | null): void {
    if (this.target === target) {
      if (target) {
        this.visible = !this.suppressed;
        this.xb = {pointerEvents: this.visible ? 'auto' : 'none'};
        this.syncTransforms();
      }
      return;
    }
    this.endDrag();
    this.setHoveredHandle(undefined);
    this.target = target;
    this.cachedTargetLocalBox = target
      ? this.computeTargetLocalBox(target)
      : null;
    this.lastSyncedTargetRef = null;
    this.visible = Boolean(target) && !this.suppressed;
    this.xb = {pointerEvents: this.visible ? 'auto' : 'none'};
    if (target) {
      this.syncTransforms(true);
    }
  }

  clearTarget(): void {
    this.setTarget(null);
  }

  get isDragging(): boolean {
    return this.dragSession !== null;
  }

  getActiveDragMode(): GizmoMode | null {
    return this.dragSession?.meta.mode ?? null;
  }

  setSnapConfig(config: GizmoSnapConfig): void {
    this.snapConfig = {
      enabled: config.enabled,
      gridSize: Math.max(0.001, config.gridSize),
      angleSnapDeg: Math.max(0.1, config.angleSnapDeg),
    };
  }

  getCurrentScale(): number {
    return this.currentGizmoScale;
  }

  beginDrag(
    handleObject: THREE.Object3D,
    ray: THREE.Ray,
    grabHandPos?: THREE.Vector3
  ): boolean {
    if (!this.target || this.suppressed) return false;
    const handle = this.getHandleObject(handleObject);
    if (!handle) return false;
    const meta = handle.userData.gizmoHandle as GizmoHandleMeta;

    this.target.updateWorldMatrix(true, true);
    const originWorld = this.gizmoRoot.position.clone();
    const worldQuat = this.target.getWorldQuaternion(new THREE.Quaternion());
    const startWorldPos = this.target.getWorldPosition(new THREE.Vector3());

    const axisWorld = getLocalAxisVector(meta.axis, new THREE.Vector3())
      .applyQuaternion(worldQuat)
      .normalize();

    const plane = new THREE.Plane();
    if (meta.mode === 'rotate') {
      plane.setFromNormalAndCoplanarPoint(axisWorld, originWorld);
    } else if (meta.axis === 'all') {
      _planeNormal.copy(ray.direction).negate().normalize();
      plane.setFromNormalAndCoplanarPoint(_planeNormal, originWorld);
    } else {
      _toEye.subVectors(ray.origin, originWorld);
      _cross.crossVectors(axisWorld, _toEye);
      if (_cross.lengthSq() < 1e-6) {
        _cross.set(0, 1, 0).cross(axisWorld);
        if (_cross.lengthSq() < 1e-6) _cross.set(1, 0, 0).cross(axisWorld);
      }
      _planeNormal.crossVectors(_cross, axisWorld).normalize();
      plane.setFromNormalAndCoplanarPoint(_planeNormal, originWorld);
    }

    const startHitPoint = new THREE.Vector3();
    if (grabHandPos && meta.mode !== 'rotate') {
      plane.projectPoint(grabHandPos, startHitPoint);
    } else if (!ray.intersectPlane(plane, startHitPoint)) {
      startHitPoint.copy(originWorld).addScaledVector(axisWorld, 0.1);
    }

    const startVector = new THREE.Vector3().subVectors(
      startHitPoint,
      originWorld
    );
    startVector.addScaledVector(axisWorld, -startVector.dot(axisWorld));
    if (startVector.lengthSq() < 1e-6) {
      startVector.set(1, 0, 0);
      if (Math.abs(startVector.dot(axisWorld)) > 0.9) startVector.set(0, 0, 1);
      startVector
        .addScaledVector(axisWorld, -startVector.dot(axisWorld))
        .normalize();
    } else {
      startVector.normalize();
    }

    const startGrabHandPos = (grabHandPos ?? ray.origin).clone();
    const startGrabDist = Math.max(
      0.04,
      startGrabHandPos.distanceTo(originWorld)
    );
    const startPlaneDist = Math.max(
      0.04,
      startHitPoint.distanceTo(originWorld)
    );

    this.setHoveredHandle(handle);
    this.dragSession = {
      handle,
      meta,
      target: this.target,
      originWorld,
      axisWorld,
      plane,
      startHitPoint,
      startVector,
      startLocalPos: this.target.position.clone(),
      startWorldPos,
      startWorldQuat: worldQuat,
      startScale: this.target.scale.clone(),
      startGrabHandPos,
      startGrabDist,
      startPlaneDist,
      startBoxCenterOffset: this.boxEdges.position.clone().sub(startWorldPos),
      gizmoScale: Math.max(1e-3, this.currentGizmoScale),
      changed: false,
    };
    return true;
  }

  updateDrag(ray: THREE.Ray, grabHandPos?: THREE.Vector3): boolean {
    const session = this.dragSession;
    if (!session) return false;

    const {target, meta} = session;

    // Spatial uniform scale measures 3D distance from the grabbing hand to the
    // object center so pushing your hand forward toward the cube shrinks it and
    // pulling away in any 3D direction grows it.
    if (meta.mode === 'scale' && meta.axis === 'all') {
      const handPos = grabHandPos ?? ray.origin;
      const handMoved3D =
        handPos.distanceToSquared(session.startGrabHandPos) > 1e-6;

      let factor = 1;
      if (handMoved3D) {
        const curDist = handPos.distanceTo(session.originWorld);
        const distDelta =
          (curDist - session.startGrabDist) / Math.max(0.06, session.gizmoScale);
        factor = THREE.MathUtils.clamp(Math.exp(distDelta * 1.15), 0.05, 12.0);
      } else if (ray.intersectPlane(session.plane, _hit)) {
        const curPlaneDist = _hit.distanceTo(session.originWorld);
        const ratio = curPlaneDist / session.startPlaneDist;
        factor = THREE.MathUtils.clamp(ratio, 0.05, 12.0);
      } else {
        return false;
      }

      target.scale.copy(session.startScale).multiplyScalar(factor);
      if (this.snapConfig.enabled) {
        const step = Math.max(0.001, this.snapConfig.gridSize);
        target.scale.set(
          Math.max(0.005, Math.round(target.scale.x / step) * step),
          Math.max(0.005, Math.round(target.scale.y / step) * step),
          Math.max(0.005, Math.round(target.scale.z / step) * step)
        );
      }
      target.scale.clampScalar(0.005, 100.0);
      session.changed = true;
      this.syncTransforms();
      return true;
    }

    if (grabHandPos && meta.mode !== 'rotate') {
      session.plane.projectPoint(grabHandPos, _hit);
    } else if (!ray.intersectPlane(session.plane, _hit)) {
      return false;
    }

    if (meta.mode === 'translate') {
      _delta.subVectors(_hit, session.startHitPoint);
      const axisProj = _delta.dot(session.axisWorld);
      const nextWorldPos = _worldPos
        .copy(session.startWorldPos)
        .addScaledVector(session.axisWorld, axisProj);

      if (target.parent) {
        target.parent.updateWorldMatrix(true, false);
        target.parent.worldToLocal(nextWorldPos);
      }
      if (this.snapConfig.enabled) {
        const g = this.snapConfig.gridSize;
        nextWorldPos.set(
          Math.round(nextWorldPos.x / g) * g,
          Math.round(nextWorldPos.y / g) * g,
          Math.round(nextWorldPos.z / g) * g
        );
      }
      target.position.copy(nextWorldPos);
      session.changed = true;
    } else if (meta.mode === 'rotate') {
      _vecA.subVectors(_hit, session.originWorld);
      _vecA.addScaledVector(session.axisWorld, -_vecA.dot(session.axisWorld));
      if (_vecA.lengthSq() > 1e-6) {
        _vecA.normalize();
        _cross.crossVectors(session.startVector, _vecA);
        const sinAngle = _cross.dot(session.axisWorld);
        const cosAngle = THREE.MathUtils.clamp(
          session.startVector.dot(_vecA),
          -1,
          1
        );
        let angle = Math.atan2(sinAngle, cosAngle);
        if (this.snapConfig.enabled) {
          const stepRad = THREE.MathUtils.degToRad(this.snapConfig.angleSnapDeg);
          angle = Math.round(angle / stepRad) * stepRad;
        }
        _deltaQuat.setFromAxisAngle(session.axisWorld, angle);
        _newWorldQuat
          .copy(_deltaQuat)
          .multiply(session.startWorldQuat)
          .normalize();

        if (target.parent) {
          target.parent.updateWorldMatrix(true, false);
          target.parent.getWorldQuaternion(_parentQuatInv).invert();
          target.quaternion
            .copy(_parentQuatInv)
            .multiply(_newWorldQuat)
            .normalize();
        } else {
          target.quaternion.copy(_newWorldQuat);
        }
        session.changed = true;
      }
    } else if (meta.mode === 'scale') {
      _delta.subVectors(_hit, session.startHitPoint);
      const axisProj = _delta.dot(session.axisWorld) / session.gizmoScale;
      const factor = THREE.MathUtils.clamp(1 + axisProj * 1.35, 0.08, 8.0);
      target.scale.copy(session.startScale);
      const axisKey = meta.axis as 'x' | 'y' | 'z';
      let nextAxisScale = session.startScale[axisKey] * factor;
      if (this.snapConfig.enabled) {
        const step = Math.max(0.001, this.snapConfig.gridSize);
        nextAxisScale = Math.round(nextAxisScale / step) * step;
      }
      target.scale[axisKey] = THREE.MathUtils.clamp(nextAxisScale, 0.005, 100.0);
      session.changed = true;
    }

    this.syncTransforms();
    return session.changed;
  }

  endDrag(): boolean {
    const session = this.dragSession;
    if (!session) return false;
    this.dragSession = null;
    this.setHoveredHandle(undefined);
    return session.changed;
  }

  syncTransforms(force = false): void {
    if (!this.target || this.suppressed) {
      this.visible = false;
      this.lastSyncedTargetRef = null;
      return;
    }

    this.visible = true;
    this.target.updateWorldMatrix(true, false);

    // Skip bounding-box recomputation on idle frames when target did not move
    if (
      !force &&
      this.lastSyncedTargetRef === this.target &&
      this.lastSyncedTargetMatrix.equals(this.target.matrixWorld)
    ) {
      return;
    }
    this.lastSyncedTargetRef = this.target;
    this.lastSyncedTargetMatrix.copy(this.target.matrixWorld);

    this.target.getWorldPosition(_worldPos);

    // Ultra-fast O(1) path during pure translation drag: rotation & scale never change!
    if (
      !force &&
      this.dragSession &&
      this.dragSession.target === this.target &&
      this.dragSession.meta.mode === 'translate'
    ) {
      this.boxEdges.position
        .copy(_worldPos)
        .add(this.dragSession.startBoxCenterOffset);
      this.gizmoRoot.position.copy(this.boxEdges.position);
      this.gizmoMatricesDirty = true;
      return;
    }

    this.target.getWorldQuaternion(_worldQuat);
    this.target.getWorldScale(_worldScale);

    let localBox: THREE.Box3 | null = null;
    if (!isUIObject(this.target)) {
      if (this.cachedTargetLocalBox) {
        localBox = this.cachedTargetLocalBox;
      } else {
        const singleMesh = this.target as THREE.Mesh;
        if (
          singleMesh.isMesh &&
          singleMesh.geometry &&
          singleMesh.children.length === 0
        ) {
          if (!singleMesh.geometry.boundingBox) {
            singleMesh.geometry.computeBoundingBox();
          }
          localBox = singleMesh.geometry.boundingBox;
        }
      }
    }

    if (!localBox || localBox.isEmpty()) {
      this.boxEdges.position.copy(_worldPos);
      this.boxEdges.quaternion.copy(_worldQuat);
      const worldUnitScale = Math.max(
        1e-3,
        Math.max(
          Math.abs(_worldScale.x),
          Math.abs(_worldScale.y),
          Math.abs(_worldScale.z)
        )
      );
      if (this.target instanceof xb.UICard) {
        const width =
          (typeof this.target.size.width === 'number'
            ? this.target.size.width
            : 0.48) * Math.abs(_worldScale.x);
        const height =
          (typeof this.target.size.height === 'number'
            ? this.target.size.height
            : 0.32) * Math.abs(_worldScale.y);
        const pad = Math.min(0.03, Math.max(width, height) * 0.05);
        this.boxEdges.scale.set(
          Math.max(1e-3, width + pad),
          Math.max(1e-3, height + pad),
          Math.max(1e-3, 0.03 * worldUnitScale)
        );
        const boundingRadius = 0.5 * Math.hypot(width, height, 0.03 * worldUnitScale);
        this.currentGizmoScale = Math.max(
          1e-3,
          (boundingRadius * 1.16) / RING_MAJOR_RADIUS
        );
      } else {
        this.boxEdges.scale.setScalar(0.18 * worldUnitScale);
        this.currentGizmoScale = 0.28 * worldUnitScale;
      }
      this.gizmoRoot.position.copy(_worldPos);
      this.gizmoRoot.quaternion.copy(_worldQuat);
      this.gizmoRoot.scale.setScalar(this.currentGizmoScale);
      this.gizmoMatricesDirty = true;
      return;
    }

    // Rotation-invariant oriented bounding box: uses local box * worldScale so
    // rotating an object NEVER changes the gizmo size, scaling the world scales
    // the gizmo 1:1 with NO artificial min/max clamp, and the rotation rings
    // ALWAYS cleanly enclose the entire object bounding sphere!
    localBox.getCenter(_center);
    localBox.getSize(_size);
    _center.applyMatrix4(this.target.matrixWorld);

    const obbX = _size.x * Math.abs(_worldScale.x);
    const obbY = _size.y * Math.abs(_worldScale.y);
    const obbZ = _size.z * Math.abs(_worldScale.z);
    const maxDim = Math.max(obbX, obbY, obbZ, 1e-4);
    const pad = Math.min(0.035, maxDim * 0.06);

    this.boxEdges.position.copy(_center);
    this.boxEdges.quaternion.copy(_worldQuat);
    this.boxEdges.scale.set(
      Math.max(1e-4, obbX + pad),
      Math.max(1e-4, obbY + pad),
      Math.max(1e-4, obbZ + pad)
    );

    const boundingRadius = 0.5 * Math.hypot(obbX, obbY, obbZ);
    this.currentGizmoScale = Math.max(
      1e-3,
      (boundingRadius * 1.18) / RING_MAJOR_RADIUS
    );
    this.gizmoRoot.position.copy(_center);
    this.gizmoRoot.quaternion.copy(_worldQuat);
    this.gizmoRoot.scale.setScalar(this.currentGizmoScale);
    this.gizmoMatricesDirty = true;
  }

  private ensureGizmoMatrices(): void {
    if (!this.gizmoMatricesDirty) return;
    this.gizmoRoot.updateWorldMatrix(true, true);
    this.gizmoMatricesDirty = false;
  }

  raycastHandleWithDistance(
    ray: THREE.Ray
  ): {handle: THREE.Mesh; distance: number} | null {
    if (!this.visible || !this.target || this.suppressed) return null;
    this.ensureGizmoMatrices();
    this.handleRaycaster.ray.copy(ray);
    const hits = this.raycastHits;
    hits.length = 0;
    for (let i = 0; i < this.handleMeshes.length; i++) {
      this.handleMeshes[i].raycast(this.handleRaycaster, hits);
    }
    if (hits.length === 0) return null;
    let best = hits[0];
    for (let i = 1; i < hits.length; i++) {
      if (hits[i].distance < best.distance) {
        best = hits[i];
      }
    }
    const result = {
      handle: best.object as THREE.Mesh,
      distance: best.distance,
    };
    hits.length = 0;
    return result;
  }

  raycastHandle(ray: THREE.Ray): THREE.Mesh | null {
    return this.raycastHandleWithDistance(ray)?.handle ?? null;
  }

  /**
   * Strict surface-distance fingertip lookup: only matches a gizmo handle when
   * the pinch midpoint is directly touching (or within ~1.4cm of) that handle's
   * visible geometry, scaling down cleanly on small objects so grabbing small
   * objects never accidentally steals the gizmo.
   */
  findNearestHandle(
    pointWorld: THREE.Vector3,
    maxDist = 0.016
  ): THREE.Mesh | null {
    if (!this.visible || !this.target || this.suppressed) return null;
    this.ensureGizmoMatrices();

    const scale = Math.max(1e-4, this.currentGizmoScale);
    const effectiveMaxDist = Math.min(maxDist, Math.max(0.008, scale * 0.14));

    let best: THREE.Mesh | null = null;
    let bestDist = effectiveMaxDist;

    for (let i = 0; i < this.handleMeshes.length; i++) {
      const handle = this.handleMeshes[i];
      const meta = handle.userData?.gizmoHandle as GizmoHandleMeta | undefined;
      if (!meta) continue;

      _localPt.copy(pointWorld);
      handle.worldToLocal(_localPt);

      let dist: number;
      if (meta.mode === 'rotate') {
        const radial = Math.hypot(_localPt.x, _localPt.y);
        const tubeDist = Math.hypot(radial - RING_MAJOR_RADIUS, _localPt.z);
        dist = Math.max(0, tubeDist - RING_VISUAL_TUBE_RADIUS) * scale;
      } else if (meta.hitBox) {
        _clampedPt.copy(_localPt).clamp(meta.hitBox.min, meta.hitBox.max);
        dist = _localPt.distanceTo(_clampedPt) * scale;
      } else {
        dist = _localPt.length() * scale;
      }

      if (dist < bestDist) {
        bestDist = dist;
        best = handle;
      }
    }

    return best;
  }

  dispose(): void {
    this.clearTarget();
    this.boxGeometry.dispose();
    this.boxMaterial.dispose();
    for (const geo of this.disposableGeometries) geo.dispose();
    for (const mat of this.disposableMaterials) mat.dispose();
  }
}
