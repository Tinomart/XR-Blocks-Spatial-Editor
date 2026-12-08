import * as THREE from 'three';
import * as xb from 'xrblocks';

class SculptGalleryApp extends xb.Script {
  init() {
    this.add(new THREE.HemisphereLight(0xf8fafc, 0x334155, 2.5));
    const rim = new THREE.DirectionalLight(0x93c5fd, 2.2);
    rim.position.set(-1.5, 2.5, 1.5);
    this.add(rim);

    this.crystal = new THREE.Group();
    this.crystal.name = 'EmeraldCrystal';
    this.crystal.position.set(-0.38, 1.32, -1.15);
    const gem = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.14, 0),
      new THREE.MeshStandardMaterial({
        color: 0x10b981,
        roughness: 0.14,
        metalness: 0.65,
      })
    );
    const frame = new THREE.Mesh(
      new THREE.TorusGeometry(0.19, 0.012, 12, 36),
      new THREE.MeshStandardMaterial({color: 0xe2e8f0, roughness: 0.25, metalness: 0.9})
    );
    this.crystal.add(gem, frame);
    this.add(this.crystal);

    this.knotSculpt = new THREE.Mesh(
      new THREE.TorusKnotGeometry(0.11, 0.032, 96, 16),
      new THREE.MeshStandardMaterial({
        color: 0xf43f5e,
        roughness: 0.22,
        metalness: 0.55,
      })
    );
    this.knotSculpt.name = 'CoralTorusKnot';
    this.knotSculpt.position.set(0.38, 1.32, -1.15);
    this.add(this.knotSculpt);

    this.plaque = new xb.UICard({
      size: {width: 0.5, height: 'auto'},
      manipulation: true,
      edge: true,
      style: {flexDirection: 'column', gap: 8, padding: 14},
      children: [
        new xb.UIText({
          text: 'Sculpt Gallery',
          style: {fontSize: 24, fontWeight: 'bold', textAlign: 'center'},
        }),
        new xb.UIText({
          text: 'Arrange both sculptures in Edit Mode, then switch to Play Mode to animate.',
          style: {fontSize: 15, opacity: 0.8, textAlign: 'center'},
        }),
      ],
    });
    this.plaque.name = 'GalleryPlaque';
    this.plaque.position.set(0.0, 0.92, -1.15);
    this.add(this.plaque);
  }

  update() {
    const dt = xb.getDeltaTime();
    if (this.crystal) this.crystal.rotation.y += dt * 0.7;
    if (this.knotSculpt) {
      this.knotSculpt.rotation.x += dt * 0.45;
      this.knotSculpt.rotation.y += dt * 0.65;
    }
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const options = new xb.Options();
  options.setAppTitle('Sculpt Gallery');
  xb.add(new SculptGalleryApp());
  xb.init(options);
});
