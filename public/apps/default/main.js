import * as THREE from 'three';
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
