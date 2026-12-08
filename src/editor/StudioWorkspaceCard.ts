import type * as THREE from 'three';
import * as xb from 'xrblocks';

import {
  BLUEPRINT_TEMPLATES,
  BUILTIN_URL_APPS,
} from '../templates/starterApps';
import type {EditorMode} from '../types';
import {StudioSlider} from './PropertiesWindowCard';
import {STUDIO_COLORS, STUDIO_METRICS} from './StudioTheme';
import {StudioButton, StudioWindowCard} from './StudioWindow';
import {SyntaxCodeView} from './SyntaxCodeView';
import {SpatialField} from './TextInputBridge';

export interface StudioWorkspaceCallbacks {
  onPlay: (code: string) => void;
  onApplyCode: (code: string) => void;
  onLoadUrl: (url: string) => void;
  onCreateFromBlueprint: (blueprintId: string) => void;
  onSaveLocal: (code: string) => void;
  onReload: () => void;
  onToggleFileManager: () => void;
  onToggleGitHub: () => void;
  onTogglePhoneLink: (triggerButton: StudioButton) => void;
  onExportZip: () => void;
  onToggleSettings: () => void;
  onExitXR: () => void;
  onCodeFontSizeChange?: (fontSizePx: number) => void;
}

/**
 * Primary spatial code editor window (`StudioWorkspaceCard`).
 *
 * Extends the shared `StudioWindowCard` base (non-closable primary workspace)
 * with strictly tidy header actions (`Files`, `Project`, `Apply`, `Play`) and
 * a fixed-height autocomplete strip so the code canvas never resizes while
 * typing.
 */
export class StudioWorkspaceCard extends StudioWindowCard {
  private readonly phoneBtn: StudioButton;
  private readonly projectToggleBtn: StudioButton;
  private readonly collapsibleHeaderButtons: StudioButton[];
  private readonly projectDrawer: xb.UIPanel;
  private readonly urlInput: SpatialField;
  private readonly autocompleteHint: xb.UIText;
  private readonly suggestionButtons: StudioButton[];
  private readonly codeFontSlider: StudioSlider;
  private readonly codeFontValueText: xb.UIText;
  private readonly codeView: SyntaxCodeView;

  private projectExpanded = false;
  private compactHeaderMode = false;
  private currentSuggestions: string[] = [];

  constructor(callbacks: StudioWorkspaceCallbacks) {
    const phoneBtn = new StudioButton({
      label: 'Bluetooth',
      icon: 'bluetooth',
      variant: 'primary',
      style: {flexShrink: 0},
      onClick: () => callbacks.onTogglePhoneLink(phoneBtn),
    });

    const githubBtn = new StudioButton({
      label: 'GitHub',
      icon: 'cloud_upload',
      variant: 'secondary',
      style: {flexShrink: 0},
      onClick: () => callbacks.onToggleGitHub(),
    });

    const filesBtn = new StudioButton({
      label: 'Files',
      icon: 'folder',
      variant: 'secondary',
      style: {flexShrink: 0},
      onClick: () => callbacks.onToggleFileManager(),
    });

    const projectToggleBtn = new StudioButton({
      label: 'Project',
      icon: 'keyboard_arrow_down',
      variant: 'secondary',
      style: {flexShrink: 0},
      onClick: () => this.toggleProjectDrawer(),
    });

    const applyBtn = new StudioButton({
      label: 'Apply',
      icon: 'check',
      variant: 'primary',
      style: {flexShrink: 0},
      onClick: () => callbacks.onApplyCode(this.codeView.getCode()),
    });

    const playBtn = new StudioButton({
      label: 'Play',
      icon: 'play_arrow',
      variant: 'success',
      style: {flexShrink: 0},
      onClick: () => callbacks.onPlay(this.codeView.getCode()),
    });

    const settingsBtn = new StudioButton({
      icon: 'settings',
      iconOnly: true,
      ariaLabel: 'Studio Settings',
      variant: 'secondary',
      style: {flexShrink: 0},
      onClick: () => callbacks.onToggleSettings(),
    });

    // Expandable Project Drawer (collapsed by default; strictly project actions)
    const urlInput = new SpatialField({
      value: BUILTIN_URL_APPS[0].url,
      placeholder: '/apps/default/main.js or https://...',
      ariaLabel: 'XR Blocks app URL',
      flexGrow: 1,
      height: 34,
      onSubmit: (value) => {
        const trimmed = value.trim();
        if (trimmed) callbacks.onLoadUrl(trimmed);
      },
    });

    const loadUrlBtn = new StudioButton({
      label: 'Load',
      icon: 'download',
      variant: 'primary',
      style: {flexShrink: 0},
      onClick: () => {
        const trimmed = urlInput.value.trim();
        if (trimmed) callbacks.onLoadUrl(trimmed);
      },
    });

    const newProjectBtn = new StudioButton({
      label: 'New Project',
      icon: 'add',
      variant: 'secondary',
      style: {flexGrow: 1, flexBasis: 0},
      onClick: () => {
        callbacks.onCreateFromBlueprint(BLUEPRINT_TEMPLATES[0].id);
      },
    });

    const saveBtn = new StudioButton({
      label: 'Save',
      icon: 'save',
      variant: 'secondary',
      style: {flexGrow: 1, flexBasis: 0},
      onClick: () => callbacks.onSaveLocal(this.codeView.getCode()),
    });

    const reloadBtn = new StudioButton({
      label: 'Reload',
      icon: 'refresh',
      variant: 'secondary',
      style: {flexGrow: 1, flexBasis: 0},
      onClick: () => callbacks.onReload(),
    });

    const exportZipBtn = new StudioButton({
      label: 'Export ZIP',
      icon: 'folder_zip',
      variant: 'primary',
      style: {flexGrow: 1, flexBasis: 0},
      onClick: () => callbacks.onExportZip(),
    });

    const exitXrBtn = new StudioButton({
      label: 'Exit XR',
      icon: 'logout',
      variant: 'danger',
      style: {flexGrow: 1, flexBasis: 0},
      onClick: () => callbacks.onExitXR(),
    });

    const projectDrawer = new xb.UIPanel({
      visible: false,
      style: {
        display: 'none',
        width: '100%',
        flexDirection: 'column',
        gap: 8,
        padding: 12,
        borderRadius: STUDIO_METRICS.sectionRadius,
        backgroundColor: STUDIO_COLORS.subSurface,
        flexShrink: 0,
      },
      children: [
        new xb.UIPanel({
          style: {
            width: '100%',
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
          },
          children: [urlInput, loadUrlBtn],
        }),
        new xb.UIPanel({
          style: {
            width: '100%',
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
          },
          children: [newProjectBtn, saveBtn, reloadBtn, exportZipBtn, exitXrBtn],
        }),
      ],
    });

    // Permanent fixed-height autocomplete strip so SyntaxCodeView NEVER resizes while typing
    const autocompleteHint = new xb.UIText({
      text: 'Tab to autocomplete',
      pointerEvents: 'none',
      style: {
        fontSize: STUDIO_METRICS.captionFontSize,
        color: STUDIO_COLORS.mutedText,
        whiteSpace: 'nowrap',
      },
    });

    const suggestionButtons: StudioButton[] = [];
    for (let i = 0; i < 4; i++) {
      const idx = i;
      const chip = new StudioButton({
        label: '',
        ariaLabel: `Autocomplete suggestion ${i + 1}`,
        variant: 'active',
        compact: true,
        visible: false,
        style: {
          display: 'none',
          height: 26,
          minHeight: 26,
          borderRadius: 13,
          paddingLeft: 10,
          paddingRight: 10,
          flexShrink: 0,
        },
        onClick: () => {
          const item = this.currentSuggestions[idx];
          if (item) this.codeView.acceptSuggestion(item);
        },
      });
      suggestionButtons.push(chip);
    }

    const suggestionsStrip = new xb.UIPanel({
      style: {
        flexGrow: 1,
        flexBasis: 0,
        minWidth: 0,
        height: 30,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        overflow: 'hidden',
      },
      children: [autocompleteHint, ...suggestionButtons],
    });

    const codeFontLabel = new xb.UIText({
      text: 'Aa',
      pointerEvents: 'none',
      style: {
        fontSize: 12,
        fontWeight: 'medium',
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

    const codeView = new SyntaxCodeView({
      onSuggestionsChange: (items) => this.renderSuggestions(items),
    });

    const codeFontSlider = new StudioSlider({
      ariaLabel: 'Code editor text size',
      min: 11,
      max: 28,
      step: 1,
      value: 18,
      style: {
        width: 104,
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

    const fontSizeControls = new xb.UIPanel({
      style: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        flexShrink: 0,
      },
      children: [codeFontLabel, codeFontSlider, codeFontValueText],
    });

    const autocompleteBar = new xb.UIPanel({
      style: {
        width: '100%',
        height: 30,
        minHeight: 30,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        paddingLeft: 4,
        paddingRight: 4,
        flexShrink: 0,
        overflow: 'hidden',
      },
      children: [suggestionsStrip, fontSizeControls],
    });

    super({
      name: 'StudioWorkspaceCard',
      icon: 'code',
      title: 'Untitled',
      size: {width: 0.86, height: 0.64},
      minSize: {width: 0.38, height: 0.30},
      maxSize: {width: 1.5, height: 1.15},
      visible: true,
      closable: false,
      headerActions: [
        phoneBtn,
        githubBtn,
        filesBtn,
        projectToggleBtn,
        applyBtn,
        playBtn,
        settingsBtn,
      ],
      body: [projectDrawer, autocompleteBar, codeView],
      footerText: 'Click any line in code to place cursor and type.',
    });

    this.phoneBtn = phoneBtn;
    this.projectToggleBtn = projectToggleBtn;
    this.collapsibleHeaderButtons = [
      phoneBtn,
      githubBtn,
      filesBtn,
      projectToggleBtn,
      applyBtn,
      playBtn,
    ];
    this.projectDrawer = projectDrawer;
    this.urlInput = urlInput;
    this.autocompleteHint = autocompleteHint;
    this.suggestionButtons = suggestionButtons;
    this.codeFontSlider = codeFontSlider;
    this.codeFontValueText = codeFontValueText;
    this.codeView = codeView;

    // Anchored comfortably to the right of the center cube
    this.position.set(0.56, 1.38, -1.08);
    this.rotation.y = -0.2;
  }

  setCodeFontSize(px: number): void {
    const rounded = Math.round(px);
    this.codeView.setFontSize(rounded);
    this.codeFontSlider.syncExternalValue(rounded);
    this.codeFontValueText.text = `${this.codeView.getFontSize()}px`;
  }

  setPhoneConnected(connected: boolean): void {
    this.phoneBtn.setIcon(connected ? 'bluetooth_connected' : 'bluetooth');
    this.phoneBtn.setVariant(connected ? 'success' : 'primary');
  }

  protected override onWindowResized(width: number, _height: number): void {
    const shouldCompact = width < 0.68;
    if (shouldCompact !== this.compactHeaderMode) {
      this.compactHeaderMode = shouldCompact;
      for (const btn of this.collapsibleHeaderButtons) {
        btn.setIconOnlyCompact(shouldCompact);
      }
    }
  }

  private toggleProjectDrawer(): void {
    this.setProjectExpanded(!this.projectExpanded);
  }

  setProjectExpanded(expanded: boolean): void {
    this.projectExpanded = expanded;
    this.projectDrawer.visible = expanded;
    this.projectDrawer.style.display = expanded ? 'flex' : 'none';
    this.projectToggleBtn.setIcon(
      expanded ? 'keyboard_arrow_up' : 'keyboard_arrow_down'
    );
  }

  private renderSuggestions(items: string[]): void {
    const prev = this.currentSuggestions;
    this.currentSuggestions = items;

    const hadItems = prev.length > 0;
    const hasItems = items.length > 0;
    if (hadItems !== hasItems) {
      this.autocompleteHint.text = hasItems ? 'Tab:' : 'Tab to autocomplete';
    }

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

  setAppInfo(title: string, url: string, code: string): void {
    this.setWindowTitle(title || 'Untitled');
    this.urlInput.value = url;
    this.codeView.setCode(code, false);
  }

  setUrlText(url: string): void {
    this.urlInput.value = url;
  }

  updateCodePreservingScroll(code: string): void {
    this.codeView.setCode(code, true);
  }

  getCode(): string {
    return this.codeView.getCode();
  }

  setMode(_mode: EditorMode): void {
    // Workspace card is shown in edit mode and hidden in play mode.
  }

  blurCodeEditor(): void {
    this.codeView.blur();
  }

  get isCodeFocused(): boolean {
    return this.codeView.isFocused;
  }

  get renderOverlayGroup(): THREE.Group {
    return this.codeView.renderOverlayGroup;
  }

  syncOverlayTransform(): void {
    this.codeView.syncOverlayTransform();
  }

  dispose(): void {
    this.urlInput.dispose();
    this.codeView.dispose();
  }
}
