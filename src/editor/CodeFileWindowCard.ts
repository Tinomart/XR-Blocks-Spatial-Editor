import * as THREE from 'three';
import * as xb from 'xrblocks';

import {StudioSlider} from './PropertiesWindowCard';
import {STUDIO_COLORS, STUDIO_METRICS} from './StudioTheme';
import {StudioButton, StudioWindowCard} from './StudioWindow';
import {SyntaxCodeView} from './SyntaxCodeView';
import {placeWindowNearAnchor} from './WindowPlacement';

export interface CodeFileWindowCallbacks {
  onSaveFile: (fileId: string, nextCode: string) => void;
  onCodeFontSizeChange?: (fontSizePx: number) => void;
  onClose: () => void;
}

/**
 * Dedicated standalone JS/code file editor window (`CodeFileWindowCard`).
 *
 * Opened directly when clicking a code file in `FileManagerWindowCard`.
 * Contains strictly the syntax-highlighted editor, autocomplete strip, and
 * Save/Close controls — without any main workspace Play/URL/New/Files/Agent
 * toolbar clutter.
 */
export class CodeFileWindowCard extends StudioWindowCard {
  private readonly codeView: SyntaxCodeView;
  private readonly codeFontSlider: StudioSlider;
  private readonly codeFontValueText: xb.UIText;
  private readonly suggestionButtons: StudioButton[];
  private readonly callbacks: CodeFileWindowCallbacks;

  private activeFileId: string | null = null;
  private activeFileName = '';
  private dirty = false;
  private currentSuggestions: string[] = [];

  constructor(callbacks: CodeFileWindowCallbacks) {
    let selfRef: CodeFileWindowCard | null = null;

    const saveBtn = new StudioButton({
      label: 'Save',
      icon: 'save',
      variant: 'primary',
      compact: true,
      onClick: () => selfRef?.saveCurrentFile(),
    });

    const suggestionButtons: StudioButton[] = [];
    for (let i = 0; i < 4; i++) {
      const idx = i;
      const btn = new StudioButton({
        label: ' ',
        ariaLabel: `Code suggestion ${idx + 1}`,
        variant: 'secondary',
        compact: true,
        fontSize: 12,
        visible: false,
        style: {display: 'none', flexShrink: 0},
        onClick: () => {
          const item = selfRef?.currentSuggestions[idx];
          if (item) selfRef?.codeView.acceptSuggestion(item);
        },
      });
      suggestionButtons.push(btn);
    }

    const suggestionsRow = new xb.UIPanel({
      style: {
        width: '100%',
        height: 30,
        minHeight: 30,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingLeft: 4,
        paddingRight: 4,
        borderRadius: STUDIO_METRICS.sectionRadius,
        backgroundColor: STUDIO_COLORS.subSurface,
        flexShrink: 0,
        overflow: 'hidden',
      },
      children: suggestionButtons,
    });

    const codeView = new SyntaxCodeView({
      onDirty: () => {
        if (selfRef && !selfRef.dirty) {
          selfRef.dirty = true;
          selfRef.setWindowSubtitle(`${selfRef.activeFileName} (unsaved)`);
        }
      },
      onSuggestionsChange: (items) => {
        selfRef?.rebuildSuggestions(items);
      },
    });

    const codeFontLabel = new xb.UIText({
      text: 'Text Size',
      pointerEvents: 'none',
      style: {
        fontSize: 12,
        color: STUDIO_COLORS.mutedText,
        whiteSpace: 'nowrap',
        flexShrink: 0,
      },
    });
    codeFontLabel.xb = {pointerEvents: 'none'};

    const codeFontValueText = new xb.UIText({
      text: '18px',
      pointerEvents: 'none',
      style: {
        width: 34,
        fontSize: 12,
        color: STUDIO_COLORS.secondaryText,
        whiteSpace: 'nowrap',
        flexShrink: 0,
      },
    });
    codeFontValueText.xb = {pointerEvents: 'none'};

    const codeFontSlider = new StudioSlider({
      ariaLabel: 'Code file text size',
      min: 11,
      max: 28,
      step: 1,
      value: 18,
      style: {
        width: 110,
        height: 28,
        minHeight: 28,
      },
      onLiveInput: (val) => {
        const px = Math.round(val);
        codeFontValueText.text = `${px}px`;
        codeView.setFontSize(px);
      },
      onCommit: (val) => {
        const px = Math.round(val);
        codeFontValueText.text = `${px}px`;
        codeView.setFontSize(px);
        callbacks.onCodeFontSizeChange?.(px);
      },
    });

    const editorTopBar = new xb.UIPanel({
      style: {
        width: '100%',
        height: 28,
        minHeight: 28,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'flex-end',
        gap: 6,
        paddingLeft: 4,
        paddingRight: 4,
        flexShrink: 0,
      },
      children: [codeFontLabel, codeFontSlider, codeFontValueText],
    });

    super({
      name: 'CodeFileWindowCard',
      icon: 'code',
      title: 'Code File',
      subtitle: 'Standalone JS editor',
      size: {width: 0.72, height: 0.62},
      visible: false,
      closable: true,
      onClose: () => {
        codeView.blur();
        callbacks.onClose();
      },
      closeAriaLabel: 'Close code file window',
      headerActions: [saveBtn],
      body: [editorTopBar, codeView, suggestionsRow],
      footerText: 'Tap to type, hold & drag to scroll or select. Tap Save to apply.',
    });

    this.callbacks = callbacks;
    this.codeView = codeView;
    this.codeFontSlider = codeFontSlider;
    this.codeFontValueText = codeFontValueText;
    this.suggestionButtons = suggestionButtons;
    selfRef = this;

    this.position.set(0.06, 1.38, -0.94);
    this.rotation.y = -0.05;
  }

  setCodeFontSize(px: number): void {
    const rounded = Math.round(px);
    this.codeView.setFontSize(rounded);
    this.codeFontSlider.syncExternalValue(rounded);
    this.codeFontValueText.text = `${this.codeView.getFontSize()}px`;
  }

  get isCodeFocused(): boolean {
    return this.visible && this.codeView.isFocused;
  }

  get currentFileId(): string | null {
    return this.activeFileId;
  }

  openFile(
    fileId: string,
    fileName: string,
    content: string,
    anchorCard?: THREE.Object3D | null,
    anchorWorldPoint?: THREE.Vector3 | null
  ): void {
    this.activeFileId = fileId;
    this.activeFileName = fileName;
    this.dirty = false;
    this.setWindowTitle(fileName);
    this.setWindowSubtitle('Standalone JS editor');
    this.codeView.setCode(content, false);
    this.setStatus(`Opened ${fileName}.`);
    if (anchorCard) {
      placeWindowNearAnchor(this, anchorCard, {
        side: 'right',
        gapM: 0.06,
        forwardPopM: 0.06,
        anchorWorldPoint,
      });
    }
    this.visible = true;
  }

  syncExternalContent(fileId: string, content: string): void {
    if (!this.visible || this.activeFileId !== fileId) return;
    this.codeView.setCode(content, true);
    this.dirty = false;
    this.setWindowSubtitle('Standalone JS editor');
  }

  private saveCurrentFile(): void {
    if (!this.activeFileId) return;
    const nextCode = this.codeView.getCode();
    this.dirty = false;
    this.setWindowSubtitle('Saved');
    this.callbacks.onSaveFile(this.activeFileId, nextCode);
    this.setStatus(`Saved ${this.activeFileName}.`);
  }

  private rebuildSuggestions(items: string[]): void {
    const prev = this.currentSuggestions;
    this.currentSuggestions = items;

    for (let i = 0; i < this.suggestionButtons.length; i++) {
      const btn = this.suggestionButtons[i];
      const item = items[i];
      const prevItem = prev[i];
      if (item === prevItem) continue;
      if (item) {
        btn.setLabel(item);
        if (!prevItem) {
          btn.visible = true;
          btn.style.display = 'flex';
        }
      } else {
        btn.visible = false;
        btn.style.display = 'none';
      }
    }
  }

  get renderOverlayGroup(): THREE.Group {
    return this.codeView.renderOverlayGroup;
  }

  syncOverlayTransform(): void {
    this.codeView.syncOverlayTransform();
  }

  close(): void {
    this.codeView.blur();
    super.close();
  }

  dispose(): void {
    this.codeView.dispose();
  }
}
