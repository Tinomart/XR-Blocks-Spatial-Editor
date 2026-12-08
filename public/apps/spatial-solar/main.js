import * as THREE from 'three';
import * as xb from 'xrblocks';

class SpatialSolarApp extends xb.Script {
  init() {
    this.add(new THREE.HemisphereLight(0xfef3c7, 0x1e293b, 2.4));
    const sunLight = new THREE.PointLight(0xfbbf24, 3.5, 6);
    sunLight.position.set(0, 1.35, -1.25);
    this.add(sunLight);

    this.orrery = new THREE.Group();
    this.orrery.name = 'SolarOrrery';
    this.orrery.position.set(0.0, 1.35, -1.25);

    const sun = new THREE.Mesh(
      new THREE.SphereGeometry(0.11, 32, 24),
      new THREE.MeshStandardMaterial({
        color: 0xf59e0b,
        emissive: 0xd97706,
        emissiveIntensity: 0.7,
        roughness: 0.35,
      })
    );
    const orbitTrackA = new THREE.Mesh(
      new THREE.TorusGeometry(0.28, 0.004, 12, 64),
      new THREE.MeshBasicMaterial({color: 0x64748b, transparent: true, opacity: 0.45})
    );
    orbitTrackA.rotation.x = Math.PI / 2;

    const orbitTrackB = new THREE.Mesh(
      new THREE.TorusGeometry(0.44, 0.004, 12, 72),
      new THREE.MeshBasicMaterial({color: 0x64748b, transparent: true, opacity: 0.4})
    );
    orbitTrackB.rotation.x = Math.PI / 2;

    this.planetA = new THREE.Mesh(
      new THREE.SphereGeometry(0.042, 24, 18),
      new THREE.MeshStandardMaterial({color: 0x38bdf8, roughness: 0.4, metalness: 0.15})
    );
    this.planetA.position.set(0.28, 0, 0);

    this.saturnGroup = new THREE.Group();
    this.saturnGroup.position.set(-0.44, 0, 0);
    const saturnBody = new THREE.Mesh(
      new THREE.SphereGeometry(0.056, 24, 18),
      new THREE.MeshStandardMaterial({color: 0xe879f9, roughness: 0.45, metalness: 0.1})
    );
    const saturnRing = new THREE.Mesh(
      new THREE.RingGeometry(0.075, 0.11, 36),
      new THREE.MeshStandardMaterial({
        color: 0xfde68a,
        side: THREE.DoubleSide,
        roughness: 0.5,
      })
    );
    saturnRing.rotation.x = Math.PI / 2.6;
    this.saturnGroup.add(saturnBody, saturnRing);

    this.orrery.add(sun, orbitTrackA, orbitTrackB, this.planetA, this.saturnGroup);
    this.add(this.orrery);

    this.angle = 0;
    this.speedMultiplier = 1;
  }

  update() {
    const dt = xb.getDeltaTime();
    this.angle += dt * this.speedMultiplier;
    if (this.planetA) {
      this.planetA.position.set(Math.cos(this.angle * 1.4) * 0.28, 0, Math.sin(this.angle * 1.4) * 0.28);
    }
    if (this.saturnGroup) {
      this.saturnGroup.position.set(
        Math.cos(-this.angle * 0.8 + 2.2) * 0.44,
        0,
        Math.sin(-this.angle * 0.8 + 2.2) * 0.44
      );
      this.saturnGroup.rotation.y += dt * 0.9;
    }
  }

  onSelectEnd() {
    this.speedMultiplier = this.speedMultiplier === 1 ? 2.5 : 1;
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const options = new xb.Options();
  options.setAppTitle('Spatial Solar');
  xb.add(new SpatialSolarApp());
  xb.init(options);
});
