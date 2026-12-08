import * as THREE from 'three';

export type EditorMode = 'edit' | 'play';

export type SceneIconKind =
  | 'directional-light'
  | 'point-light'
  | 'spot-light'
  | 'hemisphere-light'
  | 'camera'
  | 'empty';

export interface AppPreset {
  id: string;
  title: string;
  description: string;
  url: string;
  isLocal?: boolean;
  code?: string;
}

export interface LoadedApp {
  id: string;
  title: string;
  url: string;
  baseUrl: string;
  code: string;
  isLocal: boolean;
}

export interface PoseSnapshot {
  position: THREE.Vector3;
  rotation: THREE.Euler;
  scale: THREE.Vector3;
}

export interface EditableEntity {
  id: string;
  index: number;
  rootId: string;
  parentId: string | null;
  childrenIds: string[];
  depth: number;
  hierarchyKey: string;
  label: string;
  identifier: string | null;
  object: THREE.Object3D;
  initialPose: PoseSnapshot;
  isCard: boolean;
  hasModel: boolean;
  iconKind: SceneIconKind | null;
}

export interface TransformDeltaReport {
  positionChanged: boolean;
  rotationChanged: boolean;
  scaleChanged: boolean;
}
