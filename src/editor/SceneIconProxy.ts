import * as THREE from 'three';
import * as xb from 'xrblocks';

import type {EditableEntity, SceneIconKind} from '../types';

interface IconEntry {
  entity: EditableEntity;
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
}

const _worldPos = new THREE.Vector3();
const _camPos = new THREE.Vector3();

function createIconTexture(kind: SceneIconKind): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  const cx = size / 2;
  const cy = size / 2;

  ctx.clearRect(0, 0, size, size);

  // Outer translucent badge circle
  const palette: Record<SceneIconKind, {ring: string; fill: string; stroke: string}> = {
    'directional-light': {
      ring: '#fbbf24',
      fill: 'rgba(15, 23, 42, 0.78)',
      stroke: '#fde68a',
    },
    'point-light': {
      ring: '#facc15',
      fill: 'rgba(15, 23, 42, 0.78)',
      stroke: '#fef08a',
    },
    'spot-light': {
      ring: '#38bdf8',
      fill: 'rgba(15, 23, 42, 0.78)',
      stroke: '#bae6fd',
    },
    'hemisphere-light': {
      ring: '#818cf8',
      fill: 'rgba(15, 23, 42, 0.78)',
      stroke: '#c7d2fe',
    },
    camera: {
      ring: '#60a5fa',
      fill: 'rgba(15, 23, 42, 0.78)',
      stroke: '#dbeafe',
    },
    empty: {
      ring: '#cbd5e1',
      fill: 'rgba(15, 23, 42, 0.74)',
      stroke: '#f8fafc',
    },
  };

  const theme = palette[kind];

  ctx.beginPath();
  ctx.arc(cx, cy, 102, 0, Math.PI * 2);
  ctx.fillStyle = theme.fill;
  ctx.fill();
  ctx.lineWidth = 10;
  ctx.strokeStyle = theme.ring;
  ctx.stroke();

  ctx.strokeStyle = theme.stroke;
  ctx.fillStyle = theme.stroke;
  ctx.lineWidth = 10;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (kind === 'directional-light') {
    // Sun core + 8 rays
    ctx.beginPath();
    ctx.arc(cx, cy, 30, 0, Math.PI * 2);
    ctx.fill();
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * 48, cy + Math.sin(a) * 48);
      ctx.lineTo(cx + Math.cos(a) * 72, cy + Math.sin(a) * 72);
      ctx.stroke();
    }
  } else if (kind === 'point-light') {
    // Lightbulb silhouette
    ctx.beginPath();
    ctx.arc(cx, cy - 14, 38, Math.PI * 0.8, Math.PI * 0.2, false);
    ctx.lineTo(cx + 18, cy + 36);
    ctx.lineTo(cx - 18, cy + 36);
    ctx.closePath();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 16, cy + 52);
    ctx.lineTo(cx + 16, cy + 52);
    ctx.moveTo(cx - 11, cy + 66);
    ctx.lineTo(cx + 11, cy + 66);
    ctx.stroke();
  } else if (kind === 'spot-light') {
    // Lamp head + cone beam
    ctx.beginPath();
    ctx.moveTo(cx - 20, cy - 52);
    ctx.lineTo(cx + 20, cy - 52);
    ctx.lineTo(cx + 30, cy - 22);
    ctx.lineTo(cx - 30, cy - 22);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(cx - 26, cy - 16);
    ctx.lineTo(cx - 58, cy + 58);
    ctx.lineTo(cx + 58, cy + 58);
    ctx.lineTo(cx + 26, cy - 16);
    ctx.stroke();
  } else if (kind === 'hemisphere-light') {
    // Split dome: sky top + ground bottom
    ctx.beginPath();
    ctx.arc(cx, cy, 52, Math.PI, 0);
    ctx.fillStyle = '#60a5fa';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy, 52, 0, Math.PI);
    ctx.fillStyle = '#c084fc';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy, 52, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 64, cy);
    ctx.lineTo(cx + 64, cy);
    ctx.stroke();
  } else if (kind === 'camera') {
    // Camera body + lens triangle
    ctx.strokeRect(cx - 60, cy - 30, 74, 60);
    ctx.beginPath();
    ctx.moveTo(cx + 16, cy - 14);
    ctx.lineTo(cx + 60, cy - 36);
    ctx.lineTo(cx + 60, cy + 36);
    ctx.lineTo(cx + 16, cy + 14);
    ctx.closePath();
    ctx.stroke();
  } else {
    // Empty transform node: 3-axis RGB crosshair + center diamond
    ctx.lineWidth = 10;
    ctx.strokeStyle = '#ff3b30';
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + 58, cy + 20);
    ctx.stroke();

    ctx.strokeStyle = '#22c55e';
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx, cy - 62);
    ctx.stroke();

    ctx.strokeStyle = '#3b82f6';
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx - 56, cy + 28);
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.arc(cx, cy, 14, 0, Math.PI * 2);
    ctx.fill();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  return texture;
}

export class SceneIconManager extends THREE.Group {
  private readonly planeGeo = new THREE.PlaneGeometry(0.15, 0.15);
  private readonly textureCache = new Map<SceneIconKind, THREE.CanvasTexture>();
  private readonly entries: IconEntry[] = [];
  private readonly raycaster = new THREE.Raycaster();
  private selectedEntityId: string | null = null;
  private worldStage: THREE.Object3D | null = null;

  constructor() {
    super();
    this.name = 'XRStudioSceneIcons';
  }

  setWorldStage(stage: THREE.Object3D | null): void {
    this.worldStage = stage;
  }

  private getStageScale(): number {
    if (!this.worldStage) return 1;
    const s = this.worldStage.scale.x;
    return Number.isFinite(s) && s > 1e-4 ? s : 1;
  }

  private getTexture(kind: SceneIconKind): THREE.CanvasTexture {
    let tex = this.textureCache.get(kind);
    if (!tex) {
      tex = createIconTexture(kind);
      this.textureCache.set(kind, tex);
    }
    return tex;
  }

  setEntities(entities: EditableEntity[]): void {
    this.clearEntries();
    for (const entity of entities) {
      if (entity.hasModel || !entity.iconKind) continue;
      const mat = new THREE.MeshBasicMaterial({
        map: this.getTexture(entity.iconKind),
        transparent: true,
        opacity: 0.88,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.planeGeo, mat);
      mesh.name = `SceneIcon_${entity.label}`;
      mesh.renderOrder = 520;
      mesh.xb = {pointerEvents: 'auto'};
      mesh.userData.sceneIconEntityId = entity.id;
      this.add(mesh);
      this.entries.push({entity, mesh, material: mat});
    }
    this.syncAll();
  }

  setSelectedEntityId(id: string | null): void {
    this.selectedEntityId = id;
    const worldScale = this.getStageScale();
    for (const entry of this.entries) {
      const selected = entry.entity.id === id;
      entry.material.opacity = selected ? 1.0 : 0.84;
      entry.mesh.scale.setScalar(worldScale * (selected ? 1.18 : 1.0));
    }
  }

  syncAll(): void {
    const camera = xb.core.camera;
    if (camera) {
      camera.getWorldPosition(_camPos);
    }
    const worldScale = this.getStageScale();
    for (const entry of this.entries) {
      entry.entity.object.updateWorldMatrix(true, false);
      entry.entity.object.getWorldPosition(_worldPos);
      entry.mesh.position.copy(_worldPos);
      const selected = entry.entity.id === this.selectedEntityId;
      entry.mesh.scale.setScalar(worldScale * (selected ? 1.18 : 1.0));
      if (camera) {
        entry.mesh.lookAt(_camPos);
      }
    }
  }

  getEntityIdFromObject(object: THREE.Object3D | undefined): string | null {
    let cursor: THREE.Object3D | null = object ?? null;
    while (cursor) {
      if (typeof cursor.userData?.sceneIconEntityId === 'string') {
        return cursor.userData.sceneIconEntityId;
      }
      if (cursor === this) return null;
      cursor = cursor.parent;
    }
    return null;
  }

  raycastIconWithDistance(
    ray: THREE.Ray
  ): {entityId: string; point: THREE.Vector3; distance: number} | null {
    if (!this.visible || this.entries.length === 0) return null;
    this.updateWorldMatrix(true, true);
    this.raycaster.ray.copy(ray);
    const meshes = this.entries.map((e) => e.mesh);
    const hits = this.raycaster.intersectObjects(meshes, false);
    if (hits.length === 0) return null;
    const entityId = this.getEntityIdFromObject(hits[0].object);
    if (!entityId) return null;
    return {
      entityId,
      point: hits[0].point.clone(),
      distance: hits[0].distance,
    };
  }

  raycastIcon(ray: THREE.Ray): string | null {
    return this.raycastIconWithDistance(ray)?.entityId ?? null;
  }

  clearEntries(): void {
    for (const entry of this.entries) {
      entry.mesh.removeFromParent();
      entry.material.dispose();
    }
    this.entries.length = 0;
  }

  dispose(): void {
    this.clearEntries();
    this.planeGeo.dispose();
    for (const tex of this.textureCache.values()) {
      tex.dispose();
    }
    this.textureCache.clear();
  }
}
