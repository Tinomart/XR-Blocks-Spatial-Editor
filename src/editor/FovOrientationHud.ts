import * as THREE from 'three';

const HUD_DEPTH = 0.52;
const ELLIPSE_RX = 0.165;
const ELLIPSE_RY = 0.115;

// Angular thresholds (radians from camera forward center)
const OBJECT_SHOW_ANGLE = THREE.MathUtils.degToRad(21);
const OBJECT_FULL_ANGLE = THREE.MathUtils.degToRad(34);
const MENU_SHOW_ANGLE = THREE.MathUtils.degToRad(23);
const MENU_FULL_ANGLE = THREE.MathUtils.degToRad(36);

const _camPos = new THREE.Vector3();
const _camQuat = new THREE.Quaternion();
const _camQuatInv = new THREE.Quaternion();
const _targetWorld = new THREE.Vector3();
const _localDir = new THREE.Vector3();

function createChevronArrowGeometry(scale: number): THREE.ShapeGeometry {
  // Clean minimalist arrowhead pointing along +X (right)
  const s = scale;
  const shape = new THREE.Shape();
  shape.moveTo(s * 0.9, 0);
  shape.lineTo(-s * 0.55, s * 0.62);
  shape.lineTo(-s * 0.18, 0);
  shape.lineTo(-s * 0.55, -s * 0.62);
  shape.closePath();
  return new THREE.ShapeGeometry(shape);
}

interface IndicatorArrow {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  currentOpacity: number;
  currentAngle: number;
  hasAngle: boolean;
}

/**
 * Minimalist FOV-edge directional orientation HUD.
 *
 * Displays subtle arrowhead chevrons near the perimeter of the user's FOV
 * whenever targets are outside central view:
 * - Sky-blue chevron: points toward the Player Spawn indicator.
 * - Orange chevron: points toward the currently selected 3D object (if any).
 * - Warm-white chevron: points toward the Main Studio Menu.
 */
const FPS_CANVAS_W = 384;
const FPS_CANVAS_H = 76;
const FPS_REDRAW_INTERVAL_MS = 500;

export interface FramePerfSample {
  appMs: number;
  xbMs: number;
  glMs: number;
  drawCalls: number;
}

export class FovOrientationHud extends THREE.Group {
  private readonly playerArrow: IndicatorArrow;
  private readonly selectedArrow: IndicatorArrow;
  private readonly menuArrow: IndicatorArrow;
  private readonly disposableGeos: THREE.BufferGeometry[] = [];
  private readonly disposableMats: THREE.Material[] = [];

  // Face-locked FPS / APP / XB / GL / DrawCall diagnostic badge
  private readonly fpsCanvas: HTMLCanvasElement;
  private readonly fpsCtx: CanvasRenderingContext2D | null;
  private readonly fpsTexture: THREE.CanvasTexture;
  private readonly fpsMesh: THREE.Mesh;
  private lastFrameTs = 0;
  private accumFrames = 0;
  private accumTimeMs = 0;
  private accumAppMs = 0;
  private accumXbMs = 0;
  private accumGlMs = 0;
  private lastDrawCalls = 0;
  private lastRedrawTs = 0;
  private lastRenderedKey = '';

  constructor() {
    super();
    this.name = 'FovOrientationHud';
    this.xb = {pointerEvents: 'none'};

    this.playerArrow = this.createArrow('FovArrowPlayer', 0x60a5fa, 0.0145);
    this.selectedArrow = this.createArrow('FovArrowSelected', 0xf97316, 0.0145);
    this.menuArrow = this.createArrow('FovArrowMainMenu', 0xe1e2e8, 0.013);

    this.fpsCanvas = document.createElement('canvas');
    this.fpsCanvas.width = FPS_CANVAS_W;
    this.fpsCanvas.height = FPS_CANVAS_H;
    this.fpsCtx = this.fpsCanvas.getContext('2d');

    this.fpsTexture = new THREE.CanvasTexture(this.fpsCanvas);
    this.fpsTexture.colorSpace = THREE.SRGBColorSpace;
    this.fpsTexture.generateMipmaps = false;
    this.fpsTexture.minFilter = THREE.LinearFilter;
    this.fpsTexture.magFilter = THREE.LinearFilter;

    const fpsGeo = new THREE.PlaneGeometry(0.145, 0.029);
    const fpsMat = new THREE.MeshBasicMaterial({
      map: this.fpsTexture,
      transparent: true,
      opacity: 0.92,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.fpsMesh = new THREE.Mesh(fpsGeo, fpsMat);
    this.fpsMesh.name = 'FovFpsDiagnosticBadge';
    this.fpsMesh.position.set(0, 0.124, -HUD_DEPTH + 0.004);
    this.fpsMesh.renderOrder = 970;
    this.fpsMesh.frustumCulled = false;
    this.fpsMesh.xb = {pointerEvents: 'none'};
    this.add(this.fpsMesh);

    this.disposableGeos.push(fpsGeo);
    this.disposableMats.push(fpsMat);
    this.drawFpsBadge(0, 0, 0, 0, 0, 0);
  }

  private drawFpsBadge(
    fps: number,
    avgDtMs: number,
    avgAppMs: number,
    avgXbMs: number,
    avgGlMs: number,
    drawCalls: number
  ): void {
    const ctx = this.fpsCtx;
    if (!ctx) return;

    const fpsLabel = fps > 0 ? `${Math.round(fps)} FPS` : '-- FPS';
    const dtLabel = avgDtMs > 0 ? `DT ${avgDtMs.toFixed(1)}ms` : 'DT --';
    const dcLabel = `DC ${drawCalls}`;
    const line2 = `APP ${avgAppMs.toFixed(1)}ms | XB ${avgXbMs.toFixed(1)}ms | GL ${avgGlMs.toFixed(1)}ms`;
    const key = `${fpsLabel}|${dtLabel}|${dcLabel}|${line2}`;
    if (key === this.lastRenderedKey) return;
    this.lastRenderedKey = key;

    ctx.clearRect(0, 0, FPS_CANVAS_W, FPS_CANVAS_H);

    // Rounded dark translucent pill
    const r = 15;
    ctx.fillStyle = 'rgba(12, 15, 22, 0.84)';
    ctx.beginPath();
    ctx.moveTo(r, 3);
    ctx.lineTo(FPS_CANVAS_W - r, 3);
    ctx.quadraticCurveTo(FPS_CANVAS_W - 3, 3, FPS_CANVAS_W - 3, r);
    ctx.lineTo(FPS_CANVAS_W - 3, FPS_CANVAS_H - r);
    ctx.quadraticCurveTo(
      FPS_CANVAS_W - 3,
      FPS_CANVAS_H - 3,
      FPS_CANVAS_W - r,
      FPS_CANVAS_H - 3
    );
    ctx.lineTo(r, FPS_CANVAS_H - 3);
    ctx.quadraticCurveTo(3, FPS_CANVAS_H - 3, 3, FPS_CANVAS_H - r);
    ctx.lineTo(3, r);
    ctx.quadraticCurveTo(3, 3, r, 3);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Status dot: green >= 65 fps, amber >= 45 fps, red < 45 fps
    const dotColor =
      fps <= 0
        ? '#94a3b8'
        : fps >= 65
          ? '#4ade80'
          : fps >= 45
            ? '#fbbf24'
            : '#f87171';
    ctx.fillStyle = dotColor;
    ctx.beginPath();
    ctx.arc(20, 25, 6, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#f8fafc';
    ctx.font = '700 18px monospace';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(fpsLabel, 35, 26);

    ctx.fillStyle = '#e2e8f0';
    ctx.font = '600 15px monospace';
    ctx.fillText(`| ${dtLabel} | ${dcLabel}`, 120, 26);

    // Line 2: granular CPU breakdown (APP script vs XRBlocks/UIKit vs WebGL render)
    ctx.fillStyle = '#93c5fd';
    ctx.font = '600 14px monospace';
    ctx.fillText(line2, 18, 55);

    this.fpsTexture.needsUpdate = true;
  }

  private profilingHudVisible = true;

  setProfilingHudVisible(visible: boolean): void {
    this.profilingHudVisible = visible;
    this.fpsMesh.visible = visible;
  }

  recordFrameTiming(sample: FramePerfSample, nowMs = performance.now()): void {
    if (!this.profilingHudVisible) {
      this.lastFrameTs = nowMs;
      return;
    }
    if (this.lastFrameTs > 0) {
      const dt = nowMs - this.lastFrameTs;
      if (dt > 0 && dt < 2000) {
        this.accumFrames += 1;
        this.accumTimeMs += dt;
        this.accumAppMs += sample.appMs;
        this.accumXbMs += sample.xbMs;
        this.accumGlMs += sample.glMs;
      }
    }
    this.lastDrawCalls = sample.drawCalls;
    this.lastFrameTs = nowMs;

    if (nowMs - this.lastRedrawTs >= FPS_REDRAW_INTERVAL_MS) {
      this.lastRedrawTs = nowMs;
      const n = Math.max(1, this.accumFrames);
      const fps =
        this.accumTimeMs > 0 ? (this.accumFrames * 1000) / this.accumTimeMs : 0;
      const avgDt = this.accumTimeMs / n;
      const avgApp = this.accumFrames > 0 ? this.accumAppMs / n : sample.appMs;
      const avgXb = this.accumFrames > 0 ? this.accumXbMs / n : sample.xbMs;
      const avgGl = this.accumFrames > 0 ? this.accumGlMs / n : sample.glMs;
      this.drawFpsBadge(fps, avgDt, avgApp, avgXb, avgGl, this.lastDrawCalls);
      this.accumFrames = 0;
      this.accumTimeMs = 0;
      this.accumAppMs = 0;
      this.accumXbMs = 0;
      this.accumGlMs = 0;
    }
  }

  private createArrow(
    name: string,
    hexColor: number,
    size: number
  ): IndicatorArrow {
    const geo = createChevronArrowGeometry(size);
    const mat = new THREE.MeshBasicMaterial({
      color: hexColor,
      transparent: true,
      opacity: 0,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name;
    mesh.visible = false;
    mesh.renderOrder = 960;
    mesh.frustumCulled = false;
    mesh.xb = {pointerEvents: 'none'};
    this.add(mesh);

    this.disposableGeos.push(geo);
    this.disposableMats.push(mat);

    return {
      mesh,
      mat,
      currentOpacity: 0,
      currentAngle: 0,
      hasAngle: false,
    };
  }

  updateIndicators(
    camera: THREE.Camera | null,
    playerTarget: THREE.Object3D | null,
    selectedTarget: THREE.Object3D | null,
    mainMenuTarget: THREE.Object3D | null,
    showArrows: boolean
  ): void {
    if (!camera) {
      this.visible = false;
      return;
    }

    camera.updateWorldMatrix(true, false);
    camera.getWorldPosition(_camPos);
    camera.getWorldQuaternion(_camQuat);
    this.position.copy(_camPos);
    this.quaternion.copy(_camQuat);
    this.visible = true;

    if (!showArrows) {
      this.playerArrow.mesh.visible = false;
      this.playerArrow.currentOpacity = 0;
      this.selectedArrow.mesh.visible = false;
      this.selectedArrow.currentOpacity = 0;
      this.menuArrow.mesh.visible = false;
      this.menuArrow.currentOpacity = 0;
      return;
    }

    _camQuatInv.copy(_camQuat).invert();

    this.updateSingleArrow(
      this.playerArrow,
      playerTarget && playerTarget.visible ? playerTarget : null,
      OBJECT_SHOW_ANGLE,
      OBJECT_FULL_ANGLE,
      0.92,
      0
    );
    this.updateSingleArrow(
      this.selectedArrow,
      selectedTarget,
      OBJECT_SHOW_ANGLE,
      OBJECT_FULL_ANGLE,
      0.94,
      0.001
    );
    this.updateSingleArrow(
      this.menuArrow,
      mainMenuTarget && mainMenuTarget.visible ? mainMenuTarget : null,
      MENU_SHOW_ANGLE,
      MENU_FULL_ANGLE,
      0.78,
      0.002
    );
  }

  private updateSingleArrow(
    arrow: IndicatorArrow,
    target: THREE.Object3D | null,
    showAngle: number,
    fullAngle: number,
    maxOpacity: number,
    zOffset: number
  ): void {
    let targetOpacity = 0;

    if (target) {
      target.updateWorldMatrix(true, false);
      target.getWorldPosition(_targetWorld);
      _localDir.subVectors(_targetWorld, _camPos);
      const dist = _localDir.length();
      if (dist > 0.08) {
        _localDir.divideScalar(dist).applyQuaternion(_camQuatInv);
        // Camera forward is -Z in camera-local space
        const forwardDot = THREE.MathUtils.clamp(-_localDir.z, -1, 1);
        const offAxisAngle = Math.acos(forwardDot);

        if (offAxisAngle > showAngle) {
          const t = THREE.MathUtils.clamp(
            (offAxisAngle - showAngle) / Math.max(0.01, fullAngle - showAngle),
            0,
            1
          );
          targetOpacity = t * maxOpacity;

          // Project direction onto camera XY plane (handle dead-behind smoothly)
          let px = _localDir.x;
          let py = _localDir.y;
          const xyLen = Math.hypot(px, py);
          if (xyLen < 1e-4) {
            px = 1;
            py = 0;
          } else {
            px /= xyLen;
            py /= xyLen;
          }

          const desiredAngle = Math.atan2(py, px);
          if (!arrow.hasAngle) {
            arrow.currentAngle = desiredAngle;
            arrow.hasAngle = true;
          } else {
            let diff = desiredAngle - arrow.currentAngle;
            while (diff > Math.PI) diff -= Math.PI * 2;
            while (diff < -Math.PI) diff += Math.PI * 2;
            arrow.currentAngle += diff * 0.28;
          }

          const cosA = Math.cos(arrow.currentAngle);
          const sinA = Math.sin(arrow.currentAngle);
          arrow.mesh.position.set(
            cosA * ELLIPSE_RX,
            sinA * ELLIPSE_RY,
            -HUD_DEPTH + zOffset
          );
          arrow.mesh.rotation.set(0, 0, arrow.currentAngle);
        }
      }
    }

    arrow.currentOpacity += (targetOpacity - arrow.currentOpacity) * 0.22;
    if (arrow.currentOpacity < 0.015) {
      arrow.currentOpacity = 0;
      arrow.mesh.visible = false;
      if (!target) arrow.hasAngle = false;
    } else {
      arrow.mesh.visible = true;
      arrow.mat.opacity = arrow.currentOpacity;
    }
  }

  dispose(): void {
    this.fpsTexture.dispose();
    for (const g of this.disposableGeos) g.dispose();
    for (const m of this.disposableMats) m.dispose();
  }
}
