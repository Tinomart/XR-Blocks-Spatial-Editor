import * as THREE from 'three';
import * as xb from 'xrblocks';

class VRPortalApp extends xb.Script {
  init() {
    this.add(new THREE.HemisphereLight(0xc7d2fe, 0x1e1b4b, 2.6));
    const key = new THREE.DirectionalLight(0xffffff, 1.8);
    key.position.set(1, 3, 2);
    this.add(key);

    this.portalArch = new THREE.Group();
    this.portalArch.name = 'PortalArch';
    this.portalArch.position.set(0.0, 1.35, -1.25);

    const outerRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.26, 0.025, 20, 48),
      new THREE.MeshStandardMaterial({
        color: 0x818cf8,
        roughness: 0.2,
        metalness: 0.85,
      })
    );
    const innerCore = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.1, 1),
      new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x1d4ed8,
        emissiveIntensity: 0.5,
        roughness: 0.15,
        metalness: 0.4,
      })
    );
    this.portalArch.add(outerRing, innerCore);
    this.innerCore = innerCore;
    this.add(this.portalArch);

    // Starts in AR; clicking/pinching in Play Mode transitions AR <-> VR.
    this.modeCard = new xb.UICard({
      size: {width: 0.48, height: 'auto'},
      manipulation: true,
      edge: true,
      style: {flexDirection: 'column', gap: 10, padding: 16},
      children: [
        new xb.UIText({
          text: 'AR / VR Portal',
          style: {fontSize: 24, fontWeight: 'bold', textAlign: 'center'},
        }),
        new xb.UIButton({
          label: 'Toggle AR / VR Backdrop',
          icon: 'view_in_ar',
          onClick: () => this.toggleBackdrop(),
        }),
      ],
    });
    this.modeCard.name = 'PortalControlCard';
    this.modeCard.position.set(0.0, 0.9, -1.25);
    this.add(this.modeCard);
  }

  toggleBackdrop() {
    if (!xb.core.transition) return;
    if (xb.core.transition.currentMode === 'AR') {
      xb.core.transition.toVR({color: 0x0f172a});
    } else {
      xb.core.transition.toAR();
    }
  }

  update() {
    const dt = xb.getDeltaTime();
    if (this.innerCore) {
      this.innerCore.rotation.y += dt * 0.9;
      this.innerCore.rotation.x += dt * 0.4;
    }
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const options = new xb.Options().enableXRTransitions();
  options.setAppTitle('AR / VR Portal');
  xb.add(new VRPortalApp());
  xb.init(options);
});
