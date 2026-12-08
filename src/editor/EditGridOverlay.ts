import * as THREE from 'three';

const DEFAULT_GRID_EXTENT_M = 16.0;
const MIN_GRID_EXTENT_M = 1.0;
const MAX_GRID_EXTENT_M = 200.0;
const MAX_LINES_PER_SIDE = 160;
const GRID_Y_OFFSET = 0.0015;

/**
 * Lightweight Edit-Mode floor grid and world-origin indicator.
 *
 * Renders the entire grid + X/Y/Z origin axes in a SINGLE `THREE.LineSegments`
 * draw call (plus one tiny origin ring) using vertex colors so it adds
 * effectively zero CPU/GPU overhead on standalone XR headsets.
 */
export class EditGridOverlay extends THREE.Group {
  private gridLines: THREE.LineSegments | null = null;
  private gridGeo: THREE.BufferGeometry | null = null;
  private readonly gridMat: THREE.LineBasicMaterial;
  private readonly originRingGeo: THREE.RingGeometry;
  private readonly originRingMat: THREE.MeshBasicMaterial;
  private readonly originRingMesh: THREE.Mesh;

  private gridSizeM = 0.25;
  private gridExtentM = DEFAULT_GRID_EXTENT_M;

  constructor(initialGridSize = 0.25, initialGridExtent = DEFAULT_GRID_EXTENT_M) {
    super();
    this.name = 'EditGridOverlay';
    this.xb = {pointerEvents: 'none'};

    this.gridMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.72,
      depthTest: true,
      depthWrite: true,
    });

    this.originRingGeo = new THREE.RingGeometry(0.055, 0.072, 32);
    this.originRingGeo.rotateX(-Math.PI / 2);
    this.originRingMat = new THREE.MeshBasicMaterial({
      color: 0xe2e8f0,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthTest: true,
      depthWrite: true,
    });
    this.originRingMesh = new THREE.Mesh(this.originRingGeo, this.originRingMat);
    this.originRingMesh.position.y = GRID_Y_OFFSET + 0.001;
    this.originRingMesh.xb = {pointerEvents: 'none'};
    this.originRingMesh.renderOrder = 2;
    this.add(this.originRingMesh);

    this.gridExtentM = THREE.MathUtils.clamp(
      Number.isFinite(initialGridExtent)
        ? initialGridExtent
        : DEFAULT_GRID_EXTENT_M,
      MIN_GRID_EXTENT_M,
      MAX_GRID_EXTENT_M
    );
    this.setGridSize(initialGridSize);
  }

  getGridSize(): number {
    return this.gridSizeM;
  }

  getGridExtent(): number {
    return this.gridExtentM;
  }

  setGridVisible(visible: boolean): void {
    this.visible = visible;
  }

  setGridSize(sizeM: number): void {
    const safeSize = THREE.MathUtils.clamp(
      Number.isFinite(sizeM) ? sizeM : 0.25,
      0.01,
      50.0
    );
    if (this.gridLines && Math.abs(safeSize - this.gridSizeM) < 1e-5) {
      return;
    }
    this.gridSizeM = safeSize;
    this.rebuildGeometry();
  }

  setGridExtent(extentM: number): void {
    const safeExtent = THREE.MathUtils.clamp(
      Number.isFinite(extentM) ? extentM : DEFAULT_GRID_EXTENT_M,
      MIN_GRID_EXTENT_M,
      MAX_GRID_EXTENT_M
    );
    if (this.gridLines && Math.abs(safeExtent - this.gridExtentM) < 1e-4) {
      return;
    }
    this.gridExtentM = safeExtent;
    this.rebuildGeometry();
  }

  private rebuildGeometry(): void {
    if (this.gridLines) {
      this.remove(this.gridLines);
      this.gridLines = null;
    }
    if (this.gridGeo) {
      this.gridGeo.dispose();
      this.gridGeo = null;
    }

    const step = this.gridSizeM;
    const halfTarget = this.gridExtentM * 0.5;
    const countPerSide = Math.min(
      MAX_LINES_PER_SIDE,
      Math.max(1, Math.round(halfTarget / step))
    );
    const halfExtent = Math.max(halfTarget, countPerSide * step);

    const positions: number[] = [];
    const colors: number[] = [];

    const minorR = 0.42;
    const minorG = 0.47;
    const minorB = 0.56;
    const majorR = 0.68;
    const majorG = 0.74;
    const majorB = 0.85;

    const pushSegment = (
      x1: number,
      y1: number,
      z1: number,
      x2: number,
      y2: number,
      z2: number,
      r: number,
      g: number,
      b: number
    ) => {
      positions.push(x1, y1, z1, x2, y2, z2);
      colors.push(r, g, b, r, g, b);
    };

    const y = GRID_Y_OFFSET;

    // Grid lines parallel to X and Z (skipping i === 0, drawn cleanly as origin axes)
    for (let i = -countPerSide; i <= countPerSide; i++) {
      if (i === 0) continue;
      const coord = i * step;
      const isMajor = i % 4 === 0;
      const fade = Math.max(0.22, 1 - (Math.abs(i) / countPerSide) * 0.65);
      const r = (isMajor ? majorR : minorR) * fade;
      const g = (isMajor ? majorG : minorG) * fade;
      const b = (isMajor ? majorB : minorB) * fade;

      pushSegment(-halfExtent, y, coord, halfExtent, y, coord, r, g, b);
      pushSegment(coord, y, -halfExtent, coord, y, halfExtent, r, g, b);
    }

    // Center X axis line (subtle muted -X, vivid red +X)
    pushSegment(-halfExtent, y + 0.0006, 0, 0, y + 0.0006, 0, 0.55, 0.34, 0.36);
    pushSegment(0, y + 0.0008, 0, halfExtent, y + 0.0008, 0, 0.96, 0.36, 0.38);

    // Center Z axis line (subtle muted -Z, vivid blue +Z)
    pushSegment(0, y + 0.0006, -halfExtent, 0, y + 0.0006, 0, 0.34, 0.44, 0.62);
    pushSegment(0, y + 0.0008, 0, 0, y + 0.0008, halfExtent, 0.36, 0.64, 0.98);

    // Origin +Y vertical indicator post (crisp green up-tick at 0,0,0)
    const originAxisLen = Math.max(0.28, Math.min(0.6, step * 1.6));
    pushSegment(0, y, 0, 0, y + originAxisLen, 0, 0.34, 0.88, 0.52);

    // Crisp origin tick arrowheads on +X and +Z at 0.32m for unmistakable origin orientation
    const tick = 0.036;
    const tipDist = Math.min(0.45, halfExtent * 0.4);
    pushSegment(tipDist, y + 0.001, 0, tipDist - tick, y + 0.001, tick * 0.6, 0.96, 0.36, 0.38);
    pushSegment(tipDist, y + 0.001, 0, tipDist - tick, y + 0.001, -tick * 0.6, 0.96, 0.36, 0.38);
    pushSegment(0, y + 0.001, tipDist, tick * 0.6, y + 0.001, tipDist - tick, 0.36, 0.64, 0.98);
    pushSegment(0, y + 0.001, tipDist, -tick * 0.6, y + 0.001, tipDist - tick, 0.36, 0.64, 0.98);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.computeBoundingSphere();

    this.gridGeo = geo;
    this.gridLines = new THREE.LineSegments(geo, this.gridMat);
    this.gridLines.name = 'EditGridLines';
    this.gridLines.xb = {pointerEvents: 'none'};
    this.gridLines.renderOrder = 1;
    this.add(this.gridLines);
  }

  dispose(): void {
    this.gridGeo?.dispose();
    this.gridMat.dispose();
    this.originRingGeo.dispose();
    this.originRingMat.dispose();
  }
}
