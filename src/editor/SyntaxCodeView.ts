import * as THREE from 'three';
import * as xb from 'xrblocks';

import {textInputBridge, type TextInputTarget} from './TextInputBridge';

export interface SyntaxCodeViewCallbacks {
  onChange?: (code: string) => void;
  onDirty?: () => void;
  onSuggestionsChange?: (suggestions: string[]) => void;
  onFocusChange?: (focused: boolean) => void;
}

interface Token {
  text: string;
  colorIdx: number;
}

const DEFAULT_VIEW_W = 1080;
const DEFAULT_VIEW_H = 594;
const LOGICAL_SCALE = 1.15;
const SUGGESTIONS_DEBOUNCE_MS = 1600;
const IDENTIFIER_CACHE_MIN_INTERVAL_MS = 3000;
const DEFAULT_GUTTER_WIDTH = 56;
const CODE_PAD_X = 12;
const CODE_PAD_Y = 12;
const SCROLLBAR_WIDTH = 12;
const SCROLLBAR_HIT_WIDTH = 36;
const DEFAULT_FONT_SIZE = 18;
const MIN_CODE_FONT_SIZE = 11;
const MAX_CODE_FONT_SIZE = 30;
const MONO_FONT_FAMILY =
  'ui-monospace, "SFMono-Regular", Menlo, Monaco, Consolas, monospace';

// Pure-GPU Monospace Glyph Atlas constants
const ATLAS_W = 512;
const ATLAS_H = 512;
const ATLAS_COLS = 16;
const ATLAS_ROWS = 10;
const ATLAS_CELL_W = 32;
const ATLAS_CELL_H = 48;
const ATLAS_FONT_SIZE = 32;
const ATLAS_MAX_SLOTS = ATLAS_COLS * ATLAS_ROWS; // 160 slots
const MAX_GLYPHS = 3072;
const GLYPH_BUFFER_RING_SIZE = 3;
const MAX_SELECTION_RECTS = 64;

const _codeInvMat = new THREE.Matrix4();
const _codeLocalPt = new THREE.Vector3();
const _codeRay = new THREE.Ray();
const _codeLocalRay = new THREE.Ray();
const _codeQuat = new THREE.Quaternion();
const _codePlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
const _ovPos = new THREE.Vector3();
const _ovQuat = new THREE.Quaternion();
const _ovScale = new THREE.Vector3();
const _ovPresPos = new THREE.Vector3();
const _ovPresQuat = new THREE.Quaternion();
const _ovPresScale = new THREE.Vector3();
const _ovNormal = new THREE.Vector3();
const _ovInvRenderRoot = new THREE.Matrix4();
const _ovRelMat = new THREE.Matrix4();
const _ovFinalMat = new THREE.Matrix4();
const NOOP_RAYCAST = (): void => {};

type CodePressMode = 'none' | 'pending' | 'scroll' | 'select' | 'scrollbar';

const COLORS = {
  bg: '#131418',
  gutterBg: '#18191f',
  border: 'rgba(255, 255, 255, 0.10)',
  borderFocused: 'rgba(225, 226, 232, 0.48)',
  lineNumber: '#636670',
  lineNumberActive: '#c4c6cc',
  comment: '#787b86',
  string: '#86efac',
  number: '#fcd34d',
  keyword: '#d8b4fe',
  type: '#93c5fd',
  func: '#a5b4fc',
  operator: '#989a9f',
  ident: '#e1e2e8',
};

const COLOR_IDX = {
  lineNumber: 0,
  lineNumberActive: 1,
  comment: 2,
  string: 3,
  number: 4,
  keyword: 5,
  type: 6,
  func: 7,
  operator: 8,
  ident: 9,
} as const;

const LINE_NUM_CACHE: string[] = [];
function getCachedLineNumStr(lineNum: number): string {
  let s = LINE_NUM_CACHE[lineNum];
  if (s === undefined) {
    s = String(lineNum);
    LINE_NUM_CACHE[lineNum] = s;
  }
  return s;
}

const JS_KEYWORDS = new Set([
  'import',
  'export',
  'from',
  'default',
  'class',
  'extends',
  'constructor',
  'super',
  'this',
  'new',
  'const',
  'let',
  'var',
  'function',
  'return',
  'if',
  'else',
  'for',
  'while',
  'do',
  'switch',
  'case',
  'break',
  'continue',
  'try',
  'catch',
  'finally',
  'throw',
  'async',
  'await',
  'true',
  'false',
  'null',
  'undefined',
  'typeof',
  'instanceof',
  'in',
  'of',
  'void',
  'delete',
  'static',
  'get',
  'set',
]);

const BUILTIN_TYPES = new Set([
  'THREE',
  'xb',
  'Math',
  'Date',
  'Promise',
  'Array',
  'Object',
  'Map',
  'Set',
  'Number',
  'String',
  'Boolean',
  'JSON',
  'console',
  'window',
  'document',
  'performance',
]);

const MEMBER_COMPLETIONS: Record<string, string[]> = {
  THREE: [
    'Mesh',
    'Group',
    'Object3D',
    'BoxGeometry',
    'SphereGeometry',
    'CylinderGeometry',
    'TorusGeometry',
    'ConeGeometry',
    'PlaneGeometry',
    'IcosahedronGeometry',
    'MeshStandardMaterial',
    'MeshBasicMaterial',
    'MeshPhongMaterial',
    'Color',
    'Vector3',
    'Quaternion',
    'Euler',
    'AmbientLight',
    'DirectionalLight',
    'PointLight',
    'SpotLight',
    'HemisphereLight',
    'TextureLoader',
    'CanvasTexture',
  ],
  xb: [
    'Script',
    'UICard',
    'UIPanel',
    'UIText',
    'UIButton',
    'UIImage',
    'core',
    'getDeltaTime',
    'getElapsedTime',
    'add',
  ],
  Math: [
    'sin',
    'cos',
    'tan',
    'PI',
    'abs',
    'min',
    'max',
    'floor',
    'ceil',
    'round',
    'random',
    'sqrt',
    'pow',
  ],
  this: [
    'add',
    'remove',
    'position',
    'rotation',
    'scale',
    'visible',
    'init',
    'update',
    'onSelectStart',
    'onSelectEnd',
  ],
  position: ['set', 'copy', 'x', 'y', 'z'],
  rotation: ['set', 'x', 'y', 'z'],
  scale: ['set', 'setScalar', 'x', 'y', 'z'],
  material: ['color', 'roughness', 'metalness', 'opacity', 'emissive'],
  console: ['log', 'warn', 'error'],
};

const GENERAL_COMPLETIONS = [
  'import',
  'export',
  'default',
  'class',
  'extends',
  'constructor',
  'super',
  'const',
  'let',
  'function',
  'return',
  'this',
  'new',
  'THREE',
  'xb',
  'init()',
  'update()',
  'onSelectStart(event)',
  'onSelectEnd(event)',
  'onKeyDown(event)',
  'true',
  'false',
  'Math',
  'position',
  'rotation',
  'scale',
  'material',
  'visible',
  'intensity',
];

function isIdentChar(ch: string): boolean {
  return /[A-Za-z0-9_$]/.test(ch);
}

function isIdentStart(ch: string): boolean {
  return /[A-Za-z_$]/.test(ch);
}

function tokenizeSingleLine(
  line: string,
  startsInBlockComment: boolean
): {tokens: Token[]; endsInBlockComment: boolean} {
  const tokens: Token[] = [];
  let inBlockComment = startsInBlockComment;
  let i = 0;
  const len = line.length;

  while (i < len) {
    if (inBlockComment) {
      const end = line.indexOf('*/', i);
      if (end === -1) {
        tokens.push({text: line.slice(i), colorIdx: COLOR_IDX.comment});
        i = len;
      } else {
        tokens.push({text: line.slice(i, end + 2), colorIdx: COLOR_IDX.comment});
        i = end + 2;
        inBlockComment = false;
      }
      continue;
    }

    const ch = line[i];
    const next = line[i + 1];

    if (ch === '/' && next === '/') {
      tokens.push({text: line.slice(i), colorIdx: COLOR_IDX.comment});
      break;
    }

    if (ch === '/' && next === '*') {
      const end = line.indexOf('*/', i + 2);
      if (end === -1) {
        tokens.push({text: line.slice(i), colorIdx: COLOR_IDX.comment});
        inBlockComment = true;
        break;
      } else {
        tokens.push({text: line.slice(i, end + 2), colorIdx: COLOR_IDX.comment});
        i = end + 2;
        continue;
      }
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      let j = i + 1;
      while (j < len) {
        if (line[j] === '\\') {
          j += 2;
          continue;
        }
        if (line[j] === quote) {
          j++;
          break;
        }
        j++;
      }
      tokens.push({text: line.slice(i, j), colorIdx: COLOR_IDX.string});
      i = j;
      continue;
    }

    if (
      /[0-9]/.test(ch) ||
      (ch === '.' && next !== undefined && /[0-9]/.test(next))
    ) {
      let j = i;
      if (ch === '0' && (next === 'x' || next === 'X')) {
        j += 2;
        while (j < len && /[0-9a-fA-F_]/.test(line[j])) j++;
      } else {
        while (j < len && /[0-9._eE+-]/.test(line[j])) {
          if (
            (line[j] === '+' || line[j] === '-') &&
            j > i &&
            !/[eE]/.test(line[j - 1])
          ) {
            break;
          }
          j++;
        }
      }
      tokens.push({text: line.slice(i, j), colorIdx: COLOR_IDX.number});
      i = j;
      continue;
    }

    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < len && isIdentChar(line[j])) j++;
      const word = line.slice(i, j);

      let colorIdx: number = COLOR_IDX.ident;
      if (JS_KEYWORDS.has(word)) {
        colorIdx = COLOR_IDX.keyword;
      } else if (
        BUILTIN_TYPES.has(word) ||
        /^[A-Z][A-Za-z0-9_]*$/.test(word)
      ) {
        colorIdx = COLOR_IDX.type;
      } else {
        let look = j;
        while (look < len && line[look] === ' ') look++;
        if (line[look] === '(') {
          colorIdx = COLOR_IDX.func;
        }
      }
      tokens.push({text: word, colorIdx});
      i = j;
      continue;
    }

    if (ch === ' ' || ch === '\t') {
      let j = i + 1;
      while (j < len && (line[j] === ' ' || line[j] === '\t')) j++;
      tokens.push({text: line.slice(i, j), colorIdx: COLOR_IDX.ident});
      i = j;
      continue;
    }

    tokens.push({text: ch, colorIdx: COLOR_IDX.operator});
    i++;
  }

  return {tokens, endsInBlockComment: inBlockComment};
}

function tokenizeCodeLines(lines: string[]): {
  tokenizedLines: Token[][];
  lineStartsInBlockComment: boolean[];
  endsInBlockComment: boolean;
} {
  const tokenizedLines: Token[][] = [];
  const lineStartsInBlockComment: boolean[] = [];
  let inBlockComment = false;

  for (let idx = 0; idx < lines.length; idx++) {
    lineStartsInBlockComment.push(inBlockComment);
    const {tokens, endsInBlockComment} = tokenizeSingleLine(
      lines[idx],
      inBlockComment
    );
    tokenizedLines.push(tokens);
    inBlockComment = endsInBlockComment;
  }

  return {
    tokenizedLines,
    lineStartsInBlockComment,
    endsInBlockComment: inBlockComment,
  };
}

/**
 * Shared 512x512 monospace glyph atlas baked ONCE at startup.
 *
 * Eliminates all per-keystroke Canvas2D `fillText` calls, Skia flushes, and
 * `texImage2D`/`texSubImage2D` GPU stalls. Typing and scrolling only update a
 * ~20 KB instanced vertex buffer (`gl.bufferSubData`).
 */
class MonospaceGlyphAtlas {
  readonly texture: THREE.CanvasTexture;
  readonly advanceRatio: number;

  private readonly ctx: CanvasRenderingContext2D;
  private readonly asciiSlots = new Int16Array(128).fill(-1);
  private readonly unicodeSlots = new Map<string, number>();
  private readonly fontSpec = `500 ${ATLAS_FONT_SIZE}px ${MONO_FONT_FAMILY}`;
  private nextSlot = 0;
  private fallbackSlot = 0;

  constructor() {
    const canvas = document.createElement('canvas');
    canvas.width = ATLAS_W;
    canvas.height = ATLAS_H;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not create 2D context for MonospaceGlyphAtlas.');
    }
    this.ctx = ctx;

    ctx.clearRect(0, 0, ATLAS_W, ATLAS_H);
    ctx.font = this.fontSpec;
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const measured = ctx.measureText('M').width;
    this.advanceRatio =
      measured > 4 ? measured / ATLAS_FONT_SIZE : 0.6;

    // Pre-bake printable ASCII 33 ('!') .. 126 ('~')
    for (let code = 33; code <= 126; code++) {
      const ch = String.fromCharCode(code);
      const slot = this.bakeGlyph(ch);
      this.asciiSlots[code] = slot;
      if (ch === '?') this.fallbackSlot = slot;
    }

    const texture = new THREE.CanvasTexture(canvas);
    texture.flipY = false;
    texture.generateMipmaps = true;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.wrapS = THREE.ClampToEdgeWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    const renderer = xb.core.renderer as THREE.WebGLRenderer | undefined;
    const maxAniso = renderer?.capabilities?.getMaxAnisotropy?.() ?? 4;
    texture.anisotropy = Math.min(4, maxAniso);
    texture.needsUpdate = true;
    this.texture = texture;
  }

  private bakeGlyph(ch: string): number {
    if (this.nextSlot >= ATLAS_MAX_SLOTS) {
      return this.fallbackSlot;
    }
    const slot = this.nextSlot++;
    const col = slot % ATLAS_COLS;
    const row = Math.floor(slot / ATLAS_COLS);
    const cx = col * ATLAS_CELL_W + ATLAS_CELL_W * 0.5;
    const cy = row * ATLAS_CELL_H + ATLAS_CELL_H * 0.5;

    this.ctx.clearRect(
      col * ATLAS_CELL_W,
      row * ATLAS_CELL_H,
      ATLAS_CELL_W,
      ATLAS_CELL_H
    );
    this.ctx.font = this.fontSpec;
    this.ctx.fillStyle = '#ffffff';
    this.ctx.textAlign = 'center';
    this.ctx.textBaseline = 'middle';
    this.ctx.fillText(ch, cx, cy);
    return slot;
  }

  getSlot(ch: string): number {
    const code = ch.charCodeAt(0);
    if (code < 128) {
      return this.asciiSlots[code];
    }
    return this.getUnicodeSlot(ch);
  }

  /** Zero-allocation ASCII fast path for tight per-glyph loops. */
  getSlotByCode(code: number, str: string, idx: number): number {
    if (code < 128) {
      return this.asciiSlots[code];
    }
    return this.getUnicodeSlot(str[idx]);
  }

  private getUnicodeSlot(ch: string): number {
    const existing = this.unicodeSlots.get(ch);
    if (existing !== undefined) return existing;
    const slot = this.bakeGlyph(ch);
    this.unicodeSlots.set(ch, slot);
    this.texture.needsUpdate = true;
    return slot;
  }
}

let sharedGlyphAtlas: MonospaceGlyphAtlas | null = null;
function getSharedGlyphAtlas(): MonospaceGlyphAtlas {
  if (!sharedGlyphAtlas) {
    sharedGlyphAtlas = new MonospaceGlyphAtlas();
  }
  return sharedGlyphAtlas;
}

/**
 * Single packed `vec4` instanced glyph buffer (16 bytes/glyph instead of 36
 * bytes across 3 VBOs): 1 `gl.bufferSubData` upload per edited frame instead
 * of 3, and 2.25x less GPU memory bandwidth.
 */
function createGlyphInstancedGeometry(maxInstances: number): {
  geometry: THREE.InstancedBufferGeometry;
  aGlyphData: THREE.InstancedBufferAttribute;
} {
  const geometry = new THREE.InstancedBufferGeometry();
  const positions = new Float32Array([
    0, 0, 0, // top-left
    1, 0, 0, // top-right
    1, 1, 0, // bottom-right
    0, 1, 0, // bottom-left
  ]);
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setIndex([0, 3, 2, 0, 2, 1]);

  const aGlyphData = new THREE.InstancedBufferAttribute(
    new Float32Array(maxInstances * 4),
    4
  );
  aGlyphData.setUsage(THREE.DynamicDrawUsage);

  geometry.setAttribute('aGlyphData', aGlyphData);
  geometry.instanceCount = 0;

  return {geometry, aGlyphData};
}

function createSelectionInstancedGeometry(maxRects: number): {
  geometry: THREE.InstancedBufferGeometry;
  aRect: THREE.InstancedBufferAttribute;
} {
  const geometry = new THREE.InstancedBufferGeometry();
  const positions = new Float32Array([
    0, 0, 0,
    1, 0, 0,
    1, 1, 0,
    0, 1, 0,
  ]);
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setIndex([0, 3, 2, 0, 2, 1]);

  const aRect = new THREE.InstancedBufferAttribute(
    new Float32Array(maxRects * 4),
    4
  );
  aRect.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('aRect', aRect);
  geometry.instanceCount = 0;
  return {geometry, aRect};
}

const GLYPH_VERTEX_SHADER = /* glsl */ `
attribute vec4 aGlyphData;

uniform vec2 uGlyphSize;
uniform vec4 uCodeClip;
uniform vec4 uGutterClip;

varying vec2 vUv;
varying vec2 vPanelPos;
varying vec4 vClip;
varying vec3 vColor;

vec3 lookupPalette(float idx) {
  if (idx < 0.5) return vec3(0.1248, 0.1329, 0.1620);
  if (idx < 1.5) return vec3(0.5520, 0.5647, 0.6038);
  if (idx < 2.5) return vec3(0.1878, 0.1981, 0.2384);
  if (idx < 3.5) return vec3(0.2384, 0.8632, 0.4125);
  if (idx < 4.5) return vec3(0.9734, 0.6514, 0.0742);
  if (idx < 5.5) return vec3(0.6867, 0.4564, 0.9911);
  if (idx < 6.5) return vec3(0.2918, 0.5583, 0.9823);
  if (idx < 7.5) return vec3(0.3763, 0.4564, 0.9734);
  if (idx < 8.5) return vec3(0.3140, 0.3231, 0.3467);
  return vec3(0.7529, 0.7605, 0.8070);
}

void main() {
  vec2 corner = position.xy;
  vec2 panelPos = vec2(
    aGlyphData.x + corner.x * uGlyphSize.x,
    aGlyphData.y - corner.y * uGlyphSize.y
  );

  float slot = aGlyphData.z;
  float col = mod(slot, 16.0);
  float row = floor(slot / 16.0);

  vUv = vec2(
    (col * 32.0 + 1.0 + corner.x * 30.0) / 512.0,
    (row * 48.0 + 1.0 + corner.y * 46.0) / 512.0
  );
  vPanelPos = panelPos;

  float flags = aGlyphData.w;
  float isGutter = step(16.0, flags);
  float colorIdx = flags - isGutter * 16.0;
  vClip = mix(uCodeClip, uGutterClip, isGutter);
  vColor = lookupPalette(colorIdx);

  gl_Position = projectionMatrix * modelViewMatrix * vec4(panelPos, 0.0, 1.0);
}
`;

const GLYPH_FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uAtlas;

varying vec2 vUv;
varying vec2 vPanelPos;
varying vec4 vClip;
varying vec3 vColor;

void main() {
  if (
    vPanelPos.x < vClip.x ||
    vPanelPos.x > vClip.y ||
    vPanelPos.y < vClip.z ||
    vPanelPos.y > vClip.w
  ) {
    discard;
  }

  float alpha = texture2D(uAtlas, vUv).a;
  if (alpha < 0.02) discard;

  gl_FragColor = vec4(vColor, alpha);
  #include <colorspace_fragment>
}
`;

const SELECTION_VERTEX_SHADER = /* glsl */ `
attribute vec4 aRect;

uniform vec4 uCodeClip;

varying vec2 vPanelPos;

void main() {
  vec2 corner = position.xy;
  vec2 panelPos = vec2(
    aRect.x + corner.x * aRect.z,
    aRect.y - corner.y * aRect.w
  );
  vPanelPos = panelPos;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(panelPos, 0.0, 1.0);
}
`;

const SELECTION_FRAGMENT_SHADER = /* glsl */ `
uniform vec4 uCodeClip;

varying vec2 vPanelPos;

void main() {
  if (
    vPanelPos.x < uCodeClip.x ||
    vPanelPos.x > uCodeClip.y ||
    vPanelPos.y < uCodeClip.z ||
    vPanelPos.y > uCodeClip.w
  ) {
    discard;
  }
  gl_FragColor = vec4(0.88, 0.89, 0.91, 0.24);
  #include <colorspace_fragment>
}
`;

/**
 * Pure-GPU instanced glyph-atlas JavaScript code editor viewport.
 *
 * Uses a single shared 512x512 monospace glyph atlas baked once at startup and
 * renders all visible code characters + gutter line numbers in ONE instanced
 * draw call. Typing (even holding down a key at full repeat rate) and scrolling
 * perform ZERO Canvas2D calls and ZERO `texImage2D`/`texSubImage2D` uploads.
 */
export class SyntaxCodeView extends xb.UIPanel {
  readonly renderOverlayGroup: THREE.Group;

  private readonly atlas: MonospaceGlyphAtlas;
  private readonly unitPlaneGeo: THREE.PlaneGeometry;
  private readonly bgMat: THREE.MeshBasicMaterial;
  private readonly bgMesh: THREE.Mesh;
  private readonly gutterBgMat: THREE.MeshBasicMaterial;
  private readonly gutterBgMesh: THREE.Mesh;
  private readonly gutterBorderMat: THREE.MeshBasicMaterial;
  private readonly gutterBorderMesh: THREE.Mesh;

  private readonly selectionGeo: THREE.InstancedBufferGeometry;
  private readonly selectionRectAttr: THREE.InstancedBufferAttribute;
  private readonly selectionMat: THREE.ShaderMaterial;
  private readonly selectionMesh: THREE.Mesh;

  private readonly glyphRing: Array<{
    geometry: THREE.InstancedBufferGeometry;
    aGlyphData: THREE.InstancedBufferAttribute;
  }>;
  private glyphRingIdx = 0;
  private readonly glyphMat: THREE.ShaderMaterial;
  private readonly glyphMesh: THREE.Mesh;

  private readonly activeLineMat: THREE.MeshBasicMaterial;
  private readonly activeLineMesh: THREE.Mesh;
  private readonly caretMat: THREE.MeshBasicMaterial;
  private readonly caretMesh: THREE.Mesh;
  private readonly scrollbarTrackMat: THREE.MeshBasicMaterial;
  private readonly scrollbarTrackMesh: THREE.Mesh;
  private readonly scrollbarThumbMat: THREE.MeshBasicMaterial;
  private readonly scrollbarThumbMesh: THREE.Mesh;

  private readonly callbacks: SyntaxCodeViewCallbacks;
  private readonly targetImpl: TextInputTarget;

  private viewWidth = DEFAULT_VIEW_W;
  private viewHeight = DEFAULT_VIEW_H;

  // Dynamic typography metrics
  private fontSize = DEFAULT_FONT_SIZE;
  private lineHeight = Math.round(DEFAULT_FONT_SIZE * 1.44);
  private gutterWidth = DEFAULT_GUTTER_WIDTH;
  private charWidth = 10.8;
  private maxLineCols = 80;

  private code = '';
  private codeDirty = false;
  private codeLength = 0;
  private lines: string[] = [''];
  private lineOffsets: number[] = [0];
  private tokenizedLines: Token[][] = [[]];
  private lineStartsInBlockComment: boolean[] = [false];
  private fileEndsInBlockComment = false;

  private selectionStart = 0;
  private selectionEnd = 0;
  private dragAnchor = 0;
  private pressMode: CodePressMode = 'none';
  private pressStartX = 0;
  private pressStartY = 0;
  private pressStartTime = 0;
  private pressStartScrollTop = 0;
  private pressStartScrollLeft = 0;
  private pressStartOffset = 0;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private dragController: xb.Controller | null = null;
  private directTouchActive = false;
  private scrollTopPx = 0;
  private scrollLeftPx = 0;

  private focused = false;
  private hovered = false;
  private glyphsDirty = true;
  private overlaysDirty = true;
  private caretVisible = true;
  private lastTapTime = 0;
  private lastTapOffset = -1;

  private currentSuggestions: string[] = [];
  private currentPrefixRange: {start: number; end: number} | null = null;
  private pendingSuggestionsAtMs = 0;
  private cachedIdentifiers: string[] = [];
  private identifiersDirty = true;
  private lastIdentifiersScanMs = 0;
  private hasSyncedOverlayTransform = false;
  private readonly lastOverlayPos = new THREE.Vector3();
  private readonly lastOverlayQuat = new THREE.Quaternion();
  private readonly lastOverlayScale = new THREE.Vector3();
  private readonly handleWindowWheel: (e: WheelEvent) => void;

  constructor(callbacks: SyntaxCodeViewCallbacks = {}) {
    // Non-transparent backgroundColor keeps HitRegistry ray & finger hit-testing active
    super({
      style: {
        position: 'relative',
        width: '100%',
        flexGrow: 1,
        flexBasis: 0,
        minHeight: 0,
        overflow: 'hidden',
        borderRadius: 12,
        borderWidth: 2,
        borderColor: COLORS.border,
        backgroundColor: COLORS.bg,
      },
    });

    const atlas = getSharedGlyphAtlas();

    const renderOverlayGroup = new THREE.Group();
    renderOverlayGroup.name = 'SyntaxCodeViewOverlay';
    renderOverlayGroup.visible = false;
    renderOverlayGroup.matrixAutoUpdate = false;
    renderOverlayGroup.xb = {pointerEvents: 'none'};

    const unitPlaneGeo = new THREE.PlaneGeometry(1, 1);

    const bgMat = new THREE.MeshBasicMaterial({
      color: 0x131418,
      depthTest: true,
      depthWrite: true,
      toneMapped: false,
    });
    const bgMesh = new THREE.Mesh(unitPlaneGeo, bgMat);
    bgMesh.name = 'SyntaxCodeBgMesh';
    bgMesh.renderOrder = 19;
    bgMesh.xb = {pointerEvents: 'none'};

    const gutterBgMat = new THREE.MeshBasicMaterial({
      color: 0x18191f,
      depthTest: true,
      depthWrite: true,
      toneMapped: false,
    });
    const gutterBgMesh = new THREE.Mesh(unitPlaneGeo, gutterBgMat);
    gutterBgMesh.name = 'SyntaxCodeGutterBgMesh';
    gutterBgMesh.renderOrder = 20;
    gutterBgMesh.xb = {pointerEvents: 'none'};

    const gutterBorderMat = new THREE.MeshBasicMaterial({
      color: 0x2c2f3a,
      depthTest: true,
      depthWrite: false,
      toneMapped: false,
    });
    const gutterBorderMesh = new THREE.Mesh(unitPlaneGeo, gutterBorderMat);
    gutterBorderMesh.name = 'SyntaxCodeGutterBorderMesh';
    gutterBorderMesh.renderOrder = 20;
    gutterBorderMesh.xb = {pointerEvents: 'none'};

    const activeLineMat = new THREE.MeshBasicMaterial({
      color: 0xe1e2e8,
      transparent: true,
      opacity: 0.08,
      depthTest: true,
      depthWrite: false,
      toneMapped: false,
    });
    const activeLineMesh = new THREE.Mesh(unitPlaneGeo, activeLineMat);
    activeLineMesh.name = 'SyntaxCodeActiveLineMesh';
    activeLineMesh.visible = false;
    activeLineMesh.renderOrder = 20;
    activeLineMesh.xb = {pointerEvents: 'none'};

    const selData = createSelectionInstancedGeometry(MAX_SELECTION_RECTS);
    const selectionMat = new THREE.ShaderMaterial({
      vertexShader: SELECTION_VERTEX_SHADER,
      fragmentShader: SELECTION_FRAGMENT_SHADER,
      uniforms: {
        uCodeClip: {value: new THREE.Vector4(-0.5, 0.5, -0.5, 0.5)},
      },
      transparent: true,
      depthTest: true,
      depthWrite: false,
      toneMapped: false,
    });
    const selectionMesh = new THREE.Mesh(selData.geometry, selectionMat);
    selectionMesh.name = 'SyntaxCodeSelectionMesh';
    selectionMesh.position.z = 0.0005;
    selectionMesh.visible = false;
    selectionMesh.frustumCulled = false;
    selectionMesh.renderOrder = 21;
    selectionMesh.xb = {pointerEvents: 'none'};

    const glyphRing = Array.from({length: GLYPH_BUFFER_RING_SIZE}, () =>
      createGlyphInstancedGeometry(MAX_GLYPHS)
    );
    const glyphMat = new THREE.ShaderMaterial({
      vertexShader: GLYPH_VERTEX_SHADER,
      fragmentShader: GLYPH_FRAGMENT_SHADER,
      uniforms: {
        uAtlas: {value: atlas.texture},
        uGlyphSize: {value: new THREE.Vector2(0.02, 0.04)},
        uCodeClip: {value: new THREE.Vector4(-0.5, 0.5, -0.5, 0.5)},
        uGutterClip: {value: new THREE.Vector4(-0.5, 0.5, -0.5, 0.5)},
      },
      transparent: true,
      depthTest: true,
      depthWrite: false,
      toneMapped: false,
    });
    const glyphMesh = new THREE.Mesh(glyphRing[0].geometry, glyphMat);
    glyphMesh.name = 'SyntaxCodeGlyphMesh';
    glyphMesh.position.z = 0.0007;
    glyphMesh.frustumCulled = false;
    glyphMesh.renderOrder = 22;
    glyphMesh.xb = {pointerEvents: 'none'};

    const caretMat = new THREE.MeshBasicMaterial({
      color: 0xe1e2e8,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      toneMapped: false,
    });
    const caretMesh = new THREE.Mesh(unitPlaneGeo, caretMat);
    caretMesh.name = 'SyntaxCodeCaretMesh';
    caretMesh.visible = false;
    caretMesh.renderOrder = 23;
    caretMesh.xb = {pointerEvents: 'none'};

    const scrollbarTrackMat = new THREE.MeshBasicMaterial({
      color: 0x24262f,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      toneMapped: false,
    });
    const scrollbarTrackMesh = new THREE.Mesh(unitPlaneGeo, scrollbarTrackMat);
    scrollbarTrackMesh.visible = false;
    scrollbarTrackMesh.renderOrder = 21;
    scrollbarTrackMesh.xb = {pointerEvents: 'none'};

    const scrollbarThumbMat = new THREE.MeshBasicMaterial({
      color: 0x767b8a,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      toneMapped: false,
    });
    const scrollbarThumbMesh = new THREE.Mesh(unitPlaneGeo, scrollbarThumbMat);
    scrollbarThumbMesh.visible = false;
    scrollbarThumbMesh.renderOrder = 22;
    scrollbarThumbMesh.xb = {pointerEvents: 'none'};

    renderOverlayGroup.add(
      bgMesh,
      gutterBgMesh,
      gutterBorderMesh,
      activeLineMesh,
      selectionMesh,
      glyphMesh,
      caretMesh,
      scrollbarTrackMesh,
      scrollbarThumbMesh
    );

    bgMesh.raycast = NOOP_RAYCAST;
    gutterBgMesh.raycast = NOOP_RAYCAST;
    gutterBorderMesh.raycast = NOOP_RAYCAST;
    activeLineMesh.raycast = NOOP_RAYCAST;
    selectionMesh.raycast = NOOP_RAYCAST;
    glyphMesh.raycast = NOOP_RAYCAST;
    caretMesh.raycast = NOOP_RAYCAST;
    scrollbarTrackMesh.raycast = NOOP_RAYCAST;
    scrollbarThumbMesh.raycast = NOOP_RAYCAST;

    this.name = 'SyntaxCodeView';
    this.xb = {manipulation: false};
    this.atlas = atlas;
    this.renderOverlayGroup = renderOverlayGroup;
    this.unitPlaneGeo = unitPlaneGeo;
    this.bgMat = bgMat;
    this.bgMesh = bgMesh;
    this.gutterBgMat = gutterBgMat;
    this.gutterBgMesh = gutterBgMesh;
    this.gutterBorderMat = gutterBorderMat;
    this.gutterBorderMesh = gutterBorderMesh;
    this.selectionGeo = selData.geometry;
    this.selectionRectAttr = selData.aRect;
    this.selectionMat = selectionMat;
    this.selectionMesh = selectionMesh;
    this.glyphRing = glyphRing;
    this.glyphMat = glyphMat;
    this.glyphMesh = glyphMesh;
    this.activeLineMat = activeLineMat;
    this.activeLineMesh = activeLineMesh;
    this.caretMat = caretMat;
    this.caretMesh = caretMesh;
    this.scrollbarTrackMat = scrollbarTrackMat;
    this.scrollbarTrackMesh = scrollbarTrackMesh;
    this.scrollbarThumbMat = scrollbarThumbMat;
    this.scrollbarThumbMesh = scrollbarThumbMesh;
    this.callbacks = callbacks;
    this.charWidth = Math.max(6, DEFAULT_FONT_SIZE * atlas.advanceRatio);

    const selfRef = this;
    this.targetImpl = {
      multiline: true,
      label: 'Code Editor',
      get ownerCard() {
        let cursor: THREE.Object3D | null = selfRef;
        while (cursor) {
          if (cursor instanceof xb.UICard) return cursor;
          cursor = cursor.parent;
        }
        return null;
      },
      getText: () => this.getCode(),
      getSelection: () => ({
        start: this.selectionStart,
        end: this.selectionEnd,
      }),
      applyExternalText: (nextText, selStart, selEnd) => {
        this.applyBufferChange(nextText, selStart, selEnd, true);
      },
      insertText: (text) => {
        this.insertTextAtSelection(text);
      },
      handleSpecialKey: (key, mod) => this.handleSpecialKey(key, mod),
      onBridgeBlur: () => {
        this.focused = false;
        this.pressMode = 'none';
        this.dragController = null;
        this.directTouchActive = false;
        this.style.borderColor = COLORS.border;
        this.cancelScheduledSuggestions();
        this.updateSuggestions([]);
        this.callbacks.onFocusChange?.(false);
        this.markOverlaysDirty();
      },
    };

    this.handleWindowWheel = (e: WheelEvent) => {
      if (!this.hovered && !this.focused) return;
      if (!this.isEffectivelyVisible()) return;
      e.preventDefault();
      this.scrollBy(e.deltaY * 0.7, e.deltaX * 0.7);
    };
    window.addEventListener('wheel', this.handleWindowWheel, {passive: false});

    this.rebuildVisibleInstances();
  }

  get isFocused(): boolean {
    return this.focused;
  }

  getFontSize(): number {
    return this.fontSize;
  }

  setFontSize(px: number): void {
    const next = THREE.MathUtils.clamp(
      Math.round(px),
      MIN_CODE_FONT_SIZE,
      MAX_CODE_FONT_SIZE
    );
    if (next === this.fontSize) return;
    this.fontSize = next;
    this.lineHeight = Math.round(next * 1.44);
    this.gutterWidth = Math.max(46, Math.round(next * 3.1));
    this.charWidth = Math.max(6, next * this.atlas.advanceRatio);
    this.scrollTopPx = THREE.MathUtils.clamp(
      this.scrollTopPx,
      0,
      this.getMaxScrollTop()
    );
    this.scrollLeftPx = THREE.MathUtils.clamp(
      this.scrollLeftPx,
      0,
      this.getMaxScrollLeft()
    );
    this.markGlyphsDirty();
  }

  getCode(): string {
    if (this.codeDirty) {
      this.code = this.lines.join('\n');
      this.codeDirty = false;
    }
    return this.code;
  }

  setCode(nextCode: string, preserveView = false): void {
    const normalized = nextCode.replace(/\r\n?/g, '\n');
    if (preserveView && !this.codeDirty && normalized === this.code) return;

    const prevScrollTop = this.scrollTopPx;
    const prevScrollLeft = this.scrollLeftPx;
    const clampedStart = Math.min(this.selectionStart, normalized.length);
    const clampedEnd = Math.min(this.selectionEnd, normalized.length);

    this.code = normalized;
    this.codeDirty = false;
    this.codeLength = normalized.length;
    this.rebuildLineCache();

    if (preserveView) {
      this.selectionStart = clampedStart;
      this.selectionEnd = clampedEnd;
      this.scrollTopPx = Math.min(prevScrollTop, this.getMaxScrollTop());
      this.scrollLeftPx = THREE.MathUtils.clamp(
        prevScrollLeft,
        0,
        this.getMaxScrollLeft()
      );
    } else {
      this.selectionStart = 0;
      this.selectionEnd = 0;
      this.scrollTopPx = 0;
      this.scrollLeftPx = 0;
    }

    this.recomputeSuggestions(true);
    this.markGlyphsDirty();
  }

  focusEditor(): void {
    const wasFocused = this.focused;
    this.focused = true;
    this.caretVisible = true;
    this.style.borderColor = COLORS.borderFocused;
    textInputBridge.focus(this.targetImpl);
    if (!wasFocused) {
      this.callbacks.onFocusChange?.(true);
    }
    this.recomputeSuggestions(true);
    this.markGlyphsDirty();
  }

  blur(): void {
    if (!this.focused) return;
    textInputBridge.blur(this.targetImpl);
  }

  acceptSuggestion(suggestion: string): void {
    if (!this.currentPrefixRange) return;
    const {start, end} = this.currentPrefixRange;
    const {line, col} = this.offsetToLineCol(start);
    const curLine = this.lines[line] ?? '';
    const replaceLen = end - start;
    if (col + replaceLen <= curLine.length && !suggestion.includes('\n')) {
      const nextLine =
        curLine.slice(0, col) + suggestion + curLine.slice(col + replaceLen);
      this.applySingleLineEdit(line, nextLine, start + suggestion.length, true);
      this.focusEditor();
      return;
    }
    const full = this.getCode();
    const nextCode = full.slice(0, start) + suggestion + full.slice(end);
    const nextCaret = start + suggestion.length;
    this.applyBufferChange(nextCode, nextCaret, nextCaret, true);
    this.focusEditor();
  }

  scrollBy(deltaY: number, deltaX = 0): void {
    const maxTop = this.getMaxScrollTop();
    const maxLeft = this.getMaxScrollLeft();
    const nextTop = THREE.MathUtils.clamp(this.scrollTopPx + deltaY, 0, maxTop);
    const nextLeft = THREE.MathUtils.clamp(
      this.scrollLeftPx + deltaX,
      0,
      maxLeft
    );
    if (nextTop !== this.scrollTopPx || nextLeft !== this.scrollLeftPx) {
      this.scrollTopPx = nextTop;
      this.scrollLeftPx = nextLeft;
      this.markGlyphsDirty();
    }
  }

  onHoverEnter(): void {
    this.hovered = true;
  }

  onHoverExit(): void {
    this.hovered = false;
  }

  handleDirectFingerDown(worldPoint: THREE.Vector3): boolean {
    const px = this.worldPointToCanvasCoords(worldPoint);
    if (!px) return false;
    this.directTouchActive = true;
    this.dragController = null;
    this.beginPointerAtCanvas(px);
    return true;
  }

  handleDirectFingerMove(worldPoint: THREE.Vector3): void {
    if (!this.directTouchActive || this.pressMode === 'none') return;
    const px = this.worldPointToCanvasCoords(worldPoint);
    if (px) {
      this.movePointerAtCanvas(px);
    }
  }

  handleDirectFingerUp(): void {
    if (!this.directTouchActive) return;
    this.directTouchActive = false;
    this.finishPointer();
  }

  private beginPointerAtCanvas(px: {x: number; y: number}): void {
    this.pressStartX = px.x;
    this.pressStartY = px.y;
    this.lastPointerX = px.x;
    this.lastPointerY = px.y;
    this.pressStartTime = performance.now();
    this.pressStartScrollTop = this.scrollTopPx;
    this.pressStartScrollLeft = this.scrollLeftPx;

    if (
      px.x >= this.viewWidth - SCROLLBAR_HIT_WIDTH &&
      this.getMaxScrollTop() > 0
    ) {
      this.pressMode = 'scrollbar';
      this.setScrollFromCanvasY(px.y);
      return;
    }

    const offset = this.canvasCoordsToOffset(px.x, px.y);
    this.pressStartOffset = offset;
    this.dragAnchor = offset;
    this.pressMode = 'pending';
  }

  private movePointerAtCanvas(px: {x: number; y: number}): void {
    this.lastPointerX = px.x;
    this.lastPointerY = px.y;

    if (this.pressMode === 'scrollbar') {
      this.setScrollFromCanvasY(px.y);
      return;
    }

    const dx = px.x - this.pressStartX;
    const dy = px.y - this.pressStartY;
    const absDx = Math.abs(dx);
    const absDy = Math.abs(dy);
    const heldMs = performance.now() - this.pressStartTime;

    if (this.pressMode === 'pending') {
      if (absDy >= 14 && absDy > absDx * 1.15 && heldMs < 260) {
        this.pressMode = 'scroll';
      } else if (heldMs >= 260 || (absDx >= 14 && absDx >= absDy)) {
        this.pressMode = 'select';
        this.selectionStart = this.dragAnchor;
        this.selectionEnd = this.canvasCoordsToOffset(px.x, px.y);
        this.markGlyphsDirty();
      } else {
        return;
      }
    }

    if (this.pressMode === 'scroll') {
      const maxTop = this.getMaxScrollTop();
      const maxLeft = this.getMaxScrollLeft();
      const nextTop = THREE.MathUtils.clamp(
        this.pressStartScrollTop - dy,
        0,
        maxTop
      );
      const nextLeft = THREE.MathUtils.clamp(
        this.pressStartScrollLeft - dx * 0.65,
        0,
        maxLeft
      );
      if (nextTop !== this.scrollTopPx || nextLeft !== this.scrollLeftPx) {
        this.scrollTopPx = nextTop;
        this.scrollLeftPx = nextLeft;
        this.markGlyphsDirty();
      }
      return;
    }

    if (this.pressMode === 'select') {
      if (px.y < 46) {
        this.scrollBy(-this.lineHeight * 0.45);
      } else if (px.y > this.viewHeight - 46) {
        this.scrollBy(this.lineHeight * 0.45);
      }
      const offset = this.canvasCoordsToOffset(px.x, px.y);
      if (
        offset !== this.selectionEnd ||
        this.selectionStart !== this.dragAnchor
      ) {
        this.selectionStart = this.dragAnchor;
        this.selectionEnd = offset;
        this.markGlyphsDirty();
      }
    }
  }

  private finishPointer(): void {
    const mode = this.pressMode;
    this.pressMode = 'none';
    this.dragController = null;

    if (mode === 'scrollbar') {
      this.markOverlaysDirty();
      return;
    }

    if (mode === 'pending') {
      const heldMs = performance.now() - this.pressStartTime;
      const offset = this.pressStartOffset;
      const now = performance.now();

      if (heldMs <= 420) {
        if (
          now - this.lastTapTime < 380 &&
          Math.abs(offset - this.lastTapOffset) <= 2
        ) {
          const [wordStart, wordEnd] = this.getWordBounds(offset);
          this.selectionStart = wordStart;
          this.selectionEnd = wordEnd;
          this.lastTapTime = 0;
        } else {
          this.selectionStart = offset;
          this.selectionEnd = offset;
          this.lastTapTime = now;
          this.lastTapOffset = offset;
        }
        this.focusEditor();
        this.recomputeSuggestions();
        this.markGlyphsDirty();
      }
      return;
    }

    if (mode === 'select' && this.focused) {
      this.recomputeSuggestions();
      this.markGlyphsDirty();
    }
  }

  onObjectSelectStart(event: xb.SelectEvent): void {
    event.stopPropagation();

    const px = this.getCanvasCoordsFromEvent(event);
    if (!px) return;

    this.directTouchActive = false;
    this.dragController = event.source.controller;
    this.beginPointerAtCanvas(px);
  }

  onSelecting(event: xb.SelectEvent): void {
    if (this.pressMode === 'none') return;
    if (
      this.dragController &&
      event.source.controller !== this.dragController
    ) {
      return;
    }
    const px =
      this.getCanvasCoordsFromEvent(event) ??
      (this.dragController
        ? this.getCanvasCoordsFromController(this.dragController)
        : null);
    if (px) {
      this.movePointerAtCanvas(px);
    }
  }

  onObjectSelectEnd(event: xb.SelectEvent): void {
    if (
      this.pressMode !== 'none' &&
      (!this.dragController || event.source.controller === this.dragController)
    ) {
      event.stopPropagation();
      this.finishPointer();
    }
  }

  onSelectEnd(event: xb.SelectEvent): void {
    if (
      this.dragController &&
      event.source.controller === this.dragController
    ) {
      this.finishPointer();
    }
  }

  private isEffectivelyVisible(): boolean {
    let cur: THREE.Object3D | null = this;
    while (cur) {
      if (!cur.visible) return false;
      cur = cur.parent;
    }
    return true;
  }

  syncOverlayTransform(): void {
    const visible = this.isEffectivelyVisible();
    if (!visible) {
      this.renderOverlayGroup.visible = false;
      return;
    }
    const pres = xb.getUIPresentationObject(this);
    if (!pres) {
      this.renderOverlayGroup.visible = false;
      return;
    }
    pres.updateWorldMatrix(true, false);
    pres.matrixWorld.decompose(_ovPresPos, _ovPresQuat, _ovPresScale);

    _ovPos.copy(_ovPresPos);
    _ovQuat.copy(_ovPresQuat);
    _ovScale.copy(_ovPresScale);

    let ownerCard: THREE.Object3D | null = this.parent;
    while (ownerCard && !(ownerCard instanceof xb.UICard)) {
      ownerCard = ownerCard.parent;
    }
    const cardPres = ownerCard ? xb.getUIPresentationObject(ownerCard) : null;
    const renderRoot =
      cardPres?.parent && cardPres.parent.name.startsWith('Private ')
        ? cardPres.parent
        : null;

    if (ownerCard && renderRoot) {
      renderRoot.updateWorldMatrix(true, false);
      if (Math.abs(renderRoot.matrixWorld.determinant()) > 1e-12) {
        _ovInvRenderRoot.copy(renderRoot.matrixWorld).invert();
        _ovRelMat.multiplyMatrices(_ovInvRenderRoot, pres.matrixWorld);
        ownerCard.updateWorldMatrix(true, false);
        _ovFinalMat.multiplyMatrices(ownerCard.matrixWorld, _ovRelMat);
        _ovFinalMat.decompose(_ovPos, _ovQuat, _ovScale);

        const scaleMismatchX =
          Math.abs(_ovScale.x - _ovPresScale.x) >
          Math.max(0.01, _ovPresScale.x * 0.05);
        const scaleMismatchY =
          Math.abs(_ovScale.y - _ovPresScale.y) >
          Math.max(0.01, _ovPresScale.y * 0.05);
        if (scaleMismatchX || scaleMismatchY) {
          _ovPos.copy(_ovPresPos);
          _ovQuat.copy(_ovPresQuat);
          _ovScale.copy(_ovPresScale);
        }
      }
    }

    if (_ovScale.x < 1e-4 || _ovScale.y < 1e-4) {
      this.renderOverlayGroup.visible = false;
      return;
    }
    _ovNormal.set(0, 0, 1).applyQuaternion(_ovQuat).normalize();
    _ovPos.addScaledVector(_ovNormal, 0.0014);
    _ovScale.z = 1;

    const wasVisible = this.renderOverlayGroup.visible;
    this.renderOverlayGroup.visible = true;
    const moved =
      !wasVisible ||
      !this.hasSyncedOverlayTransform ||
      this.lastOverlayPos.distanceToSquared(_ovPos) > 1e-10 ||
      Math.abs(this.lastOverlayQuat.dot(_ovQuat)) < 1 - 1e-7 ||
      this.lastOverlayScale.distanceToSquared(_ovScale) > 1e-10;
    if (moved) {
      this.hasSyncedOverlayTransform = true;
      this.lastOverlayPos.copy(_ovPos);
      this.lastOverlayQuat.copy(_ovQuat);
      this.lastOverlayScale.copy(_ovScale);
      this.renderOverlayGroup.matrix.compose(_ovPos, _ovQuat, _ovScale);
      this.renderOverlayGroup.matrixWorldNeedsUpdate = true;
      this.renderOverlayGroup.updateMatrixWorld(true);
    }
  }

  private syncViewportToLayout(): void {
    const pres = xb.getUIPresentationObject(this) as
      | {size?: {peek?: () => [number, number] | undefined}}
      | undefined;
    const layoutSize = pres?.size?.peek?.();
    if (
      !layoutSize ||
      !Number.isFinite(layoutSize[0]) ||
      !Number.isFinite(layoutSize[1])
    ) {
      return;
    }
    const [wUnits, hUnits] = layoutSize;
    if (wUnits < 100 || hUnits < 80) return;

    const targetW = THREE.MathUtils.clamp(
      Math.round(wUnits * LOGICAL_SCALE),
      320,
      1400
    );
    const targetH = THREE.MathUtils.clamp(
      Math.round(hUnits * LOGICAL_SCALE),
      200,
      1024
    );
    if (
      Math.abs(targetW - this.viewWidth) < 8 &&
      Math.abs(targetH - this.viewHeight) < 8
    ) {
      return;
    }

    this.viewWidth = targetW;
    this.viewHeight = targetH;
    this.scrollTopPx = Math.min(this.scrollTopPx, this.getMaxScrollTop());
    this.scrollLeftPx = Math.min(this.scrollLeftPx, this.getMaxScrollLeft());
    this.glyphsDirty = true;
    this.overlaysDirty = true;
  }

  update(): void {
    super.update();

    if (this.dragController && this.pressMode !== 'none') {
      const ud = this.dragController.userData as {selected?: boolean} | undefined;
      if (ud && ud.selected === false) {
        this.finishPointer();
      } else {
        const px = this.getCanvasCoordsFromController(this.dragController);
        if (px) {
          this.movePointerAtCanvas(px);
        }
      }
    }

    if (!this.isEffectivelyVisible()) {
      this.renderOverlayGroup.visible = false;
      return;
    }

    this.syncViewportToLayout();

    if (this.glyphsDirty) {
      this.glyphsDirty = false;
      this.overlaysDirty = false;
      this.rebuildVisibleInstances();
    } else if (this.overlaysDirty) {
      this.overlaysDirty = false;
      this.syncOverlays();
    }

    if (
      this.pendingSuggestionsAtMs > 0 &&
      performance.now() >= this.pendingSuggestionsAtMs
    ) {
      this.pendingSuggestionsAtMs = 0;
      this.recomputeSuggestions(true);
    }

    this.syncOverlayTransform();
  }

  private handleSpecialKey(
    key: string,
    mod?: {shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean}
  ): boolean {
    const start = Math.min(this.selectionStart, this.selectionEnd);
    const end = Math.max(this.selectionStart, this.selectionEnd);
    const hasSel = start !== end;
    const caret = this.selectionEnd;

    if (key === 'SelectAll') {
      this.selectionStart = 0;
      this.selectionEnd = this.codeLength;
      this.markGlyphsDirty();
      return true;
    }

    if (key === 'Tab') {
      if (this.pendingSuggestionsAtMs > 0) {
        this.pendingSuggestionsAtMs = 0;
        this.recomputeSuggestions(false);
      }
      if (this.currentSuggestions.length > 0) {
        this.acceptSuggestion(this.currentSuggestions[0]);
      } else {
        this.insertTextAtSelection('  ');
      }
      return true;
    }

    if (key === 'Enter') {
      const {line, col} = this.offsetToLineCol(start);
      const curLine = this.lines[line] ?? '';
      const indentMatch = curLine.match(/^[ \t]*/);
      const baseIndent = indentMatch ? indentMatch[0] : '';
      const extraIndent = curLine.slice(0, col).trimEnd().endsWith('{')
        ? '  '
        : '';
      const indent = `${baseIndent}${extraIndent}`;
      if (!hasSel) {
        this.applyLineSplit(line, col, indent, true);
      } else {
        const full = this.getCode();
        const nextCode =
          full.slice(0, start) + `\n${indent}` + full.slice(end);
        const nextCaret = start + 1 + indent.length;
        this.applyBufferChange(nextCode, nextCaret, nextCaret, true);
      }
      return true;
    }

    if (key === 'Backspace') {
      if (hasSel) {
        const full = this.getCode();
        this.applyBufferChange(
          full.slice(0, start) + full.slice(end),
          start,
          start,
          true
        );
      } else if (start > 0) {
        const {line, col} = this.offsetToLineCol(start);
        if (col > 0) {
          const curLine = this.lines[line] ?? '';
          const nextLine = curLine.slice(0, col - 1) + curLine.slice(col);
          this.applySingleLineEdit(line, nextLine, start - 1, true);
        } else if (line > 0) {
          this.applyLineJoin(line - 1, true);
        }
      }
      return true;
    }

    if (key === 'Delete') {
      if (hasSel) {
        const full = this.getCode();
        this.applyBufferChange(
          full.slice(0, start) + full.slice(end),
          start,
          start,
          true
        );
      } else if (end < this.codeLength) {
        const {line, col} = this.offsetToLineCol(end);
        const curLine = this.lines[line] ?? '';
        if (col < curLine.length) {
          const nextLine = curLine.slice(0, col) + curLine.slice(col + 1);
          this.applySingleLineEdit(line, nextLine, end, true);
        } else if (line + 1 < this.lines.length) {
          this.applyLineJoin(line, true);
        }
      }
      return true;
    }

    if (key === 'ArrowLeft') {
      const next = hasSel && !mod?.shiftKey ? start : Math.max(0, caret - 1);
      this.moveCaret(next, Boolean(mod?.shiftKey));
      return true;
    }

    if (key === 'ArrowRight') {
      const next =
        hasSel && !mod?.shiftKey ? end : Math.min(this.codeLength, caret + 1);
      this.moveCaret(next, Boolean(mod?.shiftKey));
      return true;
    }

    if (key === 'ArrowUp' || key === 'ArrowDown') {
      const {line, col} = this.offsetToLineCol(caret);
      const nextLine = THREE.MathUtils.clamp(
        line + (key === 'ArrowUp' ? -1 : 1),
        0,
        this.lines.length - 1
      );
      const nextCol = Math.min(col, this.lines[nextLine].length);
      this.moveCaret(
        this.lineOffsets[nextLine] + nextCol,
        Boolean(mod?.shiftKey)
      );
      return true;
    }

    if (key === 'Home') {
      const {line} = this.offsetToLineCol(caret);
      const lineStart = this.lineOffsets[line];
      const lineText = this.lines[line] ?? '';
      const indentLen = lineText.match(/^[ \t]*/)?.[0].length ?? 0;
      const firstNonWs = lineStart + indentLen;
      let targetOffset: number;
      if (mod?.ctrlKey || mod?.metaKey) {
        targetOffset = 0;
      } else if (caret > firstNonWs) {
        targetOffset = firstNonWs;
      } else if (caret > lineStart) {
        targetOffset = lineStart;
      } else {
        targetOffset = 0;
      }
      this.moveCaret(targetOffset, Boolean(mod?.shiftKey));
      return true;
    }

    if (key === 'End') {
      const {line} = this.offsetToLineCol(caret);
      const lineEnd = this.lineOffsets[line] + this.lines[line].length;
      const targetOffset =
        mod?.ctrlKey || mod?.metaKey || caret >= lineEnd
          ? this.codeLength
          : lineEnd;
      this.moveCaret(targetOffset, Boolean(mod?.shiftKey));
      return true;
    }

    if (key === 'PageUp' || key === 'PageDown') {
      const delta = (key === 'PageUp' ? -1 : 1) * this.lineHeight * 10;
      this.scrollBy(delta);
      return true;
    }

    return false;
  }

  private moveCaret(nextOffset: number, extendSelection: boolean): void {
    const prevScrollTop = this.scrollTopPx;
    const prevScrollLeft = this.scrollLeftPx;
    const hadSel = this.selectionStart !== this.selectionEnd;
    if (extendSelection) {
      this.selectionEnd = nextOffset;
    } else {
      this.selectionStart = nextOffset;
      this.selectionEnd = nextOffset;
    }
    this.caretVisible = true;
    this.ensureCaretVisible();
    this.scheduleSuggestionsRecompute();
    const scrolled =
      this.scrollTopPx !== prevScrollTop ||
      this.scrollLeftPx !== prevScrollLeft;
    if (scrolled || hadSel || this.selectionStart !== this.selectionEnd) {
      this.markGlyphsDirty();
    } else {
      this.markOverlaysDirty();
    }
  }

  private insertTextAtSelection(text: string): void {
    if (!text) return;
    const start = Math.min(this.selectionStart, this.selectionEnd);
    const end = Math.max(this.selectionStart, this.selectionEnd);
    const nextCaret = start + text.length;

    // Fast path: single-line edit (typing/burst typing) with ZERO full-file string concat!
    if (start === end && !text.includes('\n')) {
      const {line, col} = this.offsetToLineCol(start);
      const curLine = this.lines[line] ?? '';
      const nextLine = curLine.slice(0, col) + text + curLine.slice(col);
      this.applySingleLineEdit(line, nextLine, nextCaret, true);
      return;
    }

    const full = this.getCode();
    const nextCode = full.slice(0, start) + text + full.slice(end);
    this.applyBufferChange(nextCode, nextCaret, nextCaret, true);
  }

  private notifyEditCallbacks(): void {
    this.callbacks.onDirty?.();
    if (this.callbacks.onChange) {
      this.callbacks.onChange(this.getCode());
    }
  }

  private retokenizeFromLine(startLine: number): void {
    let inBlock = this.lineStartsInBlockComment[startLine] ?? false;
    for (let i = startLine; i < this.lines.length; i++) {
      if (i > startLine && this.lineStartsInBlockComment[i] === inBlock) {
        return;
      }
      this.lineStartsInBlockComment[i] = inBlock;
      const tok = tokenizeSingleLine(this.lines[i], inBlock);
      this.tokenizedLines[i] = tok.tokens;
      inBlock = tok.endsInBlockComment;
    }
    this.fileEndsInBlockComment = inBlock;
  }

  private applySingleLineEdit(
    lineIdx: number,
    nextLine: string,
    nextCaret: number,
    notify: boolean
  ): void {
    const prevLine = this.lines[lineIdx] ?? '';
    const deltaLen = nextLine.length - prevLine.length;
    this.lines[lineIdx] = nextLine;
    this.codeDirty = true;
    this.codeLength += deltaLen;

    if (deltaLen !== 0) {
      for (let i = lineIdx + 1; i < this.lineOffsets.length; i++) {
        this.lineOffsets[i] += deltaLen;
      }
    }
    if (nextLine.length > this.maxLineCols) {
      this.maxLineCols = nextLine.length;
    }

    this.retokenizeFromLine(lineIdx);

    this.selectionStart = THREE.MathUtils.clamp(nextCaret, 0, this.codeLength);
    this.selectionEnd = this.selectionStart;
    this.caretVisible = true;
    this.identifiersDirty = true;
    this.ensureCaretVisible();
    this.scheduleSuggestionsRecompute();
    this.markGlyphsDirty();

    if (notify) {
      this.notifyEditCallbacks();
    }
  }

  /**
   * Incremental `Enter` line split: splices 1 new line in-place and re-tokenizes
   * only the 2 affected lines instead of splitting and re-tokenizing the entire file.
   */
  private applyLineSplit(
    lineIdx: number,
    col: number,
    indent: string,
    notify: boolean
  ): void {
    const curLine = this.lines[lineIdx] ?? '';
    const before = curLine.slice(0, col);
    const after = indent + curLine.slice(col);
    const lineStartOffset = this.lineOffsets[lineIdx];
    const newLineOffset = lineStartOffset + before.length + 1;
    const deltaLen = 1 + indent.length;

    this.lines[lineIdx] = before;
    this.lines.splice(lineIdx + 1, 0, after);
    this.lineOffsets.splice(lineIdx + 1, 0, newLineOffset);
    for (let i = lineIdx + 2; i < this.lineOffsets.length; i++) {
      this.lineOffsets[i] += deltaLen;
    }

    const tokBefore = tokenizeSingleLine(
      before,
      this.lineStartsInBlockComment[lineIdx] ?? false
    );
    this.tokenizedLines[lineIdx] = tokBefore.tokens;
    this.tokenizedLines.splice(lineIdx + 1, 0, []);
    this.lineStartsInBlockComment.splice(
      lineIdx + 1,
      0,
      tokBefore.endsInBlockComment
    );
    this.retokenizeFromLine(lineIdx + 1);

    this.codeDirty = true;
    this.codeLength += deltaLen;
    if (after.length > this.maxLineCols) {
      this.maxLineCols = after.length;
    }

    const nextCaret = newLineOffset + indent.length;
    this.selectionStart = THREE.MathUtils.clamp(nextCaret, 0, this.codeLength);
    this.selectionEnd = this.selectionStart;
    this.caretVisible = true;
    this.identifiersDirty = true;
    this.ensureCaretVisible();
    this.scheduleSuggestionsRecompute();
    this.markGlyphsDirty();

    if (notify) {
      this.notifyEditCallbacks();
    }
  }

  /**
   * Incremental line join for Backspace at col 0 or Delete at end-of-line:
   * joins `lineIdx` with `lineIdx + 1` in-place without re-tokenizing the whole file.
   */
  private applyLineJoin(lineIdx: number, notify: boolean): void {
    const first = this.lines[lineIdx] ?? '';
    const second = this.lines[lineIdx + 1] ?? '';
    const joinOffset = this.lineOffsets[lineIdx] + first.length;
    const merged = first + second;

    this.lines[lineIdx] = merged;
    this.lines.splice(lineIdx + 1, 1);
    this.lineOffsets.splice(lineIdx + 1, 1);
    for (let i = lineIdx + 1; i < this.lineOffsets.length; i++) {
      this.lineOffsets[i] -= 1;
    }
    this.tokenizedLines.splice(lineIdx + 1, 1);
    this.lineStartsInBlockComment.splice(lineIdx + 1, 1);
    this.retokenizeFromLine(lineIdx);

    this.codeDirty = true;
    this.codeLength -= 1;
    if (merged.length > this.maxLineCols) {
      this.maxLineCols = merged.length;
    }

    this.selectionStart = THREE.MathUtils.clamp(joinOffset, 0, this.codeLength);
    this.selectionEnd = this.selectionStart;
    this.caretVisible = true;
    this.identifiersDirty = true;
    this.ensureCaretVisible();
    this.scheduleSuggestionsRecompute();
    this.markGlyphsDirty();

    if (notify) {
      this.notifyEditCallbacks();
    }
  }

  private applyBufferChange(
    nextCode: string,
    selStart: number,
    selEnd: number,
    notify: boolean
  ): void {
    const prevCode = this.getCode();
    const changed = nextCode !== prevCode;
    const clampedStart = THREE.MathUtils.clamp(selStart, 0, nextCode.length);
    const clampedEnd = THREE.MathUtils.clamp(selEnd, 0, nextCode.length);

    if (
      !changed &&
      clampedStart === this.selectionStart &&
      clampedEnd === this.selectionEnd
    ) {
      return;
    }

    const prevScrollTop = this.scrollTopPx;
    const prevScrollLeft = this.scrollLeftPx;
    const hadSel = this.selectionStart !== this.selectionEnd;
    const hasSel = clampedStart !== clampedEnd;

    this.selectionStart = clampedStart;
    this.selectionEnd = clampedEnd;
    this.caretVisible = true;

    if (changed) {
      this.code = nextCode;
      this.codeDirty = false;
      this.codeLength = nextCode.length;
      this.rebuildLineCache();
      this.ensureCaretVisible();
      this.scheduleSuggestionsRecompute();
      this.markGlyphsDirty();
      if (notify) {
        this.notifyEditCallbacks();
      }
      return;
    }

    this.ensureCaretVisible();
    this.scheduleSuggestionsRecompute();
    const scrolled =
      this.scrollTopPx !== prevScrollTop ||
      this.scrollLeftPx !== prevScrollLeft;
    if (scrolled || hadSel || hasSel) {
      this.markGlyphsDirty();
    } else {
      this.markOverlaysDirty();
    }
  }

  private rebuildLineCache(): void {
    const full = this.getCode();
    this.lines = full.split('\n');
    if (this.lines.length === 0) this.lines = [''];
    this.lineOffsets = [];
    let offset = 0;
    let maxCols = 40;
    for (let i = 0; i < this.lines.length; i++) {
      this.lineOffsets.push(offset);
      const len = this.lines[i].length;
      if (len > maxCols) maxCols = len;
      offset += len + 1;
    }
    this.codeLength = full.length;
    this.maxLineCols = maxCols;
    const tokenized = tokenizeCodeLines(this.lines);
    this.tokenizedLines = tokenized.tokenizedLines;
    this.lineStartsInBlockComment = tokenized.lineStartsInBlockComment;
    this.fileEndsInBlockComment = tokenized.endsInBlockComment;
    this.identifiersDirty = true;
  }

  private offsetToLineCol(offset: number): {line: number; col: number} {
    const clamped = THREE.MathUtils.clamp(offset, 0, this.codeLength);
    let lo = 0;
    let hi = this.lineOffsets.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const lineStart = this.lineOffsets[mid];
      const lineEnd = lineStart + this.lines[mid].length;
      if (clamped < lineStart) {
        hi = mid - 1;
      } else if (clamped > lineEnd) {
        lo = mid + 1;
      } else {
        return {line: mid, col: clamped - lineStart};
      }
    }
    const last = this.lines.length - 1;
    return {line: last, col: this.lines[last].length};
  }

  private getWordBounds(offset: number): [number, number] {
    const {line, col} = this.offsetToLineCol(offset);
    const text = this.lines[line] ?? '';
    const lineStart = this.lineOffsets[line];
    let s = col;
    let e = col;
    while (s > 0 && isIdentChar(text[s - 1])) s--;
    while (e < text.length && isIdentChar(text[e])) e++;
    return [lineStart + s, lineStart + e];
  }

  private worldPointToCanvasCoords(
    worldPoint: THREE.Vector3
  ): {x: number; y: number} | null {
    const presentation = xb.getUIPresentationObject(this);
    if (!presentation) return null;
    presentation.updateWorldMatrix(true, false);
    if (Math.abs(presentation.matrixWorld.determinant()) < 1e-12) return null;
    _codeInvMat.copy(presentation.matrixWorld).invert();
    _codeLocalPt.copy(worldPoint).applyMatrix4(_codeInvMat);
    const u = THREE.MathUtils.clamp(_codeLocalPt.x + 0.5, 0, 1);
    const v = THREE.MathUtils.clamp(_codeLocalPt.y + 0.5, 0, 1);
    return {
      x: u * this.viewWidth,
      y: (1 - v) * this.viewHeight,
    };
  }

  private getCanvasCoordsFromController(
    controller: xb.Controller
  ): {x: number; y: number} | null {
    const presentation = xb.getUIPresentationObject(this);
    if (!presentation) return null;
    presentation.updateWorldMatrix(true, false);
    if (Math.abs(presentation.matrixWorld.determinant()) < 1e-12) return null;
    controller.updateWorldMatrix(true, false);
    controller.getWorldPosition(_codeRay.origin);
    controller.getWorldQuaternion(_codeQuat);
    _codeRay.direction.set(0, 0, -1).applyQuaternion(_codeQuat).normalize();
    _codeInvMat.copy(presentation.matrixWorld).invert();
    _codeLocalRay.copy(_codeRay).applyMatrix4(_codeInvMat);
    if (!_codeLocalRay.intersectPlane(_codePlane, _codeLocalPt)) return null;
    const u = THREE.MathUtils.clamp(_codeLocalPt.x + 0.5, 0, 1);
    const v = THREE.MathUtils.clamp(_codeLocalPt.y + 0.5, 0, 1);
    return {
      x: u * this.viewWidth,
      y: (1 - v) * this.viewHeight,
    };
  }

  private getCanvasCoordsFromEvent(
    event: xb.SelectEvent
  ): {x: number; y: number} | null {
    const uv = event.intersection?.uv;
    if (uv) {
      return {
        x: THREE.MathUtils.clamp(uv.x, 0, 1) * this.viewWidth,
        y: (1 - THREE.MathUtils.clamp(uv.y, 0, 1)) * this.viewHeight,
      };
    }

    const point = event.intersection?.point;
    if (point) {
      return this.worldPointToCanvasCoords(point);
    }

    return null;
  }

  private canvasCoordsToOffset(px: number, py: number): number {
    const lineFloat = (py + this.scrollTopPx - CODE_PAD_Y) / this.lineHeight;
    const lineIdx = THREE.MathUtils.clamp(
      Math.floor(lineFloat),
      0,
      this.lines.length - 1
    );
    const codeX = px + this.scrollLeftPx - this.gutterWidth - CODE_PAD_X;
    const col = THREE.MathUtils.clamp(
      Math.round(codeX / this.charWidth),
      0,
      this.lines[lineIdx].length
    );
    return this.lineOffsets[lineIdx] + col;
  }

  private setScrollFromCanvasY(py: number): void {
    const maxTop = this.getMaxScrollTop();
    if (maxTop <= 0) {
      this.scrollTopPx = 0;
      return;
    }
    const ratio = THREE.MathUtils.clamp(
      (py - CODE_PAD_Y) / Math.max(1, this.viewHeight - CODE_PAD_Y * 2),
      0,
      1
    );
    this.scrollTopPx = ratio * maxTop;
    this.markGlyphsDirty();
  }

  private getViewportCodeW(): number {
    return Math.max(120, this.viewWidth - this.gutterWidth - SCROLLBAR_WIDTH - 6);
  }

  private getMaxScrollTop(): number {
    const contentHeight = this.lines.length * this.lineHeight + CODE_PAD_Y * 2;
    return Math.max(0, contentHeight - this.viewHeight);
  }

  private getMaxScrollLeft(): number {
    const viewportCodeW = this.getViewportCodeW();
    const desiredW = Math.max(
      viewportCodeW,
      Math.ceil(this.maxLineCols * this.charWidth + CODE_PAD_X * 2 + 64)
    );
    return Math.max(0, desiredW - viewportCodeW);
  }

  private ensureCaretVisible(): void {
    const {line, col} = this.offsetToLineCol(this.selectionEnd);
    const caretTop = CODE_PAD_Y + line * this.lineHeight;
    const caretBottom = caretTop + this.lineHeight;

    if (caretTop < this.scrollTopPx + CODE_PAD_Y) {
      this.scrollTopPx = Math.max(0, caretTop - CODE_PAD_Y);
    } else if (caretBottom > this.scrollTopPx + this.viewHeight - CODE_PAD_Y) {
      this.scrollTopPx = Math.min(
        this.getMaxScrollTop(),
        caretBottom - this.viewHeight + CODE_PAD_Y
      );
    }

    const codeViewportW = this.getViewportCodeW() - CODE_PAD_X * 2;
    const caretX = col * this.charWidth;
    if (caretX < this.scrollLeftPx + 24) {
      this.scrollLeftPx = Math.max(0, caretX - 24);
    } else if (caretX > this.scrollLeftPx + codeViewportW - 24) {
      this.scrollLeftPx = THREE.MathUtils.clamp(
        caretX - codeViewportW + 48,
        0,
        this.getMaxScrollLeft()
      );
    }
  }

  private refreshCachedIdentifiersIfNeeded(): void {
    const now = performance.now();
    if (
      !this.identifiersDirty &&
      this.cachedIdentifiers.length > 0
    ) {
      return;
    }
    if (
      this.cachedIdentifiers.length > 0 &&
      now - this.lastIdentifiersScanMs < IDENTIFIER_CACHE_MIN_INTERVAL_MS
    ) {
      return;
    }
    this.identifiersDirty = false;
    this.lastIdentifiersScanMs = now;
    const seen = new Set<string>(GENERAL_COMPLETIONS);
    const identRegex = /\b[A-Za-z_$][A-Za-z0-9_$]{2,}\b/g;
    for (let li = 0; li < this.lines.length && seen.size < 180; li++) {
      const line = this.lines[li];
      identRegex.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = identRegex.exec(line)) !== null) {
        seen.add(m[0]);
        if (seen.size >= 180) break;
      }
    }
    this.cachedIdentifiers = [...seen];
  }

  private recomputeSuggestions(notifyUi = true): void {
    if (!this.focused || this.selectionStart !== this.selectionEnd) {
      this.currentPrefixRange = null;
      this.updateSuggestions([], notifyUi);
      return;
    }

    const caret = this.selectionEnd;
    const {line, col} = this.offsetToLineCol(caret);
    const lineBefore = (this.lines[line] ?? '').slice(0, col);

    const memberMatch = lineBefore.match(
      /([A-Za-z_$][A-Za-z0-9_$]*)\.([A-Za-z0-9_$]*)$/
    );
    if (memberMatch) {
      const owner = memberMatch[1];
      const prefix = memberMatch[2];
      const pool = MEMBER_COMPLETIONS[owner];
      if (pool) {
        const lower = prefix.toLowerCase();
        const matches = pool
          .filter(
            (item) => item.toLowerCase().startsWith(lower) && item !== prefix
          )
          .slice(0, 4);
        this.currentPrefixRange = {start: caret - prefix.length, end: caret};
        this.updateSuggestions(matches, notifyUi);
        return;
      }
    }

    const wordMatch = lineBefore.match(/([A-Za-z_$][A-Za-z0-9_$]{1,})$/);
    if (wordMatch) {
      const prefix = wordMatch[1];
      const lower = prefix.toLowerCase();
      this.refreshCachedIdentifiersIfNeeded();

      const matches = this.cachedIdentifiers
        .filter(
          (item) => item.toLowerCase().startsWith(lower) && item !== prefix
        )
        .sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0))
        .slice(0, 4);
      this.currentPrefixRange = {start: caret - prefix.length, end: caret};
      this.updateSuggestions(matches, notifyUi);
      return;
    }

    this.currentPrefixRange = null;
    this.updateSuggestions([], notifyUi);
  }

  private scheduleSuggestionsRecompute(): void {
    this.pendingSuggestionsAtMs = performance.now() + SUGGESTIONS_DEBOUNCE_MS;
  }

  private cancelScheduledSuggestions(): void {
    this.pendingSuggestionsAtMs = 0;
  }

  private updateSuggestions(next: string[], notifyUi = true): void {
    const same =
      next.length === this.currentSuggestions.length &&
      next.every((val, idx) => val === this.currentSuggestions[idx]);
    if (same) return;
    this.currentSuggestions = next;
    if (notifyUi) {
      this.callbacks.onSuggestionsChange?.(next);
    }
  }

  private markGlyphsDirty(): void {
    this.glyphsDirty = true;
  }

  private markOverlaysDirty(): void {
    this.overlaysDirty = true;
  }

  private rebuildVisibleInstances(): void {
    const W = Math.max(1, this.viewWidth);
    const H = Math.max(1, this.viewHeight);
    const invW = 1 / W;
    const invH = 1 / H;

    const gutterFrac = this.gutterWidth * invW;
    const scrollReserveFrac = (SCROLLBAR_WIDTH + 6) * invW;
    const codeMinX = -0.5 + gutterFrac;
    const codeMaxX = 0.5 - scrollReserveFrac;
    const gutterMinX = -0.5;
    const gutterMaxX = codeMinX - invW;

    (this.glyphMat.uniforms.uCodeClip.value as THREE.Vector4).set(
      codeMinX,
      codeMaxX,
      -0.5,
      0.5
    );
    (this.glyphMat.uniforms.uGutterClip.value as THREE.Vector4).set(
      gutterMinX,
      gutterMaxX,
      -0.5,
      0.5
    );
    (this.selectionMat.uniforms.uCodeClip.value as THREE.Vector4).set(
      codeMinX,
      codeMaxX,
      -0.5,
      0.5
    );

    const firstVisibleLine = Math.max(
      0,
      Math.floor((this.scrollTopPx - CODE_PAD_Y) / this.lineHeight)
    );
    const lastVisibleLine = Math.min(
      this.lines.length - 1,
      Math.ceil((this.scrollTopPx + H - CODE_PAD_Y) / this.lineHeight)
    );

    const firstVisibleCol = Math.max(
      0,
      Math.floor((this.scrollLeftPx - CODE_PAD_X) / this.charWidth) - 1
    );
    const viewportCodeW = this.getViewportCodeW();
    const lastVisibleCol =
      Math.ceil(
        (this.scrollLeftPx + viewportCodeW - CODE_PAD_X) / this.charWidth
      ) + 1;

    const cellScale = this.fontSize / ATLAS_FONT_SIZE;
    const cellDrawW = 30 * cellScale;
    const cellDrawH = 46 * cellScale;
    const quadW = cellDrawW * invW;
    const quadH = cellDrawH * invH;
    (this.glyphMat.uniforms.uGlyphSize.value as THREE.Vector2).set(
      quadW,
      quadH
    );
    const halfCellDiffX = (this.charWidth - cellDrawW) * 0.5;
    const halfCellDiffY = (this.lineHeight - cellDrawH) * 0.5;

    this.glyphRingIdx = (this.glyphRingIdx + 1) % this.glyphRing.length;
    const slotBuf = this.glyphRing[this.glyphRingIdx];
    const glyphArr = slotBuf.aGlyphData.array as Float32Array;

    const selMin = Math.min(this.selectionStart, this.selectionEnd);
    const selMax = Math.max(this.selectionStart, this.selectionEnd);
    const hasSelection = selMin < selMax;
    const selArr = this.selectionRectAttr.array as Float32Array;

    const activeLine = this.focused
      ? this.offsetToLineCol(this.selectionEnd).line
      : -1;

    let glyphCount = 0;
    let selCount = 0;
    const baseCodeX = this.gutterWidth + CODE_PAD_X - this.scrollLeftPx;
    const atlas = this.atlas;
    const charW = this.charWidth;

    for (let lineIdx = firstVisibleLine; lineIdx <= lastVisibleLine; lineIdx++) {
      const lineTopPx =
        CODE_PAD_Y + lineIdx * this.lineHeight - this.scrollTopPx;
      const glyphTopY = 0.5 - (lineTopPx + halfCellDiffY) * invH;

      // 1. Gutter line number digits (same single packed draw call, zero alloc!)
      const numStr = getCachedLineNumStr(lineIdx + 1);
      const numFlag =
        16.0 +
        (lineIdx === activeLine
          ? COLOR_IDX.lineNumberActive
          : COLOR_IDX.lineNumber);
      const numStartPx = this.gutterWidth - 10 - numStr.length * charW;
      for (let d = 0; d < numStr.length && glyphCount < MAX_GLYPHS; d++) {
        const slot = atlas.getSlotByCode(numStr.charCodeAt(d), numStr, d);
        if (slot < 0) continue;
        const leftPx = numStartPx + d * charW + halfCellDiffX;
        const g4 = glyphCount * 4;
        glyphArr[g4] = leftPx * invW - 0.5;
        glyphArr[g4 + 1] = glyphTopY;
        glyphArr[g4 + 2] = slot;
        glyphArr[g4 + 3] = numFlag;
        glyphCount++;
      }

      // 2. Selection highlight quad (if any on this line)
      if (hasSelection && selCount < MAX_SELECTION_RECTS) {
        const lineStartOffset = this.lineOffsets[lineIdx];
        const lineLen = this.lines[lineIdx].length;
        const lineEndOffset = lineStartOffset + lineLen;
        if (selMax >= lineStartOffset && selMin <= lineEndOffset) {
          const startCol = Math.max(0, selMin - lineStartOffset);
          const endCol = Math.min(lineLen, selMax - lineStartOffset);
          const x1Px = baseCodeX + startCol * charW;
          const widthPx = Math.max(charW * 0.6, (endCol - startCol) * charW);
          const s4 = selCount * 4;
          selArr[s4] = x1Px * invW - 0.5;
          selArr[s4 + 1] = 0.5 - (lineTopPx + 1) * invH;
          selArr[s4 + 2] = widthPx * invW;
          selArr[s4 + 3] = (this.lineHeight - 2) * invH;
          selCount++;
        }
      }

      // 3. Syntax-highlighted code glyphs (visible columns only, zero string alloc!)
      const tokens = this.tokenizedLines[lineIdx];
      if (!tokens) continue;

      let col = 0;
      for (let t = 0; t < tokens.length; t++) {
        const token = tokens[t];
        const text = token.text;
        const tLen = text.length;
        const tokEnd = col + tLen;

        if (tokEnd <= firstVisibleCol) {
          col = tokEnd;
          continue;
        }
        if (col > lastVisibleCol) {
          break;
        }

        const colorFlag = token.colorIdx;
        const startC = Math.max(0, firstVisibleCol - col);
        const endC = Math.min(tLen, lastVisibleCol - col + 1);

        for (let k = startC; k < endC && glyphCount < MAX_GLYPHS; k++) {
          const chCode = text.charCodeAt(k);
          if (chCode === 32 || chCode === 9) continue; // space or tab
          const slot = atlas.getSlotByCode(chCode, text, k);
          if (slot < 0) continue;

          const leftPx = baseCodeX + (col + k) * charW + halfCellDiffX;
          const g4 = glyphCount * 4;
          glyphArr[g4] = leftPx * invW - 0.5;
          glyphArr[g4 + 1] = glyphTopY;
          glyphArr[g4 + 2] = slot;
          glyphArr[g4 + 3] = colorFlag;
          glyphCount++;
        }

        col = tokEnd;
      }
    }

    slotBuf.geometry.instanceCount = glyphCount;
    if (glyphCount > 0) {
      slotBuf.aGlyphData.clearUpdateRanges();
      slotBuf.aGlyphData.addUpdateRange(0, glyphCount * 4);
      slotBuf.aGlyphData.needsUpdate = true;
    }
    this.glyphMesh.geometry = slotBuf.geometry;

    this.selectionGeo.instanceCount = selCount;
    this.selectionMesh.visible = selCount > 0;
    if (selCount > 0) {
      this.selectionRectAttr.clearUpdateRanges();
      this.selectionRectAttr.addUpdateRange(0, selCount * 4);
      this.selectionRectAttr.needsUpdate = true;
    }

    this.syncOverlays();
  }

  private syncOverlays(): void {
    const W = Math.max(1, this.viewWidth);
    const H = Math.max(1, this.viewHeight);
    const gutterFrac = this.gutterWidth / W;
    const scrollReserveFrac = (SCROLLBAR_WIDTH + 6) / W;
    const codeFrac = Math.max(0.1, 1 - gutterFrac - scrollReserveFrac);

    // Background & gutter solid quads
    this.bgMesh.scale.set(1, 1, 1);
    this.bgMesh.position.set(0, 0, 0);

    this.gutterBgMesh.scale.set(gutterFrac, 1, 1);
    this.gutterBgMesh.position.set(-0.5 + gutterFrac * 0.5, 0, 0.0002);

    this.gutterBorderMesh.scale.set(1 / W, 1, 1);
    this.gutterBorderMesh.position.set(-0.5 + gutterFrac, 0, 0.0003);

    // Active line & caret GPU quads
    if (this.focused) {
      const caretPos = this.offsetToLineCol(this.selectionEnd);
      const caretLineY =
        CODE_PAD_Y + caretPos.line * this.lineHeight - this.scrollTopPx;
      const lineVisible = caretLineY + this.lineHeight > 0 && caretLineY < H;
      if (lineVisible) {
        const clampedTop = Math.max(0, caretLineY);
        const clampedBot = Math.min(H, caretLineY + this.lineHeight);
        const visH = clampedBot - clampedTop;
        const centerY = 0.5 - (clampedTop + visH * 0.5) / H;
        this.activeLineMesh.visible = visH > 1;
        this.activeLineMesh.scale.set(codeFrac, visH / H, 1);
        this.activeLineMesh.position.set(
          -0.5 + gutterFrac + codeFrac * 0.5,
          centerY,
          0.0004
        );

        const caretX =
          this.gutterWidth +
          CODE_PAD_X +
          caretPos.col * this.charWidth -
          this.scrollLeftPx;
        const caretInside =
          this.caretVisible &&
          caretX >= this.gutterWidth &&
          caretX <= W - SCROLLBAR_WIDTH - 6;
        if (caretInside && visH > 4) {
          this.caretMesh.visible = true;
          this.caretMesh.scale.set(
            Math.max(2.5 / W, 0.0028),
            Math.max(0.002, (visH - 4) / H),
            1
          );
          this.caretMesh.position.set(-0.5 + caretX / W, centerY, 0.0009);
        } else {
          this.caretMesh.visible = false;
        }
      } else {
        this.activeLineMesh.visible = false;
        this.caretMesh.visible = false;
      }
    } else {
      this.activeLineMesh.visible = false;
      this.caretMesh.visible = false;
    }

    // GPU scrollbar track & thumb
    const maxScrollTop = this.getMaxScrollTop();
    if (maxScrollTop > 0) {
      const trackPadY = 10;
      const trackH = Math.max(20, H - trackPadY * 2);
      const trackXCenter = 0.5 - (SCROLLBAR_WIDTH * 0.5 + 3) / W;

      this.scrollbarTrackMesh.visible = true;
      this.scrollbarTrackMesh.scale.set(SCROLLBAR_WIDTH / W, trackH / H, 1);
      this.scrollbarTrackMesh.position.set(trackXCenter, 0, 0.0004);

      const totalContentH = this.lines.length * this.lineHeight + CODE_PAD_Y * 2;
      const thumbH = Math.max(40, (H / totalContentH) * trackH);
      const thumbY =
        trackPadY + (this.scrollTopPx / maxScrollTop) * (trackH - thumbH);
      const thumbCenterY = 0.5 - (thumbY + thumbH * 0.5) / H;

      this.scrollbarThumbMat.color.setHex(
        this.pressMode === 'scrollbar' ? 0xd4d7e0 : 0x767b8a
      );
      this.scrollbarThumbMesh.visible = true;
      this.scrollbarThumbMesh.scale.set(
        (SCROLLBAR_WIDTH - 4) / W,
        thumbH / H,
        1
      );
      this.scrollbarThumbMesh.position.set(trackXCenter, thumbCenterY, 0.0008);
    } else {
      this.scrollbarTrackMesh.visible = false;
      this.scrollbarThumbMesh.visible = false;
    }
  }

  dispose(): void {
    this.cancelScheduledSuggestions();
    textInputBridge.blur(this.targetImpl);
    window.removeEventListener('wheel', this.handleWindowWheel);
    this.renderOverlayGroup.removeFromParent();
    this.unitPlaneGeo.dispose();
    this.bgMat.dispose();
    this.gutterBgMat.dispose();
    this.gutterBorderMat.dispose();
    this.selectionGeo.dispose();
    this.selectionMat.dispose();
    for (const ring of this.glyphRing) {
      ring.geometry.dispose();
    }
    this.glyphMat.dispose();
    this.activeLineMat.dispose();
    this.caretMat.dispose();
    this.scrollbarTrackMat.dispose();
    this.scrollbarThumbMat.dispose();
  }
}
