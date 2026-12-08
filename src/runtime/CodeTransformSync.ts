import * as THREE from 'three';

import type {EditableEntity, TransformDeltaReport} from '../types';

function formatNum(value: number): string {
  const rounded = Math.abs(value) < 0.0005 ? 0 : value;
  return Number(rounded.toFixed(3)).toString();
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Strips comments and string literals with spaces so structural regex scans
 * never accidentally match inside comments or strings, while keeping exact character indices!
 */
function maskCommentsAndStrings(code: string): string {
  const chars = code.split('');
  let i = 0;
  const len = code.length;
  while (i < len) {
    const ch = code[i];
    const next = code[i + 1];
    if (ch === '/' && next === '/') {
      chars[i] = ' ';
      chars[i + 1] = ' ';
      i += 2;
      while (i < len && code[i] !== '\n') {
        chars[i] = ' ';
        i++;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      chars[i] = ' ';
      chars[i + 1] = ' ';
      i += 2;
      while (i < len && !(code[i] === '*' && code[i + 1] === '/')) {
        if (code[i] !== '\n') chars[i] = ' ';
        i++;
      }
      if (i + 1 < len) {
        chars[i] = ' ';
        chars[i + 1] = ' ';
        i += 2;
      }
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      const quote = ch;
      chars[i] = ' ';
      i++;
      while (i < len) {
        if (code[i] === '\\') {
          if (code[i] !== '\n') chars[i] = ' ';
          if (i + 1 < len && code[i + 1] !== '\n') chars[i + 1] = ' ';
          i += 2;
          continue;
        }
        if (code[i] === quote) {
          chars[i] = ' ';
          i++;
          break;
        }
        if (code[i] !== '\n') chars[i] = ' ';
        i++;
      }
      continue;
    }
    i++;
  }
  return chars.join('');
}

function resolveChildFromParentAdd(
  masked: string,
  parentIdent: string,
  childIndexInParent: number
): string | null {
  const escapedParent = escapeRegExp(parentIdent);
  const addRegex = new RegExp(
    `${escapedParent}\\.add\\s*\\(([^)]*)\\)`,
    'g'
  );
  const allAddedArgs: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = addRegex.exec(masked)) !== null) {
    const args = match[1]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    allAddedArgs.push(...args);
  }
  const candidate = allAddedArgs[childIndexInParent];
  if (candidate && /^(?:this\.)?[A-Za-z_$][A-Za-z0-9_$.]*$/.test(candidate)) {
    return candidate;
  }
  return null;
}

/**
 * Finds the best JS identifier (e.g. `this.prismBeacon`, `haloRing`, `this.saturnGroup`)
 * corresponding to a runtime EditableEntity, including nested children inside groups.
 */
export function resolveEntityIdentifier(
  code: string,
  entity: EditableEntity,
  allEntities?: EditableEntity[]
): string | null {
  if (entity.identifier) return entity.identifier;

  const masked = maskCommentsAndStrings(code);

  // 1. Exact match via `.name = '...'`
  if (entity.object.name) {
    const escapedName = escapeRegExp(entity.object.name);
    const nameRegex = new RegExp(
      `([A-Za-z_$][A-Za-z0-9_$.]*)\\s*\\.name\\s*=\\s*['"\`]${escapedName}['"\`]`,
      'g'
    );
    const nameMatch = nameRegex.exec(code);
    if (nameMatch?.[1]) {
      return nameMatch[1];
    }
  }

  // 2. If entity has a parent entity, resolve positional argument from `parentIdent.add(...)`
  if (entity.parentId && allEntities) {
    const parentEntity = allEntities.find((e) => e.id === entity.parentId);
    if (parentEntity) {
      const parentIdent = resolveEntityIdentifier(code, parentEntity, allEntities);
      if (parentIdent) {
        const siblingIndex = parentEntity.childrenIds.indexOf(entity.id);
        if (siblingIndex >= 0) {
          const childIdent = resolveChildFromParentAdd(
            masked,
            parentIdent,
            siblingIndex
          );
          if (childIdent) return childIdent;
        }
      }
    }
  }

  // 3. Collect all scene object constructions in source order
  const visualCtorRegex =
    /(?:(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)|((?:this\.)?[A-Za-z_$][A-Za-z0-9_$]*))\s*=\s*new\s+(?:THREE\.(?:Mesh|Group|Object3D|Points|Line|LineSegments|DirectionalLight|PointLight|SpotLight|HemisphereLight|PerspectiveCamera)|xb\.(?:UICard|ModelViewer))\s*\(/g;

  const rootCandidates: string[] = [];
  const allCandidates: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = visualCtorRegex.exec(masked)) !== null) {
    const ident = match[1] ?? match[2];
    if (!ident) continue;
    if (!allCandidates.includes(ident)) {
      allCandidates.push(ident);
    }
    const rootAddRegex = new RegExp(
      `(?:this|xb)\\.add\\s*\\([^)]*\\b${escapeRegExp(ident)}\\b[^)]*\\)`
    );
    if (rootAddRegex.test(masked) && !rootCandidates.includes(ident)) {
      rootCandidates.push(ident);
    }
  }

  if (entity.depth === 0 && allEntities) {
    const roots = allEntities.filter((e) => e.depth === 0 && !(e.object as THREE.HemisphereLight).isHemisphereLight);
    const rootIdx = roots.indexOf(entity);
    if (rootIdx >= 0 && rootCandidates[rootIdx]) {
      return rootCandidates[rootIdx];
    }
  }

  if (rootCandidates[entity.index]) {
    return rootCandidates[entity.index];
  }
  if (allCandidates[entity.index]) {
    return allCandidates[entity.index];
  }

  return null;
}

function findLastStatementEndForIdent(
  code: string,
  masked: string,
  ident: string
): {insertAt: number; indent: string} | null {
  const escaped = escapeRegExp(ident);

  // Prefer inserting right before `.add(...ident...)`
  const addCallRegex = new RegExp(
    `([ \\t]*)(?:[A-Za-z_$][A-Za-z0-9_$.]*)\\.add\\s*\\([^;)]*\\b${escaped}\\b[^;)]*\\)\\s*;?`,
    'g'
  );
  const addMatch = addCallRegex.exec(masked);
  if (addMatch) {
    return {
      insertAt: addMatch.index,
      indent: addMatch[1] ?? '    ',
    };
  }

  // Otherwise insert right after the identifier's construction statement
  const assignRegex = new RegExp(
    `([ \\t]*)(?:(?:const|let|var)\\s+)?${escaped}\\s*=\\s*new\\s+[^;]+;`,
    'g'
  );
  const assignMatch = assignRegex.exec(masked);
  if (assignMatch) {
    const afterIndex = assignMatch.index + assignMatch[0].length;
    const nextNewline = code.indexOf('\n', afterIndex);
    return {
      insertAt: nextNewline >= 0 ? nextNewline + 1 : afterIndex,
      indent: assignMatch[1] ?? '    ',
    };
  }

  return null;
}

function replaceOrInsertVectorSetter(
  code: string,
  ident: string,
  prop: 'position' | 'rotation' | 'scale',
  values: [string, string, string]
): string {
  const masked = maskCommentsAndStrings(code);
  const escaped = escapeRegExp(ident);

  const setRegex = new RegExp(
    `(${escaped}\\.${prop}\\.set\\s*\\()([^;]*?)(\\))`,
    'g'
  );
  const setMatch = setRegex.exec(masked);
  if (setMatch) {
    const start = setMatch.index + setMatch[1].length;
    const end = start + setMatch[2].length;
    return (
      code.slice(0, start) +
      `${values[0]}, ${values[1]}, ${values[2]}` +
      code.slice(end)
    );
  }

  if (prop === 'scale') {
    const scalarRegex = new RegExp(
      `(${escaped}\\.scale)\\.setScalar\\s*\\([^;]*?\\)`,
      'g'
    );
    const scalarMatch = scalarRegex.exec(masked);
    if (scalarMatch) {
      const start = scalarMatch.index;
      const end = start + scalarMatch[0].length;
      return (
        code.slice(0, start) +
        `${ident}.scale.set(${values[0]}, ${values[1]}, ${values[2]})` +
        code.slice(end)
      );
    }
  }

  // Check single-axis assignment like `cap.position.y = 0.18;` or `haloRing.rotation.x = Math.PI / 2;`
  const axisAssignRegex = new RegExp(
    `([ \\t]*)${escaped}\\.${prop}\\.(x|y|z)\\s*=\\s*[^;\\n]+;?`,
    'g'
  );
  let lastAxisMatch: RegExpExecArray | null = null;
  let candidateMatch: RegExpExecArray | null;
  while ((candidateMatch = axisAssignRegex.exec(masked)) !== null) {
    lastAxisMatch = candidateMatch;
  }
  if (lastAxisMatch) {
    // Only use axis matches in setup (before `update()`), or replace the matched axis block cleanly
    const updateIdx = masked.search(/\bupdate\s*\(/);
    if (updateIdx < 0 || lastAxisMatch.index < updateIdx) {
      const end = lastAxisMatch.index + lastAxisMatch[0].length;
      const indent = lastAxisMatch[1] ?? '    ';
      const line = `\n${indent}${ident}.${prop}.set(${values[0]}, ${values[1]}, ${values[2]});`;
      return code.slice(0, end) + line + code.slice(end);
    }
  }

  if (prop !== 'position') {
    const posSetRegex = new RegExp(
      `([ \\t]*)${escaped}\\.position\\.set\\s*\\([^;]*?\\)\\s*;?`,
      'g'
    );
    const posMatch = posSetRegex.exec(masked);
    if (posMatch) {
      const end = posMatch.index + posMatch[0].length;
      const indent = posMatch[1] ?? '    ';
      const line = `\n${indent}${ident}.${prop}.set(${values[0]}, ${values[1]}, ${values[2]});`;
      return code.slice(0, end) + line + code.slice(end);
    }
  }

  const anchor = findLastStatementEndForIdent(code, masked, ident);
  if (anchor) {
    const line = `${anchor.indent}${ident}.${prop}.set(${values[0]}, ${values[1]}, ${values[2]});\n`;
    return (
      code.slice(0, anchor.insertAt) + line + code.slice(anchor.insertAt)
    );
  }

  return code;
}

const STUDIO_BLOCK_START = '// @xb-studio-transforms-start';
const STUDIO_BLOCK_END = '// @xb-studio-transforms-end';

function upsertFallbackTransformBlock(
  code: string,
  entity: EditableEntity,
  pose: {position: THREE.Vector3; rotation: THREE.Euler; scale: THREE.Vector3},
  delta: TransformDeltaReport
): string {
  const startIdx = code.indexOf(STUDIO_BLOCK_START);
  const endIdx = code.indexOf(STUDIO_BLOCK_END);
  const existingOverrides = new Map<number, string>();

  let baseCode = code;
  if (startIdx >= 0 && endIdx > startIdx) {
    const blockBody = code.slice(startIdx, endIdx + STUDIO_BLOCK_END.length);
    const entryRegex = /\/\/ #(\d+)\n([^\n]+)/g;
    let m: RegExpExecArray | null;
    while ((m = entryRegex.exec(blockBody)) !== null) {
      existingOverrides.set(Number(m[1]), m[2]);
    }
    baseCode =
      code.slice(0, startIdx).trimEnd() +
      code.slice(endIdx + STUDIO_BLOCK_END.length);
  }

  const parts: string[] = [];
  if (delta.positionChanged) {
    parts.push(
      `obj.position.set(${formatNum(pose.position.x)}, ${formatNum(pose.position.y)}, ${formatNum(pose.position.z)});`
    );
  }
  if (delta.rotationChanged) {
    parts.push(
      `obj.rotation.set(${formatNum(pose.rotation.x)}, ${formatNum(pose.rotation.y)}, ${formatNum(pose.rotation.z)});`
    );
  }
  if (delta.scaleChanged) {
    parts.push(
      `obj.scale.set(${formatNum(pose.scale.x)}, ${formatNum(pose.scale.y)}, ${formatNum(pose.scale.z)});`
    );
  }

  if (parts.length === 0) return baseCode;

  existingOverrides.set(
    entity.index,
    `  { const obj = targets[${entity.index}]; if (obj) { ${parts.join(' ')} } }`
  );

  const lines: string[] = [
    STUDIO_BLOCK_START,
    `setTimeout(() => {`,
    `  const targets = [];`,
    `  const seen = new Set();`,
    `  const walk = (o) => {`,
    `    if (seen.has(o) || o.isLight || o.isCamera) return;`,
    `    const isScript = Boolean(o.isXRScript) && !o.isUICard && !o.isModelViewer;`,
    `    if (!isScript && (o.isMesh || o.isGroup || o.isPoints || o.isLine || o.name)) {`,
    `      seen.add(o); targets.push(o);`,
    `    }`,
    `    for (const c of o.children || []) walk(c);`,
    `  };`,
    `  walk(xb.core.scene);`,
  ];
  for (const [idx, entry] of [...existingOverrides.entries()].sort(
    (a, b) => a[0] - b[0]
  )) {
    lines.push(`  // #${idx}`);
    lines.push(entry);
  }
  lines.push(`}, 0);`);
  lines.push(STUDIO_BLOCK_END);

  return `${baseCode.trimEnd()}\n\n${lines.join('\n')}\n`;
}

export function syncObjectTransformToCode(
  code: string,
  entity: EditableEntity,
  allEntities?: EditableEntity[]
): string {
  const pos = entity.object.position;
  const rot = entity.object.rotation;
  const scl = entity.object.scale;

  const delta: TransformDeltaReport = {
    positionChanged:
      pos.distanceToSquared(entity.initialPose.position) > 1e-6,
    rotationChanged:
      Math.abs(rot.x - entity.initialPose.rotation.x) > 1e-4 ||
      Math.abs(rot.y - entity.initialPose.rotation.y) > 1e-4 ||
      Math.abs(rot.z - entity.initialPose.rotation.z) > 1e-4,
    scaleChanged:
      scl.distanceToSquared(entity.initialPose.scale) > 1e-6,
  };

  const ident = resolveEntityIdentifier(code, entity, allEntities);
  if (!ident) {
    return upsertFallbackTransformBlock(
      code,
      entity,
      {position: pos, rotation: rot, scale: scl},
      delta
    );
  }

  entity.identifier = ident;
  let updated = code;

  if (
    delta.positionChanged ||
    new RegExp(`${escapeRegExp(ident)}\\.position\\.set`).test(updated)
  ) {
    updated = replaceOrInsertVectorSetter(updated, ident, 'position', [
      formatNum(pos.x),
      formatNum(pos.y),
      formatNum(pos.z),
    ]);
  }
  if (
    delta.rotationChanged ||
    new RegExp(`${escapeRegExp(ident)}\\.rotation\\.set`).test(updated)
  ) {
    updated = replaceOrInsertVectorSetter(updated, ident, 'rotation', [
      formatNum(rot.x),
      formatNum(rot.y),
      formatNum(rot.z),
    ]);
  }
  if (
    delta.scaleChanged ||
    new RegExp(`${escapeRegExp(ident)}\\.scale\\.(set|setScalar)`).test(updated)
  ) {
    updated = replaceOrInsertVectorSetter(updated, ident, 'scale', [
      formatNum(scl.x),
      formatNum(scl.y),
      formatNum(scl.z),
    ]);
  }

  return updated;
}

/**
 * Syncs a single transform component (`position`, `rotation`, or `scale`) into
 * the project source code without overwriting untouched transform components.
 * Used by Paused Play Mode's per-variable "Transfer to Project" button.
 */
export function syncObjectTransformComponentToCode(
  code: string,
  entity: EditableEntity,
  component: 'position' | 'rotation' | 'scale',
  allEntities?: EditableEntity[]
): string {
  const pos = entity.object.position;
  const rot = entity.object.rotation;
  const scl = entity.object.scale;

  const ident = resolveEntityIdentifier(code, entity, allEntities);
  if (!ident) {
    return upsertFallbackTransformBlock(
      code,
      entity,
      {position: pos, rotation: rot, scale: scl},
      {
        positionChanged: component === 'position',
        rotationChanged: component === 'rotation',
        scaleChanged: component === 'scale',
      }
    );
  }

  entity.identifier = ident;
  if (component === 'position') {
    return replaceOrInsertVectorSetter(code, ident, 'position', [
      formatNum(pos.x),
      formatNum(pos.y),
      formatNum(pos.z),
    ]);
  }
  if (component === 'rotation') {
    return replaceOrInsertVectorSetter(code, ident, 'rotation', [
      formatNum(rot.x),
      formatNum(rot.y),
      formatNum(rot.z),
    ]);
  }
  return replaceOrInsertVectorSetter(code, ident, 'scale', [
    formatNum(scl.x),
    formatNum(scl.y),
    formatNum(scl.z),
  ]);
}

/**
 * Syncs an edited property (e.g. `visible`, `name`, `intensity`, `material.roughness`,
 * `material.color`) directly into the object's startup JavaScript source code.
 */
export function syncObjectPropertyToCode(
  code: string,
  entity: EditableEntity,
  propertyPath: string,
  jsValueExpression: string,
  allEntities?: EditableEntity[]
): string {
  const ident = resolveEntityIdentifier(code, entity, allEntities);
  if (!ident) return code;
  entity.identifier = ident;

  const masked = maskCommentsAndStrings(code);
  const escaped = escapeRegExp(ident);
  const escapedPath = escapeRegExp(propertyPath);

  if (
    propertyPath === 'material.color' ||
    propertyPath === 'material.emissive' ||
    propertyPath === 'color' ||
    propertyPath === 'groundColor'
  ) {
    const setHexRegex = new RegExp(
      `(${escaped}\\.${escapedPath}\\.set(?:Hex)?\\s*\\()([^)]*)(\\))`,
      'g'
    );
    const setHexMatch = setHexRegex.exec(masked);
    if (setHexMatch) {
      const start = setHexMatch.index + setHexMatch[1].length;
      const end = start + setHexMatch[2].length;
      return code.slice(0, start) + jsValueExpression + code.slice(end);
    }
    const anchor = findLastStatementEndForIdent(code, masked, ident);
    if (anchor) {
      const line = `${anchor.indent}${ident}.${propertyPath}.set(${jsValueExpression});\n`;
      return code.slice(0, anchor.insertAt) + line + code.slice(anchor.insertAt);
    }
    return code;
  }

  const assignRegex = new RegExp(
    `(${escaped}\\.${escapedPath}\\s*=\\s*)([^;\\n]+)`,
    'g'
  );
  const assignMatch = assignRegex.exec(masked);
  if (assignMatch) {
    const start = assignMatch.index + assignMatch[1].length;
    const end = start + assignMatch[2].length;
    return code.slice(0, start) + jsValueExpression + code.slice(end);
  }

  const anchor = findLastStatementEndForIdent(code, masked, ident);
  if (anchor) {
    const line = `${anchor.indent}${ident}.${propertyPath} = ${jsValueExpression};\n`;
    return code.slice(0, anchor.insertAt) + line + code.slice(anchor.insertAt);
  }
  return code;
}
