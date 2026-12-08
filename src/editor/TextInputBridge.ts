import * as THREE from 'three';
import * as xb from 'xrblocks';

import {STUDIO_COLORS, STUDIO_METRICS} from './StudioTheme';

export interface TextInputTarget {
  readonly multiline: boolean;
  readonly label?: string;
  readonly ownerCard: THREE.Object3D | null;
  getText(): string;
  getSelection(): {start: number; end: number};
  applyExternalText(text: string, selStart: number, selEnd: number): void;
  insertText(text: string): void;
  handleSpecialKey(
    key: string,
    modifiers?: {shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean}
  ): boolean;
  onBridgeBlur(): void;
}

export interface TextBridgeListener {
  onActiveTargetChanged?: (target: TextInputTarget | null) => void;
  onPhysicalKeyboardUsed?: () => void;
}

/**
 * Unified text-input router shared across the Code Editor, Properties Window,
 * and Files URL field.
 */
const MODIFIER_ONLY_KEYS = new Set([
  'Shift',
  'Control',
  'Alt',
  'AltGraph',
  'Meta',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'Fn',
  'FnLock',
  'ContextMenu',
  'OS',
  'Super',
  'Hyper',
]);

const SPECIAL_EDIT_KEYS = new Set([
  'Backspace',
  'Delete',
  'Enter',
  'Tab',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'PageUp',
  'PageDown',
]);

interface QueuedKeyEvent {
  kind: 'key';
  key: string;
  code: string;
  keyCode: number;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  altGraph: boolean;
}

interface QueuedPasteEvent {
  kind: 'paste';
  text: string;
}

interface QueuedRemoteTextEvent {
  kind: 'remote-text';
  text: string;
}

interface QueuedRemoteKeyEvent {
  kind: 'remote-key';
  key: string;
  modifiers?: {shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean};
}

type QueuedInputEvent =
  | QueuedKeyEvent
  | QueuedPasteEvent
  | QueuedRemoteTextEvent
  | QueuedRemoteKeyEvent;

const CODE_TO_KEY_FALLBACK: Record<string, readonly [string, string]> = {
  Space: [' ', ' '],
  Minus: ['-', '_'],
  Equal: ['=', '+'],
  BracketLeft: ['[', '{'],
  BracketRight: [']', '}'],
  Backslash: ['\\', '|'],
  Semicolon: [';', ':'],
  Quote: ["'", '"'],
  Backquote: ['`', '~'],
  Comma: [',', '<'],
  Period: ['.', '>'],
  Slash: ['/', '?'],
  Digit0: ['0', ')'],
  Digit1: ['1', '!'],
  Digit2: ['2', '@'],
  Digit3: ['3', '#'],
  Digit4: ['4', '$'],
  Digit5: ['5', '%'],
  Digit6: ['6', '^'],
  Digit7: ['7', '&'],
  Digit8: ['8', '*'],
  Digit9: ['9', '('],
};

function resolveFallbackKeyFromCode(
  code: string,
  shiftKey: boolean
): string | null {
  if (!code) return null;
  if (SPECIAL_EDIT_KEYS.has(code) || code === 'Escape') return code;
  if (code.length === 4 && code.startsWith('Key')) {
    const letter = code[3];
    return shiftKey ? letter.toUpperCase() : letter.toLowerCase();
  }
  const mapped = CODE_TO_KEY_FALLBACK[code];
  if (mapped) return shiftKey ? mapped[1] : mapped[0];
  return null;
}

function isAltGrOrOptionFromSnapshot(ev: QueuedKeyEvent): boolean {
  if (ev.altGraph || (ev.ctrlKey && ev.altKey)) return true;
  if (
    ev.altKey &&
    !ev.ctrlKey &&
    !ev.metaKey &&
    ev.key.length === 1 &&
    !/^[a-zA-Z0-9]$/.test(ev.key)
  ) {
    return true;
  }
  return false;
}

/**
 * Zero-DOM-textarea, rAF-coalesced text-input router shared across the Code
 * Editor, Properties Window, Settings, and Files URL field.
 *
 * Design for high-FPS Bluetooth keyboard typing on Android XR / WebXR:
 * 1. NEVER focuses a hidden DOM `<textarea>` or `<input>` during WebXR (avoids
 *    Android `InputMethodManager` / `ImeAdapter` Binder IPC 5 FPS stalls).
 * 2. Focuses the non-editable WebGL `<canvas>` (`tabIndex = -1`) so Android
 *    Chrome routes hardware `KeyEvent`s directly without DOM fallback bubbling
 *    or activating the software IME.
 * 3. `keydown` listener does O(1) work ONLY (queues a plain snapshot and
 *    returns immediately), `keyup` is registered `{capture: true, passive: true}`
 *    with NO `preventDefault()`, and `keypress` is omitted (cancelled by
 *    `keydown.preventDefault()`).
 * 4. `flushQueuedEvents()` drains the queue ONCE per WebXR animation frame and
 *    coalesces consecutive printable characters into a single `insertText()` call.
 */
class TextInputBridgeImpl {
  private activeTarget: TextInputTarget | null = null;
  private listener: TextBridgeListener = {};
  private canvasGuardElement: HTMLElement | null = null;
  private lastProcessedKeyEvent: Event | null = null;
  private hardwareKeyboardNotified = false;
  private lastHardwareKeyMs = 0;
  private xrPresenting = false;
  private readonly eventQueue: QueuedInputEvent[] = [];

  private readonly onWindowKeyDown = (e: KeyboardEvent): void => {
    if (!this.activeTarget) return;
    this.lastProcessedKeyEvent = e;
    this.enqueueKeyboardEvent(e, !this.xrPresenting);
  };

  constructor() {
    this.bindKeyDownListener(false);

    // Passive capture listener on keyup: prevents XR Blocks / Simulator from
    // seeing key releases while typing WITHOUT forcing Chromium's input router
    // to synchronously block waiting for preventDefault() on every key release.
    window.addEventListener(
      'keyup',
      (e: KeyboardEvent) => {
        if (!this.activeTarget) return;
        e.stopPropagation();
        e.stopImmediatePropagation();
      },
      {capture: true, passive: true}
    );

    window.addEventListener(
      'paste',
      (e: ClipboardEvent) => {
        if (!this.activeTarget) return;
        const text = e.clipboardData?.getData('text/plain');
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        if (text) {
          this.lastHardwareKeyMs = performance.now();
          this.eventQueue.push({
            kind: 'paste',
            text: text.replace(/\r\n?/g, '\n'),
          });
        }
      },
      true
    );
  }

  private bindKeyDownListener(passive: boolean): void {
    window.removeEventListener('keydown', this.onWindowKeyDown, true);
    window.addEventListener('keydown', this.onWindowKeyDown, {
      capture: true,
      passive,
    });
  }

  /**
   * In WebXR, switch `keydown` to `{capture: true, passive: true}` so
   * Chromium's compositor/input thread NEVER blocks waiting for a synchronous
   * main-thread `InputEventAck` on hardware Bluetooth key events.
   */
  setXRPresenting(presenting: boolean): void {
    if (this.xrPresenting === presenting) return;
    this.xrPresenting = presenting;
    this.bindKeyDownListener(presenting);
  }

  private notifyHardwareKeyUsed(): void {
    this.lastHardwareKeyMs = performance.now();
    if (this.hardwareKeyboardNotified) return;
    this.hardwareKeyboardNotified = true;
    this.listener.onPhysicalKeyboardUsed?.();
  }

  private enqueueKeyboardEvent(e: KeyboardEvent, allowPreventDefault: boolean): void {
    const rawKey = e.key;
    // Fast-path skip for pure modifier keys without blocking default behavior.
    if (MODIFIER_ONLY_KEYS.has(rawKey) || rawKey === 'Dead') {
      e.stopPropagation();
      e.stopImmediatePropagation();
      return;
    }

    if (allowPreventDefault) {
      e.preventDefault();
    }
    e.stopPropagation();
    e.stopImmediatePropagation();

    const altGraph =
      typeof e.getModifierState === 'function' &&
      e.getModifierState('AltGraph');

    this.lastHardwareKeyMs = performance.now();
    this.eventQueue.push({
      kind: 'key',
      key: rawKey,
      code: e.code || '',
      keyCode: e.keyCode || 0,
      shiftKey: e.shiftKey,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      altKey: e.altKey,
      altGraph,
    });
  }

  /**
   * Drains all queued hardware keyboard events ONCE per XR animation frame,
   * coalescing consecutive printable characters into a single `insertText` call.
   */
  flushQueuedEvents(): void {
    const queue = this.eventQueue;
    const len = queue.length;
    if (len === 0) return;

    // Copy length & drain safely even if a handler blurs or switches targets.
    let idx = 0;
    while (idx < queue.length) {
      const target = this.activeTarget;
      if (!target) {
        queue.length = 0;
        return;
      }

      const item = queue[idx];
      this.notifyHardwareKeyUsed();

      if (item.kind === 'paste') {
        idx++;
        target.insertText(item.text);
        continue;
      }

      if (item.kind === 'remote-text') {
        let batch = item.text;
        idx++;
        while (idx < queue.length && this.activeTarget === target) {
          const nextItem = queue[idx];
          if (nextItem.kind !== 'remote-text') break;
          batch += nextItem.text;
          idx++;
        }
        target.insertText(batch);
        continue;
      }

      if (item.kind === 'remote-key') {
        idx++;
        if (item.key === 'Escape') {
          this.blur();
          continue;
        }
        if (
          (item.modifiers?.ctrlKey || item.modifiers?.metaKey) &&
          item.key.toLowerCase() === 'a'
        ) {
          target.handleSpecialKey('SelectAll');
          continue;
        }
        target.handleSpecialKey(item.key, item.modifiers);
        continue;
      }

      // Attempt to coalesce consecutive plain printable characters into 1 batch
      const firstPrintable = this.extractPlainPrintableChar(item);
      if (firstPrintable !== null) {
        let batch = firstPrintable;
        idx++;
        while (idx < queue.length && this.activeTarget === target) {
          const nextItem = queue[idx];
          if (nextItem.kind !== 'key') break;
          const nextCh = this.extractPlainPrintableChar(nextItem);
          if (nextCh === null) break;
          batch += nextCh;
          idx++;
        }
        target.insertText(batch);
        continue;
      }

      idx++;
      this.processQueuedKeyEvent(item, target);
    }

    queue.length = 0;
  }

  private resolveKeyFromSnapshot(ev: QueuedKeyEvent): string | null {
    let key = ev.key;
    if (
      !key ||
      key === 'Unidentified' ||
      key === 'Process' ||
      ev.keyCode === 229
    ) {
      const fallback = resolveFallbackKeyFromCode(ev.code, ev.shiftKey);
      if (!fallback) return null;
      key = fallback;
    }
    return key;
  }

  private extractPlainPrintableChar(ev: QueuedKeyEvent): string | null {
    const key = this.resolveKeyFromSnapshot(ev);
    if (!key || key.length !== 1) return null;
    if (ev.metaKey) return null;
    const altGrOrOption = isAltGrOrOptionFromSnapshot(ev);
    if ((!ev.ctrlKey && !ev.altKey) || altGrOrOption) {
      return key;
    }
    return null;
  }

  private processQueuedKeyEvent(
    ev: QueuedKeyEvent,
    target: TextInputTarget
  ): void {
    const key = this.resolveKeyFromSnapshot(ev);
    if (!key || MODIFIER_ONLY_KEYS.has(key) || key === 'Dead') return;

    if (key === 'Escape') {
      this.blur();
      return;
    }

    const altGrOrOption = isAltGrOrOptionFromSnapshot(ev);
    const isShortcutMod = (ev.ctrlKey || ev.metaKey) && !altGrOrOption;

    if (isShortcutMod) {
      const lower = key.toLowerCase();
      if (lower === 'a') {
        target.handleSpecialKey('SelectAll');
        return;
      }
      if (lower === 'c' || lower === 'x') {
        const text = target.getText();
        const sel = target.getSelection();
        const a = Math.min(sel.start, sel.end);
        const b = Math.max(sel.start, sel.end);
        if (b > a) {
          const selected = text.slice(a, b);
          void navigator.clipboard?.writeText?.(selected).catch(() => {});
          if (lower === 'x') {
            target.handleSpecialKey('Backspace');
          }
        }
        return;
      }
      if (lower === 'v') {
        void navigator.clipboard
          ?.readText?.()
          .then((clip) => {
            if (clip && this.activeTarget === target) {
              target.insertText(clip.replace(/\r\n?/g, '\n'));
            }
          })
          .catch(() => {});
        return;
      }

      target.handleSpecialKey(key, {
        shiftKey: ev.shiftKey,
        ctrlKey: ev.ctrlKey,
        metaKey: ev.metaKey,
      });
      return;
    }

    if (SPECIAL_EDIT_KEYS.has(key)) {
      target.handleSpecialKey(key, {
        shiftKey: ev.shiftKey,
        ctrlKey: ev.ctrlKey,
        metaKey: ev.metaKey,
      });
      return;
    }

    target.handleSpecialKey(key, {
      shiftKey: ev.shiftKey,
      ctrlKey: ev.ctrlKey,
      metaKey: ev.metaKey,
    });
  }

  setListener(listener: TextBridgeListener): void {
    this.listener = listener;
  }

  attachCanvasGuard(): void {
    const dom = xb.core.renderer?.domElement;
    if (!dom || this.canvasGuardElement === dom) return;
    if (this.canvasGuardElement) {
      this.canvasGuardElement.removeEventListener(
        'pointerdown',
        this.guardEvent
      );
      this.canvasGuardElement.removeEventListener('mousedown', this.guardEvent);
    }
    this.canvasGuardElement = dom;
    dom.addEventListener('pointerdown', this.guardEvent);
    dom.addEventListener('mousedown', this.guardEvent);
  }

  private readonly guardEvent = (e: Event): void => {
    if (!this.activeTarget) return;
    e.preventDefault();
  };

  get currentTarget(): TextInputTarget | null {
    return this.activeTarget;
  }

  get isFocused(): boolean {
    return this.activeTarget !== null;
  }

  isHardwareTypingRecently(windowMs = 350): boolean {
    return (
      this.activeTarget !== null &&
      this.lastHardwareKeyMs > 0 &&
      performance.now() - this.lastHardwareKeyMs < windowMs
    );
  }

  focus(target: TextInputTarget): void {
    this.attachCanvasGuard();
    this.eventQueue.length = 0;
    if (this.activeTarget && this.activeTarget !== target) {
      const prev = this.activeTarget;
      this.activeTarget = null;
      prev.onBridgeBlur();
    }
    this.activeTarget = target;

    // Blur any accidentally focused DOM node so Android's InputMethodManager /
    // View focus hooks NEVER activate during WebXR typing.
    const activeEl = document.activeElement as HTMLElement | null;
    if (
      activeEl &&
      activeEl !== document.body &&
      typeof activeEl.blur === 'function'
    ) {
      activeEl.blur();
    }
    this.listener.onActiveTargetChanged?.(target);
  }

  blur(target?: TextInputTarget): void {
    if (!this.activeTarget) return;
    if (target && this.activeTarget !== target) return;
    this.eventQueue.length = 0;
    const prev = this.activeTarget;
    this.activeTarget = null;
    prev.onBridgeBlur();
    this.listener.onActiveTargetChanged?.(null);
  }

  syncDomFromTarget(): void {
    // No-op: zero-DOM bridge keeps no mirrored HTML textarea.
  }

  resetHardwareKeyboardNotice(): void {
    this.hardwareKeyboardNotified = false;
  }

  sendVirtualText(text: string): void {
    if (!this.activeTarget) return;
    this.activeTarget.insertText(text);
  }

  sendVirtualKey(key: string): void {
    if (!this.activeTarget) return;
    if (key === 'Escape') {
      this.blur();
      return;
    }
    this.activeTarget.handleSpecialKey(key);
  }

  sendRemoteText(text: string): void {
    if (!this.activeTarget || !text) return;
    this.lastHardwareKeyMs = performance.now();
    this.eventQueue.push({kind: 'remote-text', text});
  }

  sendRemoteKey(
    key: string,
    modifiers?: {shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean}
  ): void {
    if (!this.activeTarget) return;
    this.lastHardwareKeyMs = performance.now();
    this.eventQueue.push({kind: 'remote-key', key, modifiers});
  }

  applyRemoteReplace(text: string, selStart: number, selEnd: number): void {
    if (!this.activeTarget) return;
    this.notifyHardwareKeyUsed();
    this.activeTarget.applyExternalText(text, selStart, selEnd);
  }

  handleXRKeyDown(event: xb.KeyEvent): boolean {
    if (!this.activeTarget) return false;
    const ke = event as unknown as KeyboardEvent;
    if (ke === this.lastProcessedKeyEvent) {
      return true;
    }
    this.lastProcessedKeyEvent = ke;
    this.enqueueKeyboardEvent(ke, !this.xrPresenting);
    return true;
  }
}

export const textInputBridge = new TextInputBridgeImpl();

export interface SpatialFieldOptions {
  value?: string;
  placeholder?: string;
  ariaLabel: string;
  width?: number | `${number}%`;
  height?: number;
  flexGrow?: number;
  onChange?: (value: string) => void;
  onSubmit?: (value: string) => void;
  onBlur?: (value: string) => void;
  onSelectStart?: (event: xb.SelectEvent) => void;
}

/**
 * Native MSDF `UIText`-backed single-line spatial input field.
 *
 * Uses XR Blocks' native vector `UIText` instead of a stretched `UIImage`
 * canvas so characters NEVER stretch or compress regardless of field width
 * (narrow X/Y/Z inputs vs wide URL bars) or window scaling.
 */
export class SpatialField extends xb.UIPanel {
  private readonly textEl: xb.UIText;
  private readonly options: SpatialFieldOptions;
  private readonly targetImpl: TextInputTarget;

  private _value: string;
  private caret = 0;
  private selStart = 0;
  private selEnd = 0;
  private focused = false;
  private lastKnownWidthUnits = 160;
  private visualDirty = true;
  private lastVisualRefreshMs = 0;
  private lastRenderedText = '';
  private lastRenderedColor = '';
  private lastRenderedFocused: boolean | null = null;

  constructor(options: SpatialFieldOptions) {
    const height = options.height ?? 32;
    const textEl = new xb.UIText({
      text: options.value || options.placeholder || '',
      pointerEvents: 'none',
      style: {
        width: '100%',
        fontSize: STUDIO_METRICS.bodyFontSize,
        lineHeight: 1.15,
        color: options.value ? STUDIO_COLORS.text : STUDIO_COLORS.mutedText,
        whiteSpace: 'nowrap',
        overflow: 'hidden',
      },
    });

    super({
      style: {
        ...(options.flexGrow !== undefined
          ? {flexGrow: options.flexGrow, flexBasis: 0, minWidth: 0}
          : {width: options.width ?? '100%'}),
        height,
        minHeight: height,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'flex-start',
        paddingLeft: 10,
        paddingRight: 10,
        overflow: 'hidden',
        borderRadius: 10,
        backgroundColor: STUDIO_COLORS.inputBg,
        borderWidth: 1,
        borderColor: STUDIO_COLORS.border,
      },
      children: [textEl],
    });

    this.name = `SpatialField_${options.ariaLabel}`;
    this.xb = {manipulation: false};
    this.textEl = textEl;
    this.options = options;
    this._value = options.value ?? '';
    this.caret = this._value.length;
    this.selStart = this.caret;
    this.selEnd = this.caret;

    const selfRef = this;
    this.targetImpl = {
      multiline: false,
      label: options.ariaLabel,
      get ownerCard() {
        return findParentCard(selfRef);
      },
      getText: () => this._value,
      getSelection: () => ({start: this.selStart, end: this.selEnd}),
      applyExternalText: (text, s, e) => {
        const clean = text.replace(/\n/g, '');
        const changed = clean !== this._value;
        this._value = clean;
        this.selStart = THREE.MathUtils.clamp(s, 0, clean.length);
        this.selEnd = THREE.MathUtils.clamp(e, 0, clean.length);
        this.caret = this.selEnd;
        this.visualDirty = true;
        if (changed) this.options.onChange?.(this._value);
      },
      insertText: (text) => {
        const clean = text.replace(/\n/g, '');
        const min = Math.min(this.selStart, this.selEnd);
        const max = Math.max(this.selStart, this.selEnd);
        const next = this._value.slice(0, min) + clean + this._value.slice(max);
        const nextCaret = min + clean.length;
        this._value = next;
        this.selStart = nextCaret;
        this.selEnd = nextCaret;
        this.caret = nextCaret;
        this.visualDirty = true;
        this.options.onChange?.(this._value);
      },
      handleSpecialKey: (key, mod) => {
        const min = Math.min(this.selStart, this.selEnd);
        const max = Math.max(this.selStart, this.selEnd);
        const hasSel = min !== max;

        if (key === 'SelectAll') {
          this.selStart = 0;
          this.selEnd = this._value.length;
          this.caret = this.selEnd;
          this.visualDirty = true;
          return true;
        }
        if (key === 'Enter') {
          this.options.onSubmit?.(this._value);
          textInputBridge.blur(this.targetImpl);
          return true;
        }
        if (key === 'Backspace') {
          if (hasSel) {
            this._value = this._value.slice(0, min) + this._value.slice(max);
            this.selStart = this.selEnd = this.caret = min;
          } else if (min > 0) {
            this._value =
              this._value.slice(0, min - 1) + this._value.slice(min);
            this.selStart = this.selEnd = this.caret = min - 1;
          }
          this.visualDirty = true;
          this.options.onChange?.(this._value);
          return true;
        }
        if (key === 'Delete') {
          if (hasSel) {
            this._value = this._value.slice(0, min) + this._value.slice(max);
            this.selStart = this.selEnd = this.caret = min;
          } else if (max < this._value.length) {
            this._value =
              this._value.slice(0, max) + this._value.slice(max + 1);
            this.selStart = this.selEnd = this.caret = max;
          }
          this.visualDirty = true;
          this.options.onChange?.(this._value);
          return true;
        }
        if (key === 'ArrowLeft') {
          const next =
            hasSel && !mod?.shiftKey ? min : Math.max(0, this.caret - 1);
          this.caret = next;
          if (!mod?.shiftKey) this.selStart = next;
          this.selEnd = next;
          this.visualDirty = true;
          return true;
        }
        if (key === 'ArrowRight') {
          const next =
            hasSel && !mod?.shiftKey
              ? max
              : Math.min(this._value.length, this.caret + 1);
          this.caret = next;
          if (!mod?.shiftKey) this.selStart = next;
          this.selEnd = next;
          this.visualDirty = true;
          return true;
        }
        if (key === 'Home') {
          this.caret = 0;
          if (!mod?.shiftKey) this.selStart = 0;
          this.selEnd = 0;
          this.visualDirty = true;
          return true;
        }
        if (key === 'End') {
          this.caret = this._value.length;
          if (!mod?.shiftKey) this.selStart = this.caret;
          this.selEnd = this.caret;
          this.visualDirty = true;
          return true;
        }
        return false;
      },
      onBridgeBlur: () => {
        this.focused = false;
        this.visualDirty = true;
        this.options.onBlur?.(this._value);
      },
    };

    this.refreshVisual();
  }

  get value(): string {
    return this._value;
  }

  set value(next: string) {
    const clean = next.replace(/\r?\n/g, '');
    if (clean === this._value) return;
    this._value = clean;
    this.caret = Math.min(this.caret, clean.length);
    this.selStart = this.caret;
    this.selEnd = this.caret;
    this.visualDirty = true;
    this.refreshVisual();
  }

  focusAndSelectAll(): void {
    this.focused = true;
    this.selStart = 0;
    this.selEnd = this._value.length;
    this.caret = this._value.length;
    textInputBridge.focus(this.targetImpl);
    this.visualDirty = true;
    this.refreshVisual();
  }

  onObjectSelectStart(event: xb.SelectEvent): void {
    this.options.onSelectStart?.(event);
    event.stopPropagation();
    const wasFocused = this.focused;
    this.focused = true;

    if (wasFocused) {
      this.selStart = this._value.length;
      this.selEnd = this._value.length;
      this.caret = this._value.length;
    } else {
      // First click selects all for quick numeric/URL replacement
      this.selStart = 0;
      this.selEnd = this._value.length;
      this.caret = this._value.length;
    }

    textInputBridge.focus(this.targetImpl);
    this.visualDirty = true;
    this.refreshVisual();
  }

  update(): void {
    super.update();
    const pres = xb.getUIPresentationObject(this) as
      | {size?: {peek?: () => [number, number] | undefined}}
      | undefined;
    const layoutSize = pres?.size?.peek?.();
    if (layoutSize && Number.isFinite(layoutSize[0]) && layoutSize[0] > 20) {
      if (Math.abs(layoutSize[0] - this.lastKnownWidthUnits) > 8) {
        this.lastKnownWidthUnits = layoutSize[0];
        this.visualDirty = true;
      }
    }
    if (this.visualDirty) {
      const now = performance.now();
      // Leading-edge 33ms (~30Hz) UIKit text refresh cap during sustained rapid
      // key repeat: first keystroke renders immediately (0ms delay), while held
      // keys never thrash Yoga layout + MSDF glyph rebuilds at 72/90Hz.
      if (
        !this.focused ||
        !textInputBridge.isHardwareTypingRecently(150) ||
        now - this.lastVisualRefreshMs >= 33
      ) {
        this.lastVisualRefreshMs = now;
        this.refreshVisual();
      }
    }
  }

  private refreshVisual(): void {
    this.visualDirty = false;
    const maxChars = Math.max(
      6,
      Math.floor((this.lastKnownWidthUnits - 22) / 8.2)
    );
    const hasSelection = this.focused && this.selStart !== this.selEnd;

    if (this.lastRenderedFocused !== this.focused) {
      this.lastRenderedFocused = this.focused;
      this.style.backgroundColor = this.focused
        ? STUDIO_COLORS.inputFocusBg
        : STUDIO_COLORS.inputBg;
      this.style.borderColor = this.focused
        ? STUDIO_COLORS.borderStrong
        : STUDIO_COLORS.border;
    }

    let nextText = '';
    let nextColor: string = STUDIO_COLORS.text;

    if (!this.focused && this._value.length === 0) {
      nextText = (this.options.placeholder ?? '').slice(0, maxChars);
      nextColor = STUDIO_COLORS.mutedText;
    } else {
      nextColor = hasSelection ? '#ffffff' : STUDIO_COLORS.text;
      if (!this.focused) {
        nextText =
          this._value.length > maxChars
            ? this._value.slice(0, maxChars)
            : this._value;
      } else {
        const withCaret = `${this._value.slice(0, this.caret)}|${this._value.slice(this.caret)}`;
        if (withCaret.length <= maxChars) {
          nextText = withCaret;
        } else {
          const half = Math.floor(maxChars * 0.65);
          const start = THREE.MathUtils.clamp(
            this.caret - half,
            0,
            Math.max(0, withCaret.length - maxChars)
          );
          nextText = withCaret.slice(start, start + maxChars);
        }
      }
    }

    if (nextColor !== this.lastRenderedColor) {
      this.lastRenderedColor = nextColor;
      this.textEl.style.color = nextColor;
    }
    if (nextText !== this.lastRenderedText) {
      this.lastRenderedText = nextText;
      this.textEl.text = nextText;
    }
  }

  dispose(): void {
    textInputBridge.blur(this.targetImpl);
  }
}

function findParentCard(obj: THREE.Object3D): THREE.Object3D | null {
  let cursor: THREE.Object3D | null = obj;
  while (cursor) {
    if (cursor instanceof xb.UICard) return cursor;
    cursor = cursor.parent;
  }
  return null;
}
