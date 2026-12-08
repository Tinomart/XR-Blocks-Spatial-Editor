import * as xb from 'xrblocks';

import {STUDIO_COLORS} from './StudioTheme';
import {StudioButton} from './StudioWindow';

export interface PlayModeHudCallbacks {
  onTogglePause: () => void;
  onExitPlayMode: () => void;
}

/**
 * Play Mode HUD for Desktop Simulator only (`!isPresentingXR`).
 *
 * Inside an immersive XR session, the inner-wrist menu (`WristMenuRig`)
 * completely replaces the old floating return panel with Pause/Continue + End.
 */
export class PlayModeHud {
  readonly desktopOverlay: xb.UIOverlay;
  private readonly appLabel: xb.UIText;
  private readonly pauseBtn: StudioButton;

  constructor(callbacks: PlayModeHudCallbacks) {
    this.appLabel = new xb.UIText({
      text: 'Running App',
      pointerEvents: 'none',
      style: {fontSize: 14, fontWeight: 'medium', color: STUDIO_COLORS.text},
    });

    this.pauseBtn = new StudioButton({
      label: 'Pause',
      icon: 'pause',
      variant: 'warning',
      onClick: callbacks.onTogglePause,
    });

    this.desktopOverlay = new xb.UIOverlay({
      visible: false,
      style: {
        width: 'auto',
        position: 'absolute',
        top: 18,
        left: '50%',
        transform: {translateX: '-50%'},
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        padding: 12,
        borderRadius: 28,
        backgroundColor: STUDIO_COLORS.surface,
        borderWidth: 0,
      },
      children: [
        new xb.UIIcon({
          icon: 'play_circle',
          pointerEvents: 'none',
          style: {width: 18, height: 18, color: STUDIO_COLORS.successText},
        }),
        this.appLabel,
        this.pauseBtn,
        new StudioButton({
          label: 'End',
          icon: 'stop',
          variant: 'danger',
          onClick: callbacks.onExitPlayMode,
        }),
      ],
    });
  }

  setPaused(paused: boolean): void {
    this.pauseBtn.setLabel(paused ? 'Continue' : 'Pause');
    this.pauseBtn.setIcon(paused ? 'play_arrow' : 'pause');
    this.pauseBtn.setVariant(paused ? 'success' : 'warning');
  }

  setVisible(visible: boolean, appTitle?: string): void {
    if (appTitle) {
      this.appLabel.text = `Play Mode - ${appTitle}`;
    }
    const isPresentingXR = Boolean(xb.core.renderer?.xr?.isPresenting);
    this.desktopOverlay.visible = visible && !isPresentingXR;
  }
}
