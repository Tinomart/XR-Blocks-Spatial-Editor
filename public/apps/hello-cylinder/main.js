import * as THREE from 'three';
import * as xb from 'xrblocks';

class HelloCylinderApp extends xb.Script {
  init() {
    this.add(new THREE.HemisphereLight(0xdbeafe, 0x334155, 2.8));
    const key = new THREE.DirectionalLight(0xfff7ed, 2.0);
    key.position.set(1.5, 3.0, 2.0);
    this.add(key);

    this.prismBeacon = new THREE.Group();
    this.prismBeacon.name = 'PrismBeacon';
    this.prismBeacon.position.set(0.0, 1.32, -1.15);

    const core = new THREE.Mesh(
      new THREE.CylinderGeometry(0.14, 0.14, 0.34, 32),
      new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        roughness: 0.22,
        metalness: 0.35,
      })
    );
    const haloRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.22, 0.018, 16, 48),
      new THREE.MeshStandardMaterial({
        color: 0xf59e0b,
        roughness: 0.25,
        metalness: 0.85,
      })
    );
    haloRing.rotation.x = Math.PI / 2;
    const cap = new THREE.Mesh(
      new THREE.CylinderGeometry(0.17, 0.17, 0.03, 32),
      new THREE.MeshStandardMaterial({
        color: 0xe2e8f0,
        roughness: 0.3,
        metalness: 0.7,
      })
    );
    cap.position.y = 0.18;

    this.prismBeacon.add(core, haloRing, cap);
    this.coreMesh = core;
    this.haloMesh = haloRing;
    this.add(this.prismBeacon);

    this.infoCard = new xb.UICard({
      size: {width: 0.44, height: 'auto'},
      manipulation: true,
      edge: true,
      style: {flexDirection: 'column', gap: 10, padding: 16},
      children: [
        new xb.UIText({
          text: 'Hello Cylinder AR',
          style: {fontSize: 24, fontWeight: 'bold', textAlign: 'center'},
        }),
        new xb.UIText({
          text: 'Pinch or click anywhere in Play Mode to shift the beacon hue.',
          style: {fontSize: 16, opacity: 0.8, textAlign: 'center'},
        }),
      ],
    });
    this.infoCard.name = 'InfoCard';
    this.infoCard.position.set(0.0, 0.92, -1.15);
    this.add(this.infoCard);
  }

  update() {
    const dt = xb.getDeltaTime();
    if (this.haloMesh) {
      this.haloMesh.rotation.z += dt * 1.2;
      this.haloMesh.rotation.y += dt * 0.8;
    }
  }

  onSelecting() {
    this.coreMesh?.material.color.setHex(0x60a5fa);
  }

  onSelectEnd() {
    const palette = [0x38bdf8, 0x34d399, 0xf472b6, 0xfbbf24, 0xa78bfa];
    const next = palette[Math.floor(Math.random() * palette.length)];
    this.coreMesh?.material.color.setHex(next);
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const options = new xb.Options();
  options.setAppTitle('Hello Cylinder AR');
  xb.add(new HelloCylinderApp());
  xb.init(options);
});
