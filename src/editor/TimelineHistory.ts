import * as THREE from 'three';

import type {EditableEntity} from '../types';

export interface EntityLiveState {
  hierarchyKey: string;
  position: [number, number, number];
  quaternion: [number, number, number, number];
  scale: [number, number, number];
  visible: boolean;
  materialColor?: number;
  materialEmissive?: number;
  roughness?: number;
  metalness?: number;
  opacity?: number;
  transparent?: boolean;
  wireframe?: boolean;
  lightColor?: number;
  lightGroundColor?: number;
  lightIntensity?: number;
  lightDistance?: number;
}

export interface TimelineSnapshot {
  code: string;
  label: string;
  timestamp: number;
  entityStates: EntityLiveState[];
}

const MAX_TIMELINE_ENTRIES = 60;

export function captureEntityLiveStates(
  entities: EditableEntity[]
): EntityLiveState[] {
  return entities.map((entity) => {
    const obj = entity.object;
    const state: EntityLiveState = {
      hierarchyKey: entity.hierarchyKey,
      position: [obj.position.x, obj.position.y, obj.position.z],
      quaternion: [
        obj.quaternion.x,
        obj.quaternion.y,
        obj.quaternion.z,
        obj.quaternion.w,
      ],
      scale: [obj.scale.x, obj.scale.y, obj.scale.z],
      visible: obj.visible,
    };

    const mesh = obj as THREE.Mesh;
    const rawMat = mesh.isMesh
      ? Array.isArray(mesh.material)
        ? mesh.material[0]
        : mesh.material
      : null;
    if (rawMat) {
      const matAny = rawMat as unknown as Record<string, unknown>;
      if (matAny.color instanceof THREE.Color) {
        state.materialColor = matAny.color.getHex();
      }
      if (matAny.emissive instanceof THREE.Color) {
        state.materialEmissive = matAny.emissive.getHex();
      }
      if (typeof matAny.roughness === 'number') {
        state.roughness = matAny.roughness;
      }
      if (typeof matAny.metalness === 'number') {
        state.metalness = matAny.metalness;
      }
      state.opacity = rawMat.opacity;
      state.transparent = rawMat.transparent;
      if (typeof matAny.wireframe === 'boolean') {
        state.wireframe = matAny.wireframe;
      }
    }

    if ((obj as THREE.Light).isLight) {
      const light = obj as THREE.Light;
      state.lightColor = light.color.getHex();
      state.lightIntensity = light.intensity;
      if ((light as THREE.HemisphereLight).isHemisphereLight) {
        state.lightGroundColor = (
          light as THREE.HemisphereLight
        ).groundColor.getHex();
      }
      if (
        (light as THREE.PointLight).isPointLight ||
        (light as THREE.SpotLight).isSpotLight
      ) {
        state.lightDistance = (
          light as THREE.PointLight | THREE.SpotLight
        ).distance;
      }
    }

    return state;
  });
}

function nearlyEqual(a: number, b: number, eps = 1e-4): boolean {
  return Math.abs(a - b) <= eps;
}

function areEntityStatesTransformEqual(
  prevStates: EntityLiveState[],
  nextStates: EntityLiveState[]
): boolean {
  if (prevStates.length !== nextStates.length) return false;
  const prevByKey = new Map<string, EntityLiveState>();
  for (const st of prevStates) {
    prevByKey.set(st.hierarchyKey, st);
  }
  for (const next of nextStates) {
    const prev = prevByKey.get(next.hierarchyKey);
    if (!prev) return false;
    for (let i = 0; i < 3; i++) {
      if (!nearlyEqual(prev.position[i], next.position[i])) return false;
      if (!nearlyEqual(prev.scale[i], next.scale[i])) return false;
    }
    // Quaternions q and -q represent the same orientation
    const dot =
      prev.quaternion[0] * next.quaternion[0] +
      prev.quaternion[1] * next.quaternion[1] +
      prev.quaternion[2] * next.quaternion[2] +
      prev.quaternion[3] * next.quaternion[3];
    if (Math.abs(Math.abs(dot) - 1) > 1e-4) return false;
  }
  return true;
}

/**
 * Applies a captured live entity state snapshot directly onto the existing
 * Three.js scene objects without reloading the sandbox. Returns `false` if the
 * scene structure differs (e.g. nodes were added or removed by code edits).
 */
export function applyEntityLiveStatesInPlace(
  entities: EditableEntity[],
  states: EntityLiveState[],
  skipVisibilityKeys?: ReadonlySet<string>
): boolean {
  if (states.length === 0 || entities.length !== states.length) {
    return false;
  }

  const byKey = new Map<string, EditableEntity>();
  for (const entity of entities) {
    byKey.set(entity.hierarchyKey, entity);
  }

  for (const st of states) {
    if (!byKey.has(st.hierarchyKey)) {
      return false;
    }
  }

  for (const st of states) {
    const entity = byKey.get(st.hierarchyKey)!;
    const obj = entity.object;
    obj.position.set(st.position[0], st.position[1], st.position[2]);
    obj.quaternion.set(
      st.quaternion[0],
      st.quaternion[1],
      st.quaternion[2],
      st.quaternion[3]
    );
    obj.scale.set(st.scale[0], st.scale[1], st.scale[2]);
    if (!skipVisibilityKeys?.has(st.hierarchyKey)) {
      obj.visible = st.visible;
    }

    const mesh = obj as THREE.Mesh;
    const rawMat = mesh.isMesh
      ? Array.isArray(mesh.material)
        ? mesh.material[0]
        : mesh.material
      : null;
    if (rawMat) {
      const matAny = rawMat as unknown as Record<string, unknown>;
      if (st.materialColor !== undefined && matAny.color instanceof THREE.Color) {
        matAny.color.setHex(st.materialColor);
      }
      if (
        st.materialEmissive !== undefined &&
        matAny.emissive instanceof THREE.Color
      ) {
        matAny.emissive.setHex(st.materialEmissive);
      }
      if (st.roughness !== undefined && typeof matAny.roughness === 'number') {
        matAny.roughness = st.roughness;
      }
      if (st.metalness !== undefined && typeof matAny.metalness === 'number') {
        matAny.metalness = st.metalness;
      }
      if (st.opacity !== undefined) {
        const nextTransparent = st.transparent ?? st.opacity < 0.99;
        if (rawMat.transparent !== nextTransparent) {
          rawMat.transparent = nextTransparent;
          rawMat.needsUpdate = true;
        }
        rawMat.opacity = st.opacity;
      }
      if (st.wireframe !== undefined && typeof matAny.wireframe === 'boolean') {
        matAny.wireframe = st.wireframe;
      }
    }

    if ((obj as THREE.Light).isLight) {
      const light = obj as THREE.Light;
      if (st.lightColor !== undefined) light.color.setHex(st.lightColor);
      if (st.lightIntensity !== undefined) light.intensity = st.lightIntensity;
      if (
        st.lightGroundColor !== undefined &&
        (light as THREE.HemisphereLight).isHemisphereLight
      ) {
        (light as THREE.HemisphereLight).groundColor.setHex(st.lightGroundColor);
      }
      if (
        st.lightDistance !== undefined &&
        ((light as THREE.PointLight).isPointLight ||
          (light as THREE.SpotLight).isSpotLight)
      ) {
        (light as THREE.PointLight | THREE.SpotLight).distance =
          st.lightDistance;
      }
    }
  }

  return true;
}

/**
 * Linear forwards & backwards project history timeline driven by edits
 * (transforms, properties, code apply, asset imports, Coding Agent changes)
 * and scrubbed smoothly with the inner-wrist detent clock handle.
 */
export class TimelineHistory {
  private entries: TimelineSnapshot[] = [];
  private cursor = -1;

  reset(
    code: string,
    label = 'Initial',
    entityStates: EntityLiveState[] = []
  ): void {
    this.entries = [{code, label, timestamp: Date.now(), entityStates}];
    this.cursor = 0;
  }

  updateCurrentEntityStates(entityStates: EntityLiveState[]): void {
    const current = this.entries[this.cursor];
    if (current && current.entityStates.length === 0) {
      current.entityStates = entityStates;
    }
  }

  record(
    code: string,
    label: string,
    entityStates: EntityLiveState[] = [],
    allowSameCode = false
  ): boolean {
    const current = this.entries[this.cursor];
    if (current && current.code === code) {
      if (entityStates.length > 0 && current.entityStates.length === 0) {
        current.entityStates = entityStates;
      }
      if (
        !allowSameCode ||
        entityStates.length === 0 ||
        areEntityStatesTransformEqual(current.entityStates, entityStates)
      ) {
        return false;
      }
    }

    // Discard forward redo branch if user makes a new edit after rewinding
    if (this.cursor < this.entries.length - 1) {
      this.entries.splice(this.cursor + 1);
    }

    this.entries.push({code, label, timestamp: Date.now(), entityStates});
    if (this.entries.length > MAX_TIMELINE_ENTRIES) {
      this.entries.shift();
    }
    this.cursor = this.entries.length - 1;
    return true;
  }

  step(delta: -1 | 1): TimelineSnapshot | null {
    if (this.entries.length === 0) return null;
    const nextIdx = this.cursor + delta;
    if (nextIdx < 0 || nextIdx >= this.entries.length) {
      return null;
    }
    this.cursor = nextIdx;
    return this.entries[this.cursor];
  }

  get current(): TimelineSnapshot | null {
    return this.cursor >= 0 ? this.entries[this.cursor] : null;
  }

  get index(): number {
    return this.cursor;
  }

  get length(): number {
    return this.entries.length;
  }

  canStepBack(): boolean {
    return this.cursor > 0;
  }

  canStepForward(): boolean {
    return this.cursor >= 0 && this.cursor < this.entries.length - 1;
  }

  getCompactCounter(): string {
    if (this.entries.length === 0) return '0/0';
    return `${this.cursor + 1}/${this.entries.length}`;
  }

  getStatusText(): string {
    if (this.entries.length === 0) return 'Timeline 0/0';
    const cur = this.entries[this.cursor];
    const cleanLabel = (cur?.label ?? 'State').slice(0, 14);
    return `T ${this.cursor + 1}/${this.entries.length} ${cleanLabel}`;
  }
}
