import * as THREE from 'three';
import * as xb from 'xrblocks';

const DEFAULT_TELEPORT_DIST_M = 2.2;
const MIN_TELEPORT_DIST_M = 0.45;
const MAX_TELEPORT_DIST_M = 14.0;
const HAND_DEPTH_TO_TELEPORT_GAIN = 5.5;

const _upAxis = new THREE.Vector3(0, 1, 0);
const _handDelta = new THREE.Vector3();
const _beamDir = new THREE.Vector3();
const _beamMid = new THREE.Vector3();

/**
 * Free Move locomotion & teleport beam controller.
 *
 * When enabled:
 *  - Pauses room-based depth/world mesh updates so the user can freely move
 *    around large scenes beyond their physical room bounds.
 *  - Pointing and pinching in empty air or on locked objects projects a live
 *    teleport beam. Pushing your hand forward lengthens the teleport distance;
 *    pulling back shortens it. Releasing pinch teleports you there.
 */
export class FreeMoveController extends THREE.Group {
  private readonly beamMesh: THREE.Mesh;
  private readonly targetRing: THREE.Mesh;
  private readonly targetCore: THREE.Mesh;
  private readonly disposableGeos: THREE.BufferGeometry[] = [];
  private readonly disposableMats: THREE.Material[] = [];

  private enabled = false;
  private prevProjectOnDepthMesh = false;
  private prevWorldVisible: boolean | null = null;
  private prevWorldUpdateFn: (() => void) | null = null;

  private activeController: xb.Controller | null = null;
  private startHandPos = new THREE.Vector3();
  private startForwardAxis = new THREE.Vector3(0, 0, -1);
  private baseDistance = DEFAULT_TELEPORT_DIST_M;
  private currentDistance = DEFAULT_TELEPORT_DIST_M;
  private readonly currentTarget = new THREE.Vector3();

  constructor() {
    super();
    this.name = 'FreeMoveTeleportRig';
    this.visible = false;
    this.xb = {pointerEvents: 'none'};

    const beamGeo = new THREE.CylinderGeometry(0.005, 0.009, 1, 12);
    const beamMat = new THREE.MeshBasicMaterial({
      color: 0x93c5fd,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });
    this.beamMesh = new THREE.Mesh(beamGeo, beamMat);
    this.beamMesh.xb = {pointerEvents: 'none'};
    this.beamMesh.renderOrder = 20;

    const ringGeo = new THREE.TorusGeometry(0.22, 0.012, 12, 48);
    ringGeo.rotateX(Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xe1e2e8,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    this.targetRing = new THREE.Mesh(ringGeo, ringMat);
    this.targetRing.xb = {pointerEvents: 'none'};
    this.targetRing.renderOrder = 21;

    const coreGeo = new THREE.SphereGeometry(0.036, 16, 16);
    const coreMat = new THREE.MeshBasicMaterial({
      color: 0x60a5fa,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });
    this.targetCore = new THREE.Mesh(coreGeo, coreMat);
    this.targetCore.xb = {pointerEvents: 'none'};
    this.targetCore.renderOrder = 21;

    this.add(this.beamMesh, this.targetRing, this.targetCore);
    this.disposableGeos.push(beamGeo, ringGeo, coreGeo);
    this.disposableMats.push(beamMat, ringMat, coreMat);
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  get isAiming(): boolean {
    return this.activeController !== null;
  }

  get aimController(): xb.Controller | null {
    return this.activeController;
  }

  setEnabled(next: boolean): void {
    if (this.enabled === next) return;
    this.enabled = next;

    if (!next) {
      this.cancelAim();
    }

    const coreAny = xb.core as unknown as {
      options?: {reticles?: {projectOnDepthMesh?: boolean}};
      world?: THREE.Object3D & {update?: () => void; enabled?: boolean};
      depth?: {enabled?: boolean};
    };

    if (next) {
      if (coreAny.options?.reticles) {
        this.prevProjectOnDepthMesh = Boolean(
          coreAny.options.reticles.projectOnDepthMesh
        );
        coreAny.options.reticles.projectOnDepthMesh = false;
      }
      if (coreAny.world) {
        this.prevWorldVisible = coreAny.world.visible;
        if (typeof coreAny.world.update === 'function' && !this.prevWorldUpdateFn) {
          this.prevWorldUpdateFn = coreAny.world.update;
          coreAny.world.update = () => {};
        }
      }
      if (coreAny.depth && 'enabled' in coreAny.depth) {
        coreAny.depth.enabled = false;
      }
    } else {
      if (coreAny.options?.reticles) {
        coreAny.options.reticles.projectOnDepthMesh = this.prevProjectOnDepthMesh;
      }
      if (coreAny.world) {
        if (this.prevWorldVisible !== null) {
          coreAny.world.visible = this.prevWorldVisible;
          this.prevWorldVisible = null;
        }
        if (this.prevWorldUpdateFn) {
          coreAny.world.update = this.prevWorldUpdateFn;
          this.prevWorldUpdateFn = null;
        }
      }
      if (coreAny.depth && 'enabled' in coreAny.depth) {
        coreAny.depth.enabled = true;
      }
    }
  }

  beginAim(
    controller: xb.Controller,
    ray: THREE.Ray,
    initialDistance = DEFAULT_TELEPORT_DIST_M
  ): void {
    if (!this.enabled) return;
    this.activeController = controller;
    this.startHandPos.copy(ray.origin);
    this.startForwardAxis.copy(ray.direction).normalize();
    this.baseDistance = THREE.MathUtils.clamp(
      initialDistance,
      MIN_TELEPORT_DIST_M,
      MAX_TELEPORT_DIST_M
    );
    this.currentDistance = this.baseDistance;
    this.visible = true;
    this.updateAim(ray);
  }

  updateAim(ray: THREE.Ray): void {
    if (!this.activeController || !this.enabled) return;

    _handDelta.subVectors(ray.origin, this.startHandPos);
    const forwardPush = _handDelta.dot(this.startForwardAxis);
    this.currentDistance = THREE.MathUtils.clamp(
      this.baseDistance + forwardPush * HAND_DEPTH_TO_TELEPORT_GAIN,
      MIN_TELEPORT_DIST_M,
      MAX_TELEPORT_DIST_M
    );

    this.currentTarget
      .copy(ray.origin)
      .addScaledVector(ray.direction, this.currentDistance);

    _beamDir.subVectors(this.currentTarget, ray.origin);
    const len = Math.max(0.05, _beamDir.length());
    _beamDir.divideScalar(len);
    _beamMid.copy(ray.origin).addScaledVector(_beamDir, len * 0.5);

    this.beamMesh.position.copy(_beamMid);
    this.beamMesh.scale.set(1, len, 1);
    this.beamMesh.quaternion.setFromUnitVectors(_upAxis, _beamDir);

    this.targetRing.position.copy(this.currentTarget);
    this.targetCore.position.copy(this.currentTarget);
  }

  endAim(): THREE.Vector3 | null {
    if (!this.activeController) return null;
    this.activeController = null;
    this.visible = false;
    return this.currentTarget.clone();
  }

  cancelAim(): void {
    this.activeController = null;
    this.visible = false;
  }

  dispose(): void {
    this.setEnabled(false);
    for (const g of this.disposableGeos) g.dispose();
    for (const m of this.disposableMats) m.dispose();
  }
}
