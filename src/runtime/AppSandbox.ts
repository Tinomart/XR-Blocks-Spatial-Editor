import * as THREE from 'three';
import * as xb from 'xrblocks';

import type {EditableEntity, EditorMode, SceneIconKind} from '../types';

const RUNTIME_HOOKS = [
  'update',
  'physicsStep',
  'onSelectStart',
  'onSelectEnd',
  'onSelect',
  'onSelecting',
  'onLongSelect',
  'onSqueezeStart',
  'onSqueezeEnd',
  'onSqueeze',
  'onSqueezing',
  'onKeyDown',
  'onKeyUp',
  'onXRSessionStarted',
  'onXRSessionEnded',
  'onSimulatorStarted',
  'onObjectSelectStart',
  'onObjectSelectEnd',
  'onObjectLongSelect',
  'onObjectTouchStart',
  'onObjectTouching',
  'onObjectTouchEnd',
  'onObjectGrabStart',
  'onObjectGrabbing',
  'onObjectGrabEnd',
  'onHoverEnter',
  'onHovering',
  'onHoverExit',
] as const;

export type SandboxConsoleLevel = 'log' | 'info' | 'warn' | 'error';

export interface SandboxConsoleEntry {
  id: number;
  level: SandboxConsoleLevel;
  text: string;
  time: string;
}

export interface SandboxRunResult {
  entities: EditableEntity[];
  warnings: string[];
  usedVRTransition: boolean;
}

function formatConsoleArg(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (
    typeof arg === 'number' ||
    typeof arg === 'boolean' ||
    arg === null ||
    arg === undefined
  ) {
    return String(arg);
  }
  if (arg instanceof Error) {
    return arg.message ? `${arg.name}: ${arg.message}` : arg.name;
  }
  if (arg instanceof THREE.Vector3) {
    return `Vec3(${arg.x.toFixed(2)}, ${arg.y.toFixed(2)}, ${arg.z.toFixed(2)})`;
  }
  if (arg instanceof THREE.Color) {
    return `Color(#${arg.getHexString()})`;
  }
  try {
    const json = JSON.stringify(arg);
    if (json) return json.length > 160 ? `${json.slice(0, 157)}...` : json;
  } catch {
    // Ignore circular references.
  }
  return Object.prototype.toString.call(arg);
}

function formatClockTime(): string {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

interface SandboxCleanupState {
  timeouts: Set<number>;
  intervals: Set<number>;
  rafs: Set<number>;
  windowListeners: Array<[string, EventListenerOrEventListenerObject, boolean | AddEventListenerOptions | undefined]>;
  documentListeners: Array<[string, EventListenerOrEventListenerObject, boolean | AddEventListenerOptions | undefined]>;
  blobUrls: string[];
}

function hasExternalImports(code: string): boolean {
  const importRegex = /^\s*import\s+[\s\S]*?\s+from\s+['"]([^'"]+)['"]/gm;
  let match: RegExpExecArray | null;
  while ((match = importRegex.exec(code)) !== null) {
    const specifier = match[1];
    if (specifier !== 'three' && specifier !== 'xrblocks') {
      return true;
    }
  }
  return false;
}

/**
 * Rewrites `import ... from 'three'` and `import ... from 'xrblocks'` into
 * local bindings while preserving line alignment as closely as possible.
 */
function transformInlineModuleCode(code: string): string {
  let transformed = code;

  // import * as THREE from 'three';
  transformed = transformed.replace(
    /^\s*import\s+\*\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)\s+from\s+['"]three['"]\s*;?/gm,
    (_, alias: string) => (alias === 'THREE' ? '' : `const ${alias} = THREE;`)
  );

  // import * as xb from 'xrblocks';
  transformed = transformed.replace(
    /^\s*import\s+\*\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)\s+from\s+['"]xrblocks['"]\s*;?/gm,
    (_, alias: string) => (alias === 'xb' ? '' : `const ${alias} = xb;`)
  );

  // import { a, b as c } from 'three' | 'xrblocks';
  transformed = transformed.replace(
    /^\s*import\s*\{([^}]+)\}\s*from\s*['"](three|xrblocks)['"]\s*;?/gm,
    (_, specifiers: string, pkg: string) => {
      const source = pkg === 'three' ? 'THREE' : 'xb';
      const mapped = specifiers
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => part.replace(/\s+as\s+/g, ': '))
        .join(', ');
      return `const { ${mapped} } = ${source};`;
    }
  );

  // import THREE from 'three'; / import xb from 'xrblocks';
  transformed = transformed.replace(
    /^\s*import\s+([A-Za-z_$][A-Za-z0-9_$]*)\s+from\s+['"](three|xrblocks)['"]\s*;?/gm,
    (_, alias: string, pkg: string) => {
      const source = pkg === 'three' ? 'THREE' : 'xb';
      return alias === source ? '' : `const ${alias} = ${source};`;
    }
  );

  // Strip side-effect-less export keywords if user code exports classes/consts.
  transformed = transformed
    .replace(/^\s*export\s+default\s+/gm, '')
    .replace(/^\s*export\s+(?=(?:async\s+)?(?:function|class|const|let|var)\b)/gm, '');

  return transformed;
}

function resolveSpecifierAgainstBase(specifier: string, baseUrl: string): string {
  if (
    specifier.startsWith('./') ||
    specifier.startsWith('../') ||
    specifier.startsWith('/')
  ) {
    return new URL(specifier, baseUrl).href;
  }
  return specifier;
}

function hasRenderableMesh(object: THREE.Object3D): boolean {
  if (
    (object as THREE.Mesh).isMesh ||
    (object as THREE.Points).isPoints ||
    (object as THREE.Line).isLine ||
    object instanceof xb.UICard ||
    object instanceof xb.ModelViewer
  ) {
    return true;
  }
  let found = false;
  object.traverse((child) => {
    if (child === object) return;
    if (
      (child as THREE.Mesh).isMesh ||
      (child as THREE.Points).isPoints ||
      (child as THREE.Line).isLine ||
      child instanceof xb.UICard ||
      child instanceof xb.ModelViewer
    ) {
      found = true;
    }
  });
  return found;
}

function getSceneIconKind(object: THREE.Object3D): SceneIconKind | null {
  if ((object as THREE.DirectionalLight).isDirectionalLight) {
    return 'directional-light';
  }
  if ((object as THREE.PointLight).isPointLight) {
    return 'point-light';
  }
  if ((object as THREE.SpotLight).isSpotLight) {
    return 'spot-light';
  }
  if ((object as THREE.HemisphereLight).isHemisphereLight) {
    return 'hemisphere-light';
  }
  if ((object as THREE.Camera).isCamera) {
    return 'camera';
  }
  if ((object as THREE.Light).isLight) {
    return null;
  }
  if (!hasRenderableMesh(object)) {
    return 'empty';
  }
  return null;
}

function isEditableSceneObject(object: THREE.Object3D): boolean {
  if ((object as {isXRScript?: boolean}).isXRScript) {
    return object instanceof xb.UICard || object instanceof xb.ModelViewer;
  }
  if ((object as THREE.AmbientLight).isAmbientLight) {
    return Boolean(object.name);
  }
  if ((object as THREE.Light).isLight || (object as THREE.Camera).isCamera) {
    return true;
  }
  if (hasRenderableMesh(object)) {
    return true;
  }
  // Model-less transform node (Group or Object3D with non-zero transform or explicit name)
  if (
    object.name ||
    object.position.lengthSq() > 1e-6 ||
    object.children.length === 0
  ) {
    return true;
  }
  return false;
}

function disableRuntimeHooksOnScript(script: xb.Script): void {
  const proto = xb.Script.prototype as unknown as Record<string, unknown>;
  const target = script as unknown as Record<string, unknown>;
  for (const hook of RUNTIME_HOOKS) {
    if (typeof proto[hook] === 'function') {
      target[hook] = proto[hook];
    }
  }
}

function suppressCardInnerControlsForEdit(card: xb.UICard): void {
  card.traverse((child) => {
    if (child === card) return;
    if (
      child instanceof xb.UIButton ||
      child instanceof xb.UISlider ||
      child instanceof xb.UIToggle ||
      child instanceof xb.UITextInput ||
      child instanceof xb.UIDropdown ||
      child instanceof xb.UIScrollView
    ) {
      child.xb = {...child.xb, pointerEvents: 'none'};
    }
  });
  // CRITICAL: disable `edge` BEFORE disabling `manipulation`, because UICard
  // throws if `manipulation` is turned off while `edge` is still enabled!
  card.edge = false;
  card.manipulation = false;
}

function configureObjectForEditMode(object: THREE.Object3D): void {
  try {
    if (object instanceof xb.UICard) {
      suppressCardInnerControlsForEdit(object);
      return;
    }
    if (object.xb?.manipulation) {
      object.xb = {...object.xb, manipulation: false};
    }
  } catch (err) {
    console.warn('Edit mode configuration skipped for object:', object.name, err);
  }
}

export class AppSandbox {
  readonly appContainer = new THREE.Group();
  private cleanupState: SandboxCleanupState | null = null;
  private runCounter = 0;
  private paused = false;
  private lastAddedRoots: THREE.Object3D[] = [];
  private consoleEntries: SandboxConsoleEntry[] = [];
  private consoleSeq = 1;
  private readonly consoleListeners = new Set<
    (entries: SandboxConsoleEntry[]) => void
  >();

  constructor() {
    this.appContainer.name = 'XRStudioSandboxedAppRoot';
  }

  get isPaused(): boolean {
    return this.paused;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  getConsoleEntries(): SandboxConsoleEntry[] {
    return this.consoleEntries.slice();
  }

  clearConsole(): void {
    this.consoleEntries = [];
    this.emitConsoleUpdate();
  }

  subscribeConsole(
    listener: (entries: SandboxConsoleEntry[]) => void
  ): () => void {
    this.consoleListeners.add(listener);
    return () => this.consoleListeners.delete(listener);
  }

  pushConsole(level: SandboxConsoleLevel, args: unknown[]): void {
    const raw = args.map(formatConsoleArg).join(' ').replace(/[^\x20-\x7E\n]/g, ' ');
    const text = raw.trim() || '(empty)';
    this.consoleEntries.push({
      id: this.consoleSeq++,
      level,
      text: text.length > 320 ? `${text.slice(0, 317)}...` : text,
      time: formatClockTime(),
    });
    if (this.consoleEntries.length > 120) {
      this.consoleEntries.splice(0, this.consoleEntries.length - 120);
    }
    this.emitConsoleUpdate();
  }

  private emitConsoleUpdate(): void {
    const snap = this.consoleEntries.slice();
    for (const listener of this.consoleListeners) {
      listener(snap);
    }
  }

  /**
   * Collects the live editable entity hierarchy from the currently running
   * sandboxed scene (used when pausing Play Mode so the user can inspect and
   * tweak live objects in real time without disabling runtime scripts).
   */
  collectLiveEntities(): EditableEntity[] {
    const roots =
      this.lastAddedRoots.length > 0
        ? this.lastAddedRoots.filter((o) => o.parent !== null)
        : [...this.appContainer.children];
    return this.collectEntitiesFromRoots(roots, false);
  }

  async dispose(): Promise<void> {
    const state = this.cleanupState;
    this.cleanupState = null;

    if (state) {
      for (const id of state.timeouts) window.clearTimeout(id);
      for (const id of state.intervals) window.clearInterval(id);
      for (const id of state.rafs) window.cancelAnimationFrame(id);
      for (const [type, listener, opts] of state.windowListeners) {
        window.removeEventListener(type, listener, opts);
      }
      for (const [type, listener, opts] of state.documentListeners) {
        document.removeEventListener(type, listener, opts);
      }
      for (const url of state.blobUrls) {
        URL.revokeObjectURL(url);
      }
    }

    // Restore AR passthrough if app toggled VR transition.
    xb.core.transition?.toAR();
    if (xb.core.options) {
      xb.core.options.reticles.projectOnDepthMesh = false;
    }

    xb.disposeObjectChildren(this.appContainer);
    if (xb.core.lifecycle === 'running') {
      await xb.core.scriptsManager.syncScriptsWithScene(xb.core.scene);
    }
  }

  async run(
    code: string,
    {mode, baseUrl}: {mode: EditorMode; baseUrl: string}
  ): Promise<SandboxRunResult> {
    await this.dispose();
    this.paused = false;
    this.lastAddedRoots = [];
    if (mode === 'play') {
      this.consoleEntries = [];
      this.emitConsoleUpdate();
    }

    const runId = ++this.runCounter;
    const warnings: string[] = [];
    const addedObjects: THREE.Object3D[] = [];
    const addedScripts = new Set<xb.Script>();
    const domReadyCallbacks: Array<() => void> = [];
    const initPromises: Promise<void>[] = [];
    let usedVRTransition = false;

    const cleanup: SandboxCleanupState = {
      timeouts: new Set<number>(),
      intervals: new Set<number>(),
      rafs: new Set<number>(),
      windowListeners: [],
      documentListeners: [],
      blobUrls: [],
    };
    this.cleanupState = cleanup;

    // Wrap Core transition so we know if the app calls toVR() at startup
    const realTransition = xb.core.transition;
    const transitionProxy = realTransition
      ? new Proxy(realTransition, {
          get(target, prop, receiver) {
            if (prop === 'toVR') {
              return (...args: Parameters<typeof realTransition.toVR>) => {
                usedVRTransition = true;
                return target.toVR(...args);
              };
            }
            const val = Reflect.get(target, prop, receiver);
            return typeof val === 'function' ? val.bind(target) : val;
          },
        })
      : undefined;

    const coreProxy = new Proxy(xb.core, {
      get(target, prop, receiver) {
        if (prop === 'transition') return transitionProxy;
        const val = Reflect.get(target, prop, receiver);
        return typeof val === 'function' ? val.bind(target) : val;
      },
    });

    const sandboxedAdd = (...objects: THREE.Object3D[]) => {
      for (const obj of objects) {
        addedObjects.push(obj);
        if ((obj as {isXRScript?: boolean}).isXRScript) {
          const script = obj as xb.Script;
          addedScripts.add(script);
          if (mode === 'edit') {
            disableRuntimeHooksOnScript(script);
          }
        }
        this.appContainer.add(obj);
      }
    };

    const sandboxedInit = async (appOptions?: xb.Options) => {
      if (appOptions) {
        if (
          appOptions.reticles?.projectOnDepthMesh !== undefined &&
          xb.core.options
        ) {
          xb.core.options.reticles.projectOnDepthMesh =
            appOptions.reticles.projectOnDepthMesh;
        }
      }
      if (xb.core.lifecycle === 'running') {
        await xb.core.scriptsManager.syncScriptsWithScene(xb.core.scene);
      }
      if (mode === 'play') {
        for (const script of addedScripts) {
          if (xb.core.simulatorRunning) {
            try {
              script.onSimulatorStarted();
            } catch (err) {
              warnings.push(
                err instanceof Error ? err.message : String(err)
              );
            }
          }
          if (xb.core.renderer?.xr?.isPresenting) {
            try {
              const session = xb.core.renderer?.xr?.getSession?.();
              if (session) script.onXRSessionStarted(session);
            } catch (err) {
              warnings.push(
                err instanceof Error ? err.message : String(err)
              );
            }
          }
        }
      }
    };

    const sandboxedXB = new Proxy(xb, {
      get(target, prop, receiver) {
        if (prop === 'add') return sandboxedAdd;
        if (prop === 'init') return sandboxedInit;
        if (prop === 'core') return coreProxy;
        return Reflect.get(target, prop, receiver);
      },
    });

    const sandboxedDocument = new Proxy(document, {
      get(target, prop) {
        if (prop === 'addEventListener') {
          return (
            type: string,
            listener: EventListenerOrEventListenerObject,
            options?: boolean | AddEventListenerOptions
          ) => {
            if (type === 'DOMContentLoaded') {
              if (typeof listener === 'function') {
                domReadyCallbacks.push(() => listener(new Event('DOMContentLoaded')));
              } else {
                domReadyCallbacks.push(() =>
                  listener.handleEvent(new Event('DOMContentLoaded'))
                );
              }
              return;
            }
            cleanup.documentListeners.push([type, listener, options]);
            target.addEventListener(type, listener, options);
          };
        }
        const val = Reflect.get(target, prop, target);
        return typeof val === 'function' ? val.bind(target) : val;
      },
    });

    const sandboxedWindow = new Proxy(window, {
      get(target, prop) {
        if (prop === 'addEventListener') {
          return (
            type: string,
            listener: EventListenerOrEventListenerObject,
            options?: boolean | AddEventListenerOptions
          ) => {
            if (type === 'DOMContentLoaded') {
              if (typeof listener === 'function') {
                domReadyCallbacks.push(() => listener(new Event('DOMContentLoaded')));
              }
              return;
            }
            cleanup.windowListeners.push([type, listener, options]);
            target.addEventListener(type, listener, options);
          };
        }
        const val = Reflect.get(target, prop, target);
        return typeof val === 'function' ? val.bind(target) : val;
      },
    });

    const sandboxConsole = {
      log: (...args: unknown[]) => {
        console.log(...args);
        this.pushConsole('log', args);
      },
      info: (...args: unknown[]) => {
        console.info(...args);
        this.pushConsole('info', args);
      },
      warn: (...args: unknown[]) => {
        console.warn(...args);
        this.pushConsole('warn', args);
      },
      error: (...args: unknown[]) => {
        console.error(...args);
        this.pushConsole('error', args);
      },
      debug: (...args: unknown[]) => {
        console.debug(...args);
        this.pushConsole('log', args);
      },
      clear: () => {
        this.clearConsole();
      },
    };

    const sandboxSetTimeout = (
      cb: TimerHandler,
      delay?: number,
      ...args: unknown[]
    ): number => {
      if (mode === 'edit') {
        // Ignore background intervals/timeouts in frozen startup snapshot unless immediate 0ms layout
        if ((delay ?? 0) > 50) return -1;
      }
      const wrapped = () => {
        try {
          if (typeof cb === 'function') {
            cb(...args);
          }
        } catch (err) {
          this.pushConsole('error', [err]);
        }
      };
      const id = window.setTimeout(wrapped, delay);
      cleanup.timeouts.add(id);
      return id;
    };

    const sandboxSetInterval = (
      cb: TimerHandler,
      delay?: number,
      ...args: unknown[]
    ): number => {
      if (mode === 'edit') return -1;
      const wrapped = () => {
        if (this.paused) return;
        try {
          if (typeof cb === 'function') {
            cb(...args);
          }
        } catch (err) {
          this.pushConsole('error', [err]);
        }
      };
      const id = window.setInterval(wrapped, delay);
      cleanup.intervals.add(id);
      return id;
    };

    const sandboxRAF = (cb: FrameRequestCallback): number => {
      if (mode === 'edit') return -1;
      const wrapped: FrameRequestCallback = (ts) => {
        if (this.cleanupState !== cleanup) return;
        if (this.paused) {
          const nextId = window.requestAnimationFrame(wrapped);
          cleanup.rafs.add(nextId);
          return;
        }
        try {
          cb(ts);
        } catch (err) {
          this.pushConsole('error', [err]);
        }
      };
      const id = window.requestAnimationFrame(wrapped);
      cleanup.rafs.add(id);
      return id;
    };

    if (hasExternalImports(code)) {
      await this.executeWithExternalImports(
        code,
        baseUrl,
        runId,
        sandboxedXB,
        cleanup
      );
    } else {
      const body = transformInlineModuleCode(code);
      const AsyncFunction = Object.getPrototypeOf(async function () {})
        .constructor as new (
        ...args: string[]
      ) => (...values: unknown[]) => Promise<unknown>;

      const fn = new AsyncFunction(
        'THREE',
        'xb',
        'document',
        'window',
        'console',
        'setTimeout',
        'setInterval',
        'requestAnimationFrame',
        body
      );

      await fn(
        THREE,
        sandboxedXB,
        sandboxedDocument,
        sandboxedWindow,
        sandboxConsole,
        sandboxSetTimeout,
        sandboxSetInterval,
        sandboxRAF
      );
    }

    for (const cb of domReadyCallbacks) {
      cb();
    }

    // Ensure scripts added during top-level or DOMContentLoaded are synced and initialized
    if (xb.core.lifecycle === 'running') {
      await xb.core.scriptsManager.syncScriptsWithScene(xb.core.scene);
    }
    await Promise.allSettled(initPromises);

    this.lastAddedRoots = addedObjects.slice();

    // Also neutralize any nested child scripts created inside init() during Edit Mode,
    // or wrap Play Mode update/physicsStep hooks so Pause/Continue freezes them cleanly.
    if (mode === 'edit') {
      this.appContainer.traverse((obj) => {
        if ((obj as {isXRScript?: boolean}).isXRScript && !(obj instanceof xb.UICard)) {
          disableRuntimeHooksOnScript(obj as xb.Script);
        }
      });
    } else {
      const selfSandbox = this;
      this.appContainer.traverse((obj) => {
        if (!(obj as {isXRScript?: boolean}).isXRScript) return;
        if (obj instanceof xb.UICard) return;
        const script = obj as xb.Script & {__xbPauseWrapped?: boolean};
        if (script.__xbPauseWrapped) return;
        script.__xbPauseWrapped = true;
        const origUpdate = script.update.bind(script);
        script.update = () => {
          if (selfSandbox.paused) return;
          try {
            origUpdate();
          } catch (err) {
            selfSandbox.pushConsole('error', [err]);
          }
        };
        const origPhysics = script.physicsStep.bind(script);
        script.physicsStep = () => {
          if (selfSandbox.paused) return;
          try {
            origPhysics();
          } catch (err) {
            selfSandbox.pushConsole('error', [err]);
          }
        };
      });
    }

    const entities: EditableEntity[] =
      mode === 'edit'
        ? this.collectEntitiesFromRoots(addedObjects, true)
        : [];

    return {entities, warnings, usedVRTransition};
  }

  private collectEntitiesFromRoots(
    rootObjects: THREE.Object3D[],
    configureForEdit: boolean
  ): EditableEntity[] {
    const entities: EditableEntity[] = [];
    let entityIndex = 0;
    const seen = new Set<THREE.Object3D>();
    const entityById = new Map<string, EditableEntity>();

    const isScriptContainer = (obj: THREE.Object3D): boolean =>
      Boolean((obj as {isXRScript?: boolean}).isXRScript) &&
      !(obj instanceof xb.UICard) &&
      !(obj instanceof xb.ModelViewer);

    const isLeafComposite = (obj: THREE.Object3D): boolean =>
      obj instanceof xb.UICard || obj instanceof xb.ModelViewer;

    const registerHierarchyNode = (
      obj: THREE.Object3D,
      rootId: string | null,
      parentId: string | null,
      depth: number,
      hierarchyKey: string
    ): void => {
      if (seen.has(obj) || !isEditableSceneObject(obj)) return;
      seen.add(obj);
      if (configureForEdit) {
        configureObjectForEditMode(obj);
      }

      const id = `entity-${entityIndex}`;
      const resolvedRootId = rootId ?? id;
      const iconKind = getSceneIconKind(obj);
      const hasModel = iconKind === null;
      const defaultTypeLabel =
        obj instanceof xb.UICard
          ? `UICard #${entityIndex + 1}`
          : obj instanceof xb.ModelViewer
            ? `Model #${entityIndex + 1}`
            : (obj as THREE.DirectionalLight).isDirectionalLight
              ? `DirectionalLight #${entityIndex + 1}`
              : (obj as THREE.PointLight).isPointLight
                ? `PointLight #${entityIndex + 1}`
                : (obj as THREE.SpotLight).isSpotLight
                  ? `SpotLight #${entityIndex + 1}`
                  : (obj as THREE.HemisphereLight).isHemisphereLight
                    ? `HemisphereLight #${entityIndex + 1}`
                    : (obj as THREE.Camera).isCamera
                      ? `Camera #${entityIndex + 1}`
                      : (obj as THREE.Mesh).isMesh
                        ? `Mesh #${entityIndex + 1}`
                        : !hasModel
                          ? `Transform #${entityIndex + 1}`
                          : `Group #${entityIndex + 1}`;
      const label = obj.name || defaultTypeLabel;

      const entity: EditableEntity = {
        id,
        index: entityIndex,
        rootId: resolvedRootId,
        parentId,
        childrenIds: [],
        depth,
        hierarchyKey,
        label,
        identifier: null,
        object: obj,
        initialPose: {
          position: obj.position.clone(),
          rotation: obj.rotation.clone(),
          scale: obj.scale.clone(),
        },
        isCard: obj instanceof xb.UICard,
        hasModel,
        iconKind,
      };
      entityIndex++;
      entities.push(entity);
      entityById.set(id, entity);
      if (parentId) {
        entityById.get(parentId)?.childrenIds.push(id);
      }

      if (isLeafComposite(obj) || !hasModel) {
        return;
      }

      let childIdx = 0;
      for (const child of obj.children) {
        if (isScriptContainer(child)) {
          for (const scriptChild of child.children) {
            if (!isEditableSceneObject(scriptChild)) continue;
            registerHierarchyNode(
              scriptChild,
              resolvedRootId,
              id,
              depth + 1,
              `${hierarchyKey}.${childIdx++}`
            );
          }
        } else if (isEditableSceneObject(child)) {
          registerHierarchyNode(
            child,
            resolvedRootId,
            id,
            depth + 1,
            `${hierarchyKey}.${childIdx++}`
          );
        }
      }
    };

    const collectRoots = (container: THREE.Object3D, keyPrefix: string): void => {
      let rootCounter = 0;
      for (const child of container.children) {
        if (isScriptContainer(child)) {
          collectRoots(child, `${keyPrefix}${rootCounter++}-`);
        } else if (isEditableSceneObject(child)) {
          registerHierarchyNode(
            child,
            null,
            null,
            0,
            `${keyPrefix}${rootCounter++}`
          );
        }
      }
    };

    let topCounter = 0;
    for (const topObj of rootObjects) {
      if (isScriptContainer(topObj)) {
        collectRoots(topObj, `${topCounter++}-`);
      } else if (isEditableSceneObject(topObj)) {
        registerHierarchyNode(topObj, null, null, 0, `${topCounter++}`);
      }
    }

    return entities;
  }

  private async executeWithExternalImports(
    code: string,
    baseUrl: string,
    runId: number,
    sandboxedXB: typeof xb,
    cleanup: SandboxCleanupState
  ): Promise<void> {
    const globalStore = window as unknown as Record<string, unknown>;
    const bridgeKey = `__xbStudioBridge_${runId}`;
    const readyQueue: Array<() => void> = [];
    globalStore[bridgeKey] = {
      THREE,
      xb: sandboxedXB,
      onReady: (cb: () => void) => {
        if (typeof cb === 'function') readyQueue.push(cb);
      },
    };

    const threeExportNames = Object.keys(THREE).filter((k) =>
      /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k)
    );
    const xbExportNames = Object.keys(xb).filter((k) =>
      /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k)
    );

    const threeShimBlob = new Blob(
      [
        `const mod = window['${bridgeKey}'].THREE;\nexport default mod;\n` +
          threeExportNames.map((n) => `export const ${n} = mod.${n};`).join('\n'),
      ],
      {type: 'text/javascript'}
    );
    const xbShimBlob = new Blob(
      [
        `const mod = window['${bridgeKey}'].xb;\nexport default mod;\n` +
          xbExportNames.map((n) => `export const ${n} = mod.${n};`).join('\n'),
      ],
      {type: 'text/javascript'}
    );

    const threeShimUrl = URL.createObjectURL(threeShimBlob);
    const xbShimUrl = URL.createObjectURL(xbShimBlob);
    cleanup.blobUrls.push(threeShimUrl, xbShimUrl);

    const rewritten = code
      .replace(
        /(\bfrom\s*['"])([^'"]+)(['"])/g,
        (_, prefix: string, spec: string, suffix: string) => {
          if (spec === 'three') return `${prefix}${threeShimUrl}${suffix}`;
          if (spec === 'xrblocks') return `${prefix}${xbShimUrl}${suffix}`;
          return `${prefix}${resolveSpecifierAgainstBase(spec, baseUrl)}${suffix}`;
        }
      )
      .replace(
        /\b(?:document|window)\.addEventListener\s*\(\s*['"]DOMContentLoaded['"]\s*,/g,
        `window['${bridgeKey}'].onReady(`
      );

    const mainBlob = new Blob([rewritten], {type: 'text/javascript'});
    const mainUrl = URL.createObjectURL(mainBlob);
    cleanup.blobUrls.push(mainUrl);

    try {
      await import(/* @vite-ignore */ mainUrl);
      for (const cb of readyQueue) cb();
    } finally {
      delete globalStore[bridgeKey];
    }
  }
}
