import * as THREE from 'three';

import type {HandPinchState} from './XRHandOccluder';

export type WristMenuMode = 'edit' | 'play';
export type MovementMode = 'freeform' | 'teleport' | 'player';

export interface WristMenuCallbacks {
  onPlay: () => void;
  onCycleMovementMode: () => void;
  onToggleGridSnap: () => void;
  onTimelineStep: (delta: -1 | 1) => boolean;
  onTogglePause: () => void;
  onEndPlayMode: () => void;
}

export type WristButtonId =
  | 'play'
  | 'moveModeEdit'
  | 'gridSnapEdit'
  | 'pause'
  | 'end'
  | 'moveModePlay'
  | 'gridSnapPlay';

interface PhysicalWristButton {
  id: WristButtonId;
  mode: WristMenuMode;
  pausedOnly?: boolean;
  group: THREE.Group;
  capMesh: THREE.Mesh;
  capMat: THREE.MeshStandardMaterial;
  faceMat: THREE.MeshBasicMaterial;
  ledMat: THREE.MeshBasicMaterial;
  rimMat: THREE.LineBasicMaterial;
  canvas: HTMLCanvasElement;
  texture: THREE.CanvasTexture;
  halfW: number;
  halfH: number;
  baseZ: number;
  pressDepth: number;
  pressAnim: number;
  isPressedDown: boolean;
  label: string;
  accentHex: string;
  active: boolean;
  hovered: boolean;
  onPress: () => void;
}

const SHOW_DOT_THRESHOLD = 0.44;
const HIDE_DOT_THRESHOLD = 0.22;
const DETENT_COUNT = 12;
const DETENT_STEP_RAD = (Math.PI * 2) / DETENT_COUNT; // 30 deg per locked watch tick

const WATCH_RADIUS = 0.0195; // 3.9cm diameter sleek watch face
const WATCH_THICKNESS = 0.0046;
const BUTTON_CANVAS_PX_PER_M = 7600;

const _camPos = new THREE.Vector3();
const _toCam = new THREE.Vector3();
const _targetPos = new THREE.Vector3();
const _localPoint = new THREE.Vector3();
const _axisX = new THREE.Vector3();
const _axisY = new THREE.Vector3();
const _axisZ = new THREE.Vector3();
const _basisMat = new THREE.Matrix4();
const _targetQuat = new THREE.Quaternion();

/**
 * Draws crisp, 1:1 aspect-ratio-matched text onto a physical wrist keycap face.
 * Because every button canvas is sized proportionally to its exact 3D face
 * width/height (`BUTTON_CANVAS_PX_PER_M`), text is NEVER stretched or squashed.
 */
function drawButtonFace(
  canvas: HTMLCanvasElement,
  label: string,
  accentHex: string,
  active: boolean,
  hovered: boolean
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  ctx.fillStyle = active ? '#2b303c' : hovered ? '#262b36' : '#191b22';
  ctx.fillRect(0, 0, w, h);

  // Proportional accent bar on left
  const padLeft = Math.max(8, Math.round(h * 0.14));
  const barW = Math.max(5, Math.round(h * 0.075));
  const barH = Math.round(h * 0.54);
  const barY = Math.round((h - barH) * 0.5);

  ctx.fillStyle = active ? accentHex : hovered ? '#ffffff' : accentHex;
  ctx.globalAlpha = active ? 1.0 : hovered ? 0.9 : 0.7;
  ctx.beginPath();
  ctx.roundRect(padLeft, barY, barW, barH, Math.round(barW * 0.5));
  ctx.fill();
  ctx.globalAlpha = 1;

  // Auto-fitted crisp text centered in remaining area
  const textAreaLeft = padLeft + barW + Math.round(h * 0.1);
  const textAreaRight = w - Math.round(h * 0.12);
  const maxTextW = Math.max(24, textAreaRight - textAreaLeft);
  const textCenterX = (textAreaLeft + textAreaRight) * 0.5;

  let fontPx = Math.max(18, Math.round(h * 0.44));
  ctx.font = `600 ${fontPx}px Inter, system-ui, -apple-system, sans-serif`;
  const measured = ctx.measureText(label).width;
  if (measured > maxTextW && measured > 0) {
    fontPx = Math.max(14, Math.floor((fontPx * maxTextW) / measured));
    ctx.font = `600 ${fontPx}px Inter, system-ui, -apple-system, sans-serif`;
  }

  ctx.fillStyle = active || hovered ? '#ffffff' : '#e1e2e8';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, textCenterX, h * 0.52);
}

/**
 * Creates a clean flat tapered minimalist watch hand geometry (pointing +X
 * from the center pivot, with zero ball or clunky knob).
 */
function createSleekWatchHandGeometry(): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-0.0034, -0.0011);
  shape.lineTo(0.0156, -0.00045);
  shape.lineTo(0.0168, 0);
  shape.lineTo(0.0156, 0.00045);
  shape.lineTo(-0.0034, 0.0011);
  shape.closePath();

  return new THREE.ExtrudeGeometry(shape, {
    depth: 0.0011,
    bevelEnabled: true,
    bevelThickness: 0.00025,
    bevelSize: 0.0002,
    bevelSegments: 2,
  });
}

/**
 * Compact, physical inner-wrist hardware band anchored onto the user's left
 * inner wrist and operated EXCLUSIVELY by the opposite hand's **index fingertip**
 * (no ray interaction).
 *
 * Two dedicated modes:
 * - `edit`: Minimalist detent watch timeline + `Play`, Movement Mode (`Free Form`
 *   / `Teleport` / `Player`), and `Snap ON/OFF`.
 * - `play`: Compact `Pause` / `End` when running; expands to a crisp 2x2 grid
 *   with `Continue`, `End`, Movement Mode, and `Snap ON/OFF` while paused.
 */
export class WristMenuRig extends THREE.Group {
  private readonly callbacks: WristMenuCallbacks;
  private readonly chassisGroup = new THREE.Group();
  private readonly editButtonsGroup = new THREE.Group();
  private readonly playGroup = new THREE.Group();
  private readonly watchChassisMesh: THREE.Mesh;
  private readonly watchChassisBorder: THREE.LineSegments;
  private readonly playChassisMesh: THREE.Mesh;
  private readonly playBorderMesh: THREE.LineSegments;

  private readonly buttons: PhysicalWristButton[] = [];

  private readonly clockRoot = new THREE.Group();
  private readonly clockHandRotor = new THREE.Group();
  private readonly clockHandMat: THREE.MeshStandardMaterial;
  private readonly clockBezelMat: THREE.MeshStandardMaterial;

  private readonly disposableGeos: THREE.BufferGeometry[] = [];
  private readonly disposableMats: THREE.Material[] = [];
  private readonly disposableTexs: THREE.Texture[] = [];

  private mode: WristMenuMode = 'edit';
  private playPaused = false;
  private isRevealed = false;
  private hasPoseInitialized = false;

  // Index-finger-only dial scrubbing state
  private dialEngaged = false;
  private dialHovered = false;
  private lastInputAngle = 0;
  private detentAccumRad = 0;
  private lockedDetentIndex = 0;
  private displayedHandAngle = Math.PI / 2;
  private lastButtonPressMs = 0;

  private flashTimer = 0;
  private readonly flashColor = new THREE.Color(0xe1e2e8);
  private readonly baseHandColor = new THREE.Color(0xf8fafc);

  constructor(callbacks: WristMenuCallbacks) {
    super();
    this.name = 'PhysicalInnerWristBand';
    this.visible = false;
    // Completely ignore projected rays — wrist controls are index-finger ONLY
    this.xb = {pointerEvents: 'none'};
    this.callbacks = callbacks;

    const chassisMat = new THREE.MeshStandardMaterial({
      color: 0x15171d,
      roughness: 0.42,
      metalness: 0.55,
    });
    const borderMat = new THREE.LineBasicMaterial({
      color: 0x646b7c,
      transparent: true,
      opacity: 0.52,
    });

    // === Edit Watch + Action Plate (~9.4cm x 5.2cm x 0.46cm) ===
    const watchBaseGeo = new THREE.BoxGeometry(0.094, 0.052, 0.0046);
    this.watchChassisMesh = new THREE.Mesh(watchBaseGeo, chassisMat);
    this.watchChassisMesh.xb = {pointerEvents: 'none'};
    this.chassisGroup.add(this.watchChassisMesh);

    const watchBorderGeo = new THREE.EdgesGeometry(watchBaseGeo);
    this.watchChassisBorder = new THREE.LineSegments(watchBorderGeo, borderMat);
    this.watchChassisBorder.xb = {pointerEvents: 'none'};
    this.chassisGroup.add(this.watchChassisBorder);

    // === Minimalist Modern Watch Face (left half of Edit wrist band) ===
    this.clockRoot.name = 'WristWatchTimeline';
    this.clockRoot.position.set(-0.024, 0, 0.0026);
    this.chassisGroup.add(this.clockRoot);

    const dialGeo = new THREE.CylinderGeometry(
      WATCH_RADIUS,
      WATCH_RADIUS + 0.0008,
      WATCH_THICKNESS,
      36
    );
    dialGeo.rotateX(Math.PI / 2);
    const dialMat = new THREE.MeshStandardMaterial({
      color: 0x101218,
      roughness: 0.34,
      metalness: 0.22,
    });
    const dialMesh = new THREE.Mesh(dialGeo, dialMat);
    dialMesh.xb = {pointerEvents: 'none'};
    this.clockRoot.add(dialMesh);

    const bezelGeo = new THREE.TorusGeometry(WATCH_RADIUS, 0.0014, 10, 44);
    this.clockBezelMat = new THREE.MeshStandardMaterial({
      color: 0x9ea6b6,
      roughness: 0.22,
      metalness: 0.88,
    });
    const bezel = new THREE.Mesh(bezelGeo, this.clockBezelMat);
    bezel.position.z = WATCH_THICKNESS * 0.5;
    bezel.xb = {pointerEvents: 'none'};
    this.clockRoot.add(bezel);

    // 12 crisp minimalist watch indices
    const majorTickGeo = new THREE.BoxGeometry(0.001, 0.0038, 0.0005);
    const minorTickGeo = new THREE.BoxGeometry(0.00065, 0.002, 0.0005);
    const majorTickMat = new THREE.MeshBasicMaterial({color: 0xe5e7eb});
    const minorTickMat = new THREE.MeshBasicMaterial({color: 0x6b7280});
    for (let i = 0; i < DETENT_COUNT; i++) {
      const ang = Math.PI / 2 - i * DETENT_STEP_RAD;
      const isMajor = i % 3 === 0;
      const tick = new THREE.Mesh(
        isMajor ? majorTickGeo : minorTickGeo,
        isMajor ? majorTickMat : minorTickMat
      );
      const r = WATCH_RADIUS - (isMajor ? 0.0032 : 0.0024);
      tick.position.set(
        Math.cos(ang) * r,
        Math.sin(ang) * r,
        WATCH_THICKNESS * 0.5 + 0.0004
      );
      tick.rotation.z = ang - Math.PI / 2;
      tick.xb = {pointerEvents: 'none'};
      this.clockRoot.add(tick);
    }

    // Clean sleek flat tapered watch hand
    this.clockHandRotor.position.z = WATCH_THICKNESS * 0.5 + 0.0008;
    this.clockHandRotor.rotation.z = this.displayedHandAngle;
    this.clockRoot.add(this.clockHandRotor);

    const watchHandGeo = createSleekWatchHandGeometry();
    this.clockHandMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      emissive: 0x161c2a,
      emissiveIntensity: 0.3,
      roughness: 0.2,
      metalness: 0.45,
    });
    const watchHandMesh = new THREE.Mesh(watchHandGeo, this.clockHandMat);
    watchHandMesh.position.z = 0.0004;
    watchHandMesh.xb = {pointerEvents: 'none'};
    this.clockHandRotor.add(watchHandMesh);

    // Flush brushed-metal center cap pin
    const hubGeo = new THREE.CylinderGeometry(0.0021, 0.0021, 0.002, 16);
    hubGeo.rotateX(Math.PI / 2);
    const hubMat = new THREE.MeshStandardMaterial({
      color: 0xd8dce6,
      roughness: 0.18,
      metalness: 0.9,
    });
    const hub = new THREE.Mesh(hubGeo, hubMat);
    hub.position.z = 0.001;
    hub.xb = {pointerEvents: 'none'};
    this.clockHandRotor.add(hub);

    // === Edit Mode Physical Buttons (right half: Play, Movement Mode, Grid Snap) ===
    const playBtn = this.createPhysicalButton({
      id: 'play',
      mode: 'edit',
      label: 'Play',
      accentHex: '#4ade80',
      width: 0.043,
      height: 0.014,
      x: 0.0225,
      y: 0.016,
      onPress: () => this.callbacks.onPlay(),
    });
    const moveModeEditBtn = this.createPhysicalButton({
      id: 'moveModeEdit',
      mode: 'edit',
      label: 'Free Form',
      accentHex: '#60a5fa',
      width: 0.043,
      height: 0.014,
      x: 0.0225,
      y: 0,
      onPress: () => this.callbacks.onCycleMovementMode(),
    });
    const gridSnapEditBtn = this.createPhysicalButton({
      id: 'gridSnapEdit',
      mode: 'edit',
      label: 'Snap OFF',
      accentHex: '#38bdf8',
      width: 0.043,
      height: 0.014,
      x: 0.0225,
      y: -0.016,
      onPress: () => this.callbacks.onToggleGridSnap(),
    });
    this.editButtonsGroup.add(
      playBtn.group,
      moveModeEditBtn.group,
      gridSnapEditBtn.group
    );

    this.chassisGroup.add(this.editButtonsGroup);

    // === Play Mode Physical Wrist Bar ===
    // Running: 2 keys (Pause, End) on 8.4cm x 2.6cm plate
    // Paused:  2x2 grid (Continue, End / Movement Mode, Snap) on 8.4cm x 4.4cm plate
    const playBaseGeo = new THREE.BoxGeometry(0.084, 0.026, 0.0046);
    this.playChassisMesh = new THREE.Mesh(playBaseGeo, chassisMat);
    this.playChassisMesh.xb = {pointerEvents: 'none'};
    this.playGroup.add(this.playChassisMesh);

    const playBorderGeo = new THREE.EdgesGeometry(playBaseGeo);
    this.playBorderMesh = new THREE.LineSegments(playBorderGeo, borderMat);
    this.playBorderMesh.xb = {pointerEvents: 'none'};
    this.playGroup.add(this.playBorderMesh);

    const pauseBtn = this.createPhysicalButton({
      id: 'pause',
      mode: 'play',
      label: 'Pause',
      accentHex: '#fbbf24',
      width: 0.0375,
      height: 0.0175,
      x: -0.0202,
      y: 0,
      onPress: () => this.callbacks.onTogglePause(),
    });
    const endBtn = this.createPhysicalButton({
      id: 'end',
      mode: 'play',
      label: 'End',
      accentHex: '#f87171',
      width: 0.0375,
      height: 0.0175,
      x: 0.0202,
      y: 0,
      onPress: () => this.callbacks.onEndPlayMode(),
    });
    const moveModePlayBtn = this.createPhysicalButton({
      id: 'moveModePlay',
      mode: 'play',
      pausedOnly: true,
      label: 'Free Form',
      accentHex: '#60a5fa',
      width: 0.0375,
      height: 0.0175,
      x: -0.0202,
      y: -0.0102,
      onPress: () => this.callbacks.onCycleMovementMode(),
    });
    moveModePlayBtn.group.visible = false;

    const gridSnapPlayBtn = this.createPhysicalButton({
      id: 'gridSnapPlay',
      mode: 'play',
      pausedOnly: true,
      label: 'Snap OFF',
      accentHex: '#38bdf8',
      width: 0.0375,
      height: 0.0175,
      x: 0.0202,
      y: -0.0102,
      onPress: () => this.callbacks.onToggleGridSnap(),
    });
    gridSnapPlayBtn.group.visible = false;

    this.playGroup.add(
      pauseBtn.group,
      endBtn.group,
      moveModePlayBtn.group,
      gridSnapPlayBtn.group
    );
    this.playGroup.visible = false;

    this.add(this.chassisGroup, this.playGroup);

    this.disposableGeos.push(
      watchBaseGeo,
      watchBorderGeo,
      playBaseGeo,
      playBorderGeo,
      dialGeo,
      bezelGeo,
      majorTickGeo,
      minorTickGeo,
      watchHandGeo,
      hubGeo
    );
    this.disposableMats.push(
      chassisMat,
      borderMat,
      dialMat,
      this.clockBezelMat,
      majorTickMat,
      minorTickMat,
      this.clockHandMat,
      hubMat
    );
  }

  private createPhysicalButton(cfg: {
    id: WristButtonId;
    mode: WristMenuMode;
    pausedOnly?: boolean;
    label: string;
    accentHex: string;
    width: number;
    height: number;
    x: number;
    y: number;
    onPress: () => void;
  }): PhysicalWristButton {
    const group = new THREE.Group();
    group.name = `WristButton_${cfg.id}`;
    group.position.set(cfg.x, cfg.y, 0.0042);
    group.xb = {pointerEvents: 'none'};

    const capDepth = 0.006;
    const capGeo = new THREE.BoxGeometry(cfg.width, cfg.height, capDepth);
    const capMat = new THREE.MeshStandardMaterial({
      color: 0x20232c,
      roughness: 0.36,
      metalness: 0.4,
    });
    const capMesh = new THREE.Mesh(capGeo, capMat);
    capMesh.position.z = capDepth * 0.5;
    capMesh.xb = {pointerEvents: 'none'};
    group.add(capMesh);

    // Match canvas resolution EXACTLY to physical face aspect ratio so text never stretches!
    const faceW = Math.max(0.008, cfg.width - 0.0018);
    const faceH = Math.max(0.006, cfg.height - 0.0018);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(128, Math.round(faceW * BUTTON_CANVAS_PX_PER_M));
    canvas.height = Math.max(56, Math.round(faceH * BUTTON_CANVAS_PX_PER_M));
    drawButtonFace(canvas, cfg.label, cfg.accentHex, false, false);

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;

    const faceGeo = new THREE.PlaneGeometry(faceW, faceH);
    const faceMat = new THREE.MeshBasicMaterial({map: texture});
    const faceMesh = new THREE.Mesh(faceGeo, faceMat);
    faceMesh.position.z = capDepth * 0.5 + 0.0004;
    faceMesh.xb = {pointerEvents: 'none'};
    capMesh.add(faceMesh);

    const rimGeo = new THREE.EdgesGeometry(capGeo);
    const rimMat = new THREE.LineBasicMaterial({
      color: 0x7c8396,
      transparent: true,
      opacity: 0.5,
    });
    const rim = new THREE.LineSegments(rimGeo, rimMat);
    rim.xb = {pointerEvents: 'none'};
    capMesh.add(rim);

    const ledGeo = new THREE.BoxGeometry(cfg.width * 0.55, 0.0011, 0.0009);
    const ledMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(cfg.accentHex),
      transparent: true,
      opacity: 0.35,
    });
    const led = new THREE.Mesh(ledGeo, ledMat);
    led.position.set(0, cfg.height * 0.5 - 0.0005, capDepth * 0.5 + 0.0002);
    led.xb = {pointerEvents: 'none'};
    capMesh.add(led);

    this.disposableGeos.push(capGeo, faceGeo, rimGeo, ledGeo);
    this.disposableMats.push(capMat, faceMat, rimMat, ledMat);
    this.disposableTexs.push(texture);

    const btn: PhysicalWristButton = {
      id: cfg.id,
      mode: cfg.mode,
      pausedOnly: cfg.pausedOnly,
      group,
      capMesh,
      capMat,
      faceMat,
      ledMat,
      rimMat,
      canvas,
      texture,
      halfW: cfg.width * 0.5,
      halfH: cfg.height * 0.5,
      baseZ: capDepth * 0.5,
      pressDepth: 0,
      pressAnim: 0,
      isPressedDown: false,
      label: cfg.label,
      accentHex: cfg.accentHex,
      active: false,
      hovered: false,
      onPress: cfg.onPress,
    };

    this.buttons.push(btn);
    return btn;
  }

  private redrawButton(btn: PhysicalWristButton): void {
    drawButtonFace(
      btn.canvas,
      btn.label,
      btn.accentHex,
      btn.active,
      btn.hovered
    );
    btn.texture.needsUpdate = true;
    btn.rimMat.color.setHex(
      btn.hovered ? 0xffffff : btn.active ? 0xe1e2e8 : 0x7c8396
    );
    btn.rimMat.opacity = btn.hovered ? 0.95 : btn.active ? 0.85 : 0.45;
    btn.ledMat.opacity = btn.active ? 1.0 : btn.hovered ? 0.85 : 0.35;
  }

  get isDialActive(): boolean {
    return this.dialEngaged;
  }

  get isMenuVisible(): boolean {
    return this.visible;
  }

  setMode(mode: WristMenuMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    const isEdit = mode === 'edit';
    this.chassisGroup.visible = isEdit;
    this.editButtonsGroup.visible = isEdit;
    this.playGroup.visible = !isEdit;

    if (!isEdit) {
      this.endDialInteraction();
    }
    for (const btn of this.buttons) {
      btn.isPressedDown = false;
      btn.pressDepth = 0;
      if (btn.hovered) {
        btn.hovered = false;
        this.redrawButton(btn);
      }
    }
  }

  setTimelineStatus(_counterText: string, stepIndex?: number): void {
    if (typeof stepIndex === 'number' && !this.dialEngaged) {
      this.lockedDetentIndex = stepIndex;
    }
  }

  setMovementMode(mode: MovementMode): void {
    const label =
      mode === 'freeform'
        ? 'Free Form'
        : mode === 'teleport'
          ? 'Teleport'
          : 'Player';
    const accentHex =
      mode === 'freeform'
        ? '#60a5fa'
        : mode === 'teleport'
          ? '#a78bfa'
          : '#34d399';
    for (const id of ['moveModeEdit', 'moveModePlay'] as const) {
      const btn = this.buttons.find((b) => b.id === id);
      if (!btn) continue;
      btn.label = label;
      btn.accentHex = accentHex;
      btn.active = true;
      btn.ledMat.color.set(accentHex);
      this.redrawButton(btn);
    }
  }

  setGridSnapActive(active: boolean): void {
    for (const id of ['gridSnapEdit', 'gridSnapPlay'] as const) {
      const btn = this.buttons.find((b) => b.id === id);
      if (!btn) continue;
      btn.active = active;
      btn.label = active ? 'Snap ON' : 'Snap OFF';
      this.redrawButton(btn);
    }
  }

  setPaused(paused: boolean): void {
    this.playPaused = paused;
    const pauseBtn = this.buttons.find((b) => b.id === 'pause');
    const endBtn = this.buttons.find((b) => b.id === 'end');
    const moveBtn = this.buttons.find((b) => b.id === 'moveModePlay');
    const snapBtn = this.buttons.find((b) => b.id === 'gridSnapPlay');

    if (pauseBtn) {
      pauseBtn.active = paused;
      pauseBtn.label = paused ? 'Continue' : 'Pause';
      pauseBtn.accentHex = paused ? '#4ade80' : '#fbbf24';
      pauseBtn.ledMat.color.set(pauseBtn.accentHex);
      pauseBtn.group.position.set(-0.0202, paused ? 0.0102 : 0, 0.0042);
      this.redrawButton(pauseBtn);
    }
    if (endBtn) {
      endBtn.group.position.set(0.0202, paused ? 0.0102 : 0, 0.0042);
    }
    if (moveBtn) {
      moveBtn.group.visible = paused;
      moveBtn.group.position.set(-0.0202, -0.0102, 0.0042);
    }
    if (snapBtn) {
      snapBtn.group.visible = paused;
      snapBtn.group.position.set(0.0202, -0.0102, 0.0042);
    }

    const heightScale = paused ? 1.72 : 1.0;
    this.playChassisMesh.scale.set(1, heightScale, 1);
    this.playBorderMesh.scale.set(1, heightScale, 1);
  }

  private endDialInteraction(): void {
    if (!this.dialEngaged) return;
    this.dialEngaged = false;
    this.detentAccumRad = 0;
    this.updateDialHighlight();
  }

  private updateDialHighlight(): void {
    if (this.dialEngaged) {
      this.clockHandMat.emissive.setHex(0x60a5fa);
      this.clockHandMat.emissiveIntensity = 0.8;
      this.clockBezelMat.color.setHex(0xffffff);
    } else if (this.dialHovered) {
      this.clockHandMat.emissive.setHex(0x60a5fa);
      this.clockHandMat.emissiveIntensity = 0.55;
      this.clockBezelMat.color.setHex(0xe1e2e8);
    } else {
      this.clockHandMat.emissive.setHex(0x161c2a);
      this.clockHandMat.emissiveIntensity = 0.3;
      this.clockBezelMat.color.setHex(0x9ea6b6);
    }
  }

  private applyDetentAngle(nextAngle: number): void {
    let delta = nextAngle - this.lastInputAngle;
    while (delta > Math.PI) delta -= Math.PI * 2;
    while (delta < -Math.PI) delta += Math.PI * 2;
    this.lastInputAngle = nextAngle;

    this.detentAccumRad += delta;

    // Counter-clockwise (+delta) = rewind (-1), clockwise (-delta) = redo (+1)
    while (this.detentAccumRad >= DETENT_STEP_RAD) {
      this.detentAccumRad -= DETENT_STEP_RAD;
      const stepped = this.callbacks.onTimelineStep(-1);
      if (stepped) {
        this.lockedDetentIndex -= 1;
        this.flashHand(0xfbbf24);
      } else {
        this.flashHand(0xef4444);
      }
    }

    while (this.detentAccumRad <= -DETENT_STEP_RAD) {
      this.detentAccumRad += DETENT_STEP_RAD;
      const stepped = this.callbacks.onTimelineStep(1);
      if (stepped) {
        this.lockedDetentIndex += 1;
        this.flashHand(0x4ade80);
      } else {
        this.flashHand(0xef4444);
      }
    }
  }

  private flashHand(hex: number): void {
    this.flashColor.setHex(hex);
    this.flashTimer = 0.2;
  }

  /**
   * Updates wrist pose from the left inner wrist AND drives **index-finger-only**
   * physical button pokes and watch-hand rotation from the right index fingertip.
   */
  updateFromHands(
    leftHand: HandPinchState,
    rightHand: HandPinchState,
    camera: THREE.Camera | null
  ): boolean {
    if (!leftHand.tracked || !camera) {
      if (!this.dialEngaged) {
        this.isRevealed = false;
        this.visible = false;
        this.hasPoseInitialized = false;
      }
    } else {
      camera.getWorldPosition(_camPos);
      _toCam.subVectors(_camPos, leftHand.wristPos);
      const dist = _toCam.length();
      if (dist > 1e-4) {
        _toCam.divideScalar(dist);
        const facingScore = leftHand.palmNormal.dot(_toCam);
        if (this.dialEngaged) {
          this.isRevealed = true;
        } else if (!this.isRevealed && facingScore > SHOW_DOT_THRESHOLD) {
          this.isRevealed = true;
        } else if (this.isRevealed && facingScore < HIDE_DOT_THRESHOLD) {
          this.isRevealed = false;
        }
      }

      this.visible = this.isRevealed;
      if (this.isRevealed) {
        _targetPos
          .copy(leftHand.wristPos)
          .addScaledVector(leftHand.palmNormal, 0.018)
          .addScaledVector(leftHand.forwardDir, -0.032);

        _axisZ.copy(leftHand.palmNormal).normalize();
        _axisX.copy(leftHand.forwardDir).normalize();
        _axisY.crossVectors(_axisZ, _axisX);
        if (_axisY.lengthSq() < 1e-5) {
          _axisY.set(0, 1, 0);
        } else {
          _axisY.normalize();
        }
        _axisX.crossVectors(_axisY, _axisZ).normalize();
        _basisMat.makeBasis(_axisX, _axisY, _axisZ);
        _targetQuat.setFromRotationMatrix(_basisMat);

        const lerpFactor = this.dialEngaged ? 0.1 : 0.42;
        if (!this.hasPoseInitialized) {
          this.position.copy(_targetPos);
          this.quaternion.copy(_targetQuat);
          this.hasPoseInitialized = true;
        } else {
          this.position.lerp(_targetPos, lerpFactor);
          this.quaternion.slerp(_targetQuat, lerpFactor);
        }
      } else {
        this.hasPoseInitialized = false;
        this.endDialInteraction();
      }
    }

    // Mechanical detent watch-hand animation
    const targetHandAngle =
      Math.PI / 2 - this.lockedDetentIndex * DETENT_STEP_RAD;
    let angleErr = targetHandAngle - this.displayedHandAngle;
    while (angleErr > Math.PI) angleErr -= Math.PI * 2;
    while (angleErr < -Math.PI) angleErr += Math.PI * 2;
    this.displayedHandAngle += angleErr * 0.42;
    this.clockHandRotor.rotation.z = this.displayedHandAngle;

    if (this.flashTimer > 0) {
      this.flashTimer = Math.max(0, this.flashTimer - 0.016);
      const t = this.flashTimer / 0.2;
      this.clockHandMat.color.lerpColors(this.baseHandColor, this.flashColor, t);
    }

    // Physical INDEX-FINGER-ONLY interaction on buttons & watch timeline
    let indexTouchingBand = false;
    if (this.visible && rightHand.tracked && rightHand.hasFingertips) {
      this.updateWorldMatrix(true, true);
      const tip = rightHand.indexTip;
      const now = performance.now();

      for (const btn of this.buttons) {
        if (
          btn.mode !== this.mode ||
          (btn.pausedOnly && !this.playPaused)
        ) {
          btn.isPressedDown = false;
          btn.pressDepth = 0;
          continue;
        }
        _localPoint.copy(tip);
        btn.group.worldToLocal(_localPoint);

        const inXY =
          Math.abs(_localPoint.x) <= btn.halfW + 0.0055 &&
          Math.abs(_localPoint.y) <= btn.halfH + 0.0055;
        const nearHover = inXY && _localPoint.z >= -0.01 && _localPoint.z <= 0.022;
        const pressedZone = inXY && _localPoint.z >= -0.01 && _localPoint.z <= 0.0085;

        if (btn.hovered !== nearHover) {
          btn.hovered = nearHover;
          this.redrawButton(btn);
        }
        if (nearHover) {
          indexTouchingBand = true;
        }

        if (inXY && _localPoint.z < 0.014 && _localPoint.z > -0.01) {
          const push = THREE.MathUtils.clamp((0.014 - _localPoint.z) / 0.008, 0, 1);
          btn.pressDepth = push * 0.003;
        } else {
          btn.pressDepth = 0;
        }

        if (pressedZone && !btn.isPressedDown && !this.dialEngaged) {
          btn.isPressedDown = true;
          if (now - this.lastButtonPressMs > 320) {
            this.lastButtonPressMs = now;
            btn.pressAnim = 1.0;
            btn.onPress();
          }
        } else if (!inXY || _localPoint.z > 0.015) {
          btn.isPressedDown = false;
        }
      }

      // Watch Timeline dial scrubbing (Edit Mode)
      if (this.mode === 'edit') {
        this.clockRoot.updateWorldMatrix(true, false);
        _localPoint.copy(tip);
        this.clockRoot.worldToLocal(_localPoint);
        const radial = Math.hypot(_localPoint.x, _localPoint.y);

        const nearDial =
          radial <= WATCH_RADIUS + 0.012 &&
          _localPoint.z >= -0.012 &&
          _localPoint.z <= 0.024;
        const touchingDial =
          radial <= WATCH_RADIUS + 0.01 &&
          _localPoint.z >= -0.012 &&
          _localPoint.z <= 0.014;
        const stillInDialRange =
          radial <= WATCH_RADIUS + 0.036 &&
          _localPoint.z >= -0.022 &&
          _localPoint.z <= 0.032;

        if (this.dialHovered !== nearDial) {
          this.dialHovered = nearDial;
          this.updateDialHighlight();
        }
        if (nearDial || this.dialEngaged) {
          indexTouchingBand = true;
        }

        if (!this.dialEngaged) {
          if (touchingDial && radial >= 0.0035) {
            this.dialEngaged = true;
            this.lastInputAngle = Math.atan2(_localPoint.y, _localPoint.x);
            this.detentAccumRad = 0;
            this.updateDialHighlight();
          }
        } else if (!stillInDialRange) {
          this.endDialInteraction();
        } else if (radial >= 0.003) {
          const angle = Math.atan2(_localPoint.y, _localPoint.x);
          this.applyDetentAngle(angle);
        }
      } else {
        this.endDialInteraction();
      }
    } else {
      this.endDialInteraction();
      for (const btn of this.buttons) {
        btn.isPressedDown = false;
        btn.pressDepth = 0;
        if (btn.hovered) {
          btn.hovered = false;
          this.redrawButton(btn);
        }
      }
    }

    // Animate physical keycap depression
    for (const btn of this.buttons) {
      let travel = btn.pressDepth;
      if (btn.pressAnim > 0) {
        btn.pressAnim = Math.max(0, btn.pressAnim - 0.14);
        travel = Math.max(travel, Math.sin(btn.pressAnim * Math.PI) * 0.003);
      }
      btn.capMesh.position.z = btn.baseZ - travel;
    }

    return indexTouchingBand;
  }

  dispose(): void {
    for (const g of this.disposableGeos) g.dispose();
    for (const m of this.disposableMats) m.dispose();
    for (const t of this.disposableTexs) t.dispose();
  }
}
