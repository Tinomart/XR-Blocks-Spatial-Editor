import * as THREE from 'three';

import type {EditableEntity} from '../types';

export const PLAYER_SPAWN_ENTITY_ID = '__player_spawn__';

const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
const NOOP_RAYCAST = (): void => {};

/**
 * Stylized low-poly human mannequin & camera-direction frustum representing
 * the Player Spawn location in `Free Form` and `Teleport` movement modes.
 *
 * - Origin `(0, 0, 0)` of this Group is at the player's **feet** (`y = 0`).
 * - Eye level is at `y = 1.60m`, facing local `-Z` (standard Three.js/WebXR
 *   camera forward).
 * - Selectable, movable, and rotatable with gizmo, rays, or direct hands.
 * - Entering `Player` movement mode or pressing `Play` teleports the user's
 *   feet and gaze directly to this spawn pose.
 */
export class PlayerSpawnAvatar extends THREE.Group {
  private readonly disposableGeos: THREE.BufferGeometry[] = [];
  private readonly disposableMats: THREE.Material[] = [];
  private readonly pickableMeshes: THREE.Mesh[] = [];
  private spawnVisible = true;

  constructor() {
    super();
    this.name = 'PlayerSpawn';

    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x0c4a6e,
      emissiveIntensity: 0.32,
      roughness: 0.42,
      metalness: 0.18,
      transparent: true,
      opacity: 0.84,
    });

    const accentMat = new THREE.MeshStandardMaterial({
      color: 0xe0f2fe,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.65,
      roughness: 0.25,
      metalness: 0.35,
    });

    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    const frustumMat = new THREE.LineBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });

    this.disposableMats.push(bodyMat, accentMat, ringMat, frustumMat);

    // 1. Floor footprint ring at y = 0 (player's feet)
    const footRingGeo = new THREE.RingGeometry(0.2, 0.245, 32);
    footRingGeo.rotateX(-Math.PI / 2);
    const footRing = new THREE.Mesh(footRingGeo, ringMat);
    footRing.position.y = 0.004;
    this.add(footRing);

    // Floor forward direction arrow at feet
    const floorArrowShape = new THREE.Shape();
    floorArrowShape.moveTo(0, 0.36);
    floorArrowShape.lineTo(0.09, 0.24);
    floorArrowShape.lineTo(-0.09, 0.24);
    floorArrowShape.closePath();
    const floorArrowGeo = new THREE.ShapeGeometry(floorArrowShape);
    floorArrowGeo.rotateX(-Math.PI / 2);
    // RotateX(-PI/2) maps +Y shape coords to -Z world forward!
    const floorArrow = new THREE.Mesh(floorArrowGeo, ringMat);
    floorArrow.position.y = 0.005;
    this.add(floorArrow);

    // 2. Stylized Mannequin Legs (left & right slender tapered cylinders)
    const legGeo = new THREE.CylinderGeometry(0.055, 0.042, 0.84, 12);
    const leftLeg = new THREE.Mesh(legGeo, bodyMat);
    leftLeg.position.set(-0.09, 0.42, 0);
    const rightLeg = new THREE.Mesh(legGeo, bodyMat);
    rightLeg.position.set(0.09, 0.42, 0);
    this.add(leftLeg, rightLeg);

    // 3. Pelvis / Torso (tapered mannequin bust)
    const torsoGeo = new THREE.CylinderGeometry(0.165, 0.125, 0.56, 14);
    const torso = new THREE.Mesh(torsoGeo, bodyMat);
    torso.position.set(0, 1.12, 0);
    this.add(torso);

    // Shoulders capsule bar
    const shoulderGeo = new THREE.CapsuleGeometry(0.062, 0.28, 6, 12);
    shoulderGeo.rotateZ(Math.PI / 2);
    const shoulders = new THREE.Mesh(shoulderGeo, bodyMat);
    shoulders.position.set(0, 1.38, 0);
    this.add(shoulders);

    // 4. Stylized Arms at sides
    const armGeo = new THREE.CylinderGeometry(0.042, 0.034, 0.54, 10);
    const leftArm = new THREE.Mesh(armGeo, bodyMat);
    leftArm.position.set(-0.21, 1.11, 0);
    leftArm.rotation.z = -0.07;
    const rightArm = new THREE.Mesh(armGeo, bodyMat);
    rightArm.position.set(0.21, 1.11, 0);
    rightArm.rotation.z = 0.07;
    this.add(leftArm, rightArm);

    // 5. Neck & Head (eye level ~1.60m)
    const neckGeo = new THREE.CylinderGeometry(0.046, 0.052, 0.1, 10);
    const neck = new THREE.Mesh(neckGeo, bodyMat);
    neck.position.set(0, 1.45, 0);
    this.add(neck);

    const headGeo = new THREE.SphereGeometry(0.112, 16, 14);
    headGeo.scale(0.92, 1.1, 1.0);
    const head = new THREE.Mesh(headGeo, bodyMat);
    head.position.set(0, 1.6, 0);
    this.add(head);

    // 6. Glowing XR Headset Visor facing -Z
    const visorGeo = new THREE.BoxGeometry(0.165, 0.074, 0.055);
    const visor = new THREE.Mesh(visorGeo, accentMat);
    visor.position.set(0, 1.605, -0.095);
    this.add(visor);

    // 7. Camera View Direction Frustum + Forward Gaze Arrow from eye level (-Z)
    const fNear = -0.13;
    const fFar = -0.58;
    const fw = 0.22;
    const fh = 0.14;
    const eyeY = 1.605;
    const frustumPts = [
      // Four rays from visor corners to far plane
      0, eyeY, fNear, -fw, eyeY + fh, fFar,
      0, eyeY, fNear, fw, eyeY + fh, fFar,
      0, eyeY, fNear, fw, eyeY - fh, fFar,
      0, eyeY, fNear, -fw, eyeY - fh, fFar,
      // Far frustum rectangle
      -fw, eyeY + fh, fFar, fw, eyeY + fh, fFar,
      fw, eyeY + fh, fFar, fw, eyeY - fh, fFar,
      fw, eyeY - fh, fFar, -fw, eyeY - fh, fFar,
      -fw, eyeY - fh, fFar, -fw, eyeY + fh, fFar,
      // Central gaze ray
      0, eyeY, fNear, 0, eyeY, fFar - 0.14,
      // Gaze arrowhead
      0, eyeY, fFar - 0.14, -0.04, eyeY, fFar - 0.06,
      0, eyeY, fFar - 0.14, 0.04, eyeY, fFar - 0.06,
    ];
    const frustumGeo = new THREE.BufferGeometry();
    frustumGeo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(frustumPts, 3)
    );
    const frustumLines = new THREE.LineSegments(frustumGeo, frustumMat);
    frustumLines.xb = {pointerEvents: 'none'};
    frustumLines.raycast = NOOP_RAYCAST;
    this.add(frustumLines);

    this.pickableMeshes.push(
      footRing,
      floorArrow,
      leftLeg,
      rightLeg,
      torso,
      shoulders,
      leftArm,
      rightArm,
      neck,
      head,
      visor
    );

    this.disposableGeos.push(
      footRingGeo,
      floorArrowGeo,
      legGeo,
      torsoGeo,
      shoulderGeo,
      armGeo,
      neckGeo,
      headGeo,
      visorGeo,
      frustumGeo
    );

    this.resetPose();
    this.setSpawnVisible(false);
  }

  /**
   * Toggles visibility, XR Blocks `pointerEvents`, and Three.js `raycast`
   * atomically so a hidden Player Spawn indicator can NEVER intercept rays,
   * stop controller beams, or be accidentally selected while standing inside it.
   */
  setSpawnVisible(visible: boolean): void {
    if (this.spawnVisible === visible && this.visible === visible) {
      return;
    }
    this.spawnVisible = visible;
    this.visible = visible;
    this.xb = visible ? undefined : {pointerEvents: 'none'};
    const rc = visible ? THREE.Mesh.prototype.raycast : NOOP_RAYCAST;
    for (let i = 0; i < this.pickableMeshes.length; i++) {
      const m = this.pickableMeshes[i];
      m.xb = visible ? undefined : {pointerEvents: 'none'};
      m.raycast = rc;
    }
  }

  /**
   * Default player spawn: world origin `(0, 0, 0)` facing `-Z` (toward the scene).
   */
  resetPose(): void {
    this.position.set(0, 0, 0);
    this.rotation.set(0, 0, 0);
    this.scale.set(1, 1, 1);
  }

  /**
   * Returns the spawn feet position and Y-axis heading yaw in `worldStage`
   * local coordinates.
   */
  getSpawnPose(): {position: THREE.Vector3; yaw: number} {
    _euler.setFromQuaternion(this.quaternion, 'YXZ');
    return {
      position: this.position.clone(),
      yaw: _euler.y,
    };
  }

  createEditableEntity(): EditableEntity {
    return {
      id: PLAYER_SPAWN_ENTITY_ID,
      index: -1,
      label: 'Player Spawn',
      identifier: null,
      object: this,
      parentId: null,
      childrenIds: [],
      rootId: PLAYER_SPAWN_ENTITY_ID,
      depth: 0,
      hierarchyKey: PLAYER_SPAWN_ENTITY_ID,
      isCard: false,
      hasModel: true,
      iconKind: null,
      initialPose: {
        position: new THREE.Vector3(0, 0, 0),
        rotation: new THREE.Euler(0, 0, 0),
        scale: new THREE.Vector3(1, 1, 1),
      },
    };
  }

  dispose(): void {
    for (const g of this.disposableGeos) g.dispose();
    for (const m of this.disposableMats) m.dispose();
  }
}
