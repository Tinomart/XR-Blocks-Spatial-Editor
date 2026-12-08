import type {AppPreset} from '../types';

export const DEFAULT_CUBE_CODE = `import * as THREE from 'three';
import * as xb from 'xrblocks';

class DefaultScene extends xb.Script {
  init() {
    this.add(new THREE.HemisphereLight(0xffffff, 0x3c4043, 2.6));

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.8);
    keyLight.position.set(1.5, 3.0, 2.0);
    this.add(keyLight);

    this.cube = new THREE.Mesh(
      new THREE.BoxGeometry(0.24, 0.24, 0.24),
      new THREE.MeshStandardMaterial({
        color: 0xd8dce6,
        roughness: 0.35,
        metalness: 0.15,
      })
    );
    this.cube.name = 'Cube';
    this.cube.position.set(0.0, 1.32, -1.05);
    this.add(this.cube);
  }

  update() {
    const dt = xb.getDeltaTime();
    if (this.cube) {
      this.cube.rotation.y += dt * 0.35;
    }
  }
}

document.addEventListener('DOMContentLoaded', () => {
  xb.add(new DefaultScene());
  xb.init(new xb.Options());
});
`;

export const BUILTIN_URL_APPS: AppPreset[] = [
  {
    id: 'default',
    title: 'Untitled',
    description: 'Default cube scene.',
    url: './apps/default/main.js',
  },
];

export interface BlueprintTemplate {
  id: string;
  label: string;
  title: string;
  code: string;
}

export const BLUEPRINT_TEMPLATES: BlueprintTemplate[] = [
  {
    id: 'default-cube',
    label: 'Cube',
    title: 'Untitled',
    code: DEFAULT_CUBE_CODE,
  },
];

const LOCAL_APPS_STORAGE_KEY = 'xb_spatial_studio_local_apps_v1';

export function getSavedLocalApps(): AppPreset[] {
  try {
    const raw = localStorage.getItem(LOCAL_APPS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveLocalApp(app: AppPreset): void {
  const existing = getSavedLocalApps().filter((item) => item.id !== app.id);
  existing.unshift({...app, isLocal: true});
  try {
    localStorage.setItem(
      LOCAL_APPS_STORAGE_KEY,
      JSON.stringify(existing.slice(0, 20))
    );
  } catch {
    // Ignore storage quota issues.
  }
}

export function getLocalAppByUrl(url: string): AppPreset | undefined {
  return getSavedLocalApps().find((item) => item.url === url);
}
