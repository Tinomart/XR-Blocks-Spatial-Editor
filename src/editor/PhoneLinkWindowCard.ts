import QRCode from 'qrcode';
import * as THREE from 'three';
import * as xb from 'xrblocks';

import {
  buildPhoneCompanionUrl,
  formatPairingCode,
} from '../phone/PhoneProtocol';
import type {PhoneConnectionPhase} from '../phone/PhoneRelayTransport';
import {STUDIO_COLORS, STUDIO_METRICS} from './StudioTheme';
import {StudioButton, StudioWindowCard} from './StudioWindow';
import {placeWindowNearButton} from './WindowPlacement';

export interface PhoneLinkWindowCallbacks {
  onNewCode: () => void;
  onDisconnect: () => void;
  onClose: () => void;
}

const QR_CANVAS_SIZE = 280;

function createQrTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.NearestFilter;
  return tex;
}

/**
 * Spatial Phone Link pairing & status window (`PhoneLinkWindowCard`).
 *
 * Displays a locally rendered QR code, short 6-character pairing code, and
 * live P2P WebRTC connection status so users can pair a phone (or laptop)
 * on GitHub Pages with zero backend for lag-free typing and asset uploads.
 */
export class PhoneLinkWindowCard extends StudioWindowCard {
  private readonly qrCanvas: HTMLCanvasElement;
  private readonly qrTexture: THREE.CanvasTexture;
  private readonly codeText: xb.UIText;
  private readonly statusPillText: xb.UIText;
  private readonly statusPillPanel: xb.UIPanel;
  private readonly detailText: xb.UIText;
  private readonly urlText: xb.UIText;
  private readonly disconnectBtn: StudioButton;

  private currentUrl = '';
  private lastQrUrl = '';

  constructor(callbacks: PhoneLinkWindowCallbacks) {
    const qrCanvas = document.createElement('canvas');
    qrCanvas.width = QR_CANVAS_SIZE;
    qrCanvas.height = QR_CANVAS_SIZE;
    const initCtx = qrCanvas.getContext('2d');
    if (initCtx) {
      initCtx.fillStyle = '#ffffff';
      initCtx.fillRect(0, 0, QR_CANVAS_SIZE, QR_CANVAS_SIZE);
    }
    const qrTexture = createQrTexture(qrCanvas);

    const qrImage = new xb.UIImage({
      src: qrTexture,
      ariaLabel: 'Phone Link QR code',
      pointerEvents: 'none',
      style: {
        width: 196,
        height: 196,
        borderRadius: 12,
        objectFit: 'contain',
        backgroundColor: '#ffffff',
        flexShrink: 0,
      },
    });

    const statusPillText = new xb.UIText({
      text: 'Starting...',
      pointerEvents: 'none',
      style: {
        fontSize: 12,
        fontWeight: 'bold',
        color: '#cbd5e1',
        whiteSpace: 'nowrap',
      },
    });

    const statusPillPanel = new xb.UIPanel({
      style: {
        paddingLeft: 10,
        paddingRight: 10,
        paddingTop: 4,
        paddingBottom: 4,
        borderRadius: 999,
        backgroundColor: 'rgba(148, 163, 184, 0.18)',
        alignSelf: 'flex-start',
        flexShrink: 0,
      },
      children: [statusPillText],
    });

    const codeCaption = new xb.UIText({
      text: 'PAIRING CODE',
      pointerEvents: 'none',
      style: {
        fontSize: 11,
        fontWeight: 'bold',
        color: STUDIO_COLORS.mutedText,
        whiteSpace: 'nowrap',
      },
    });

    const codeText = new xb.UIText({
      text: '--- ---',
      pointerEvents: 'none',
      style: {
        fontSize: 30,
        fontWeight: 'bold',
        color: '#f8fafc',
        whiteSpace: 'nowrap',
      },
    });

    const detailText = new xb.UIText({
      text: 'Scan QR with your phone (or open the link on a laptop) to relay your Bluetooth keyboard straight into the headset.',
      pointerEvents: 'none',
      style: {
        width: '100%',
        fontSize: 12,
        lineHeight: 1.38,
        color: STUDIO_COLORS.secondaryText,
      },
    });

    const urlText = new xb.UIText({
      text: '',
      pointerEvents: 'none',
      style: {
        width: '100%',
        fontSize: 11,
        lineHeight: 1.3,
        color: STUDIO_COLORS.mutedText,
      },
    });

    const rightColumn = new xb.UIPanel({
      style: {
        flexGrow: 1,
        flexBasis: 0,
        minWidth: 0,
        flexDirection: 'column',
        justifyContent: 'center',
        gap: 8,
      },
      children: [statusPillPanel, codeCaption, codeText, detailText, urlText],
    });

    const mainRow = new xb.UIPanel({
      style: {
        width: '100%',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 16,
        padding: 14,
        borderRadius: STUDIO_METRICS.sectionRadius,
        backgroundColor: STUDIO_COLORS.subSurface,
      },
      children: [qrImage, rightColumn],
    });

    const tipText = new xb.UIText({
      text: 'Once connected, just start typing on your Bluetooth keyboard — no tapping or buttons needed on your phone. Closing this window keeps the link active.',
      pointerEvents: 'none',
      style: {
        width: '100%',
        padding: 10,
        borderRadius: STUDIO_METRICS.sectionRadius,
        backgroundColor: 'rgba(56, 189, 248, 0.1)',
        fontSize: 12,
        lineHeight: 1.35,
        color: '#bae6fd',
      },
    });

    const newCodeBtn = new StudioButton({
      label: 'New Code',
      icon: 'refresh',
      variant: 'secondary',
      compact: true,
      style: {flexGrow: 1, flexBasis: 0},
      onClick: () => callbacks.onNewCode(),
    });

    const copyLinkBtn = new StudioButton({
      label: 'Copy Link',
      icon: 'content_copy',
      variant: 'primary',
      compact: true,
      style: {flexGrow: 1, flexBasis: 0},
      onClick: () => {
        if (!this.currentUrl) return;
        void navigator.clipboard
          ?.writeText?.(this.currentUrl)
          .then(() => {
            this.setStatus('Copied Phone Link URL to clipboard.');
          })
          .catch(() => {
            this.setStatus('Could not access clipboard — scan the QR code.', true);
          });
      },
    });

    const disconnectBtn = new StudioButton({
      label: 'Disconnect',
      icon: 'link_off',
      variant: 'danger',
      compact: true,
      visible: false,
      style: {display: 'none', flexGrow: 1, flexBasis: 0},
      onClick: () => callbacks.onDisconnect(),
    });

    const actionsRow = new xb.UIPanel({
      style: {
        width: '100%',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
      },
      children: [newCodeBtn, copyLinkBtn, disconnectBtn],
    });

    super({
      name: 'PhoneLinkWindowCard',
      icon: 'bluetooth',
      title: 'Bluetooth / Phone Keyboard Link',
      size: {width: 0.58, height: 0.43},
      minSize: {width: 0.46, height: 0.36},
      maxSize: {width: 0.84, height: 0.62},
      visible: false,
      closable: true,
      onClose: callbacks.onClose,
      body: [mainRow, tipText, actionsRow],
      footerText: 'Direct P2P WebRTC keyboard relay (works on GitHub Pages).',
    });

    this.qrCanvas = qrCanvas;
    this.qrTexture = qrTexture;
    this.codeText = codeText;
    this.statusPillText = statusPillText;
    this.statusPillPanel = statusPillPanel;
    this.detailText = detailText;
    this.urlText = urlText;
    this.disconnectBtn = disconnectBtn;
  }

  openNear(
    anchorCard: THREE.Object3D,
    triggerButton?: xb.UIElement | THREE.Object3D | null,
    placement: 'above' | 'left' | 'right' = 'left'
  ): void {
    placeWindowNearButton(this, anchorCard, triggerButton, {
      placement,
      gapM: 0.045,
      forwardPopM: 0.06,
    });
    this.visible = true;
  }

  close(): void {
    this.visible = false;
  }

  updateConnectionState(state: {
    phase: PhoneConnectionPhase;
    code: string;
    deviceLabel?: string;
    detail?: string;
  }): void {
    const formatted = state.code ? formatPairingCode(state.code) : '--- ---';
    this.codeText.text = formatted;

    if (state.code) {
      const url = buildPhoneCompanionUrl(state.code);
      this.currentUrl = url;
      const compactUrl = url.length > 52 ? `${url.slice(0, 49)}...` : url;
      this.urlText.text = compactUrl;
      if (url !== this.lastQrUrl) {
        this.lastQrUrl = url;
        void this.renderQrCode(url);
      }
    }

    const isConnected = state.phase === 'connected';
    this.disconnectBtn.visible = isConnected;
    this.disconnectBtn.style.display = isConnected ? 'flex' : 'none';

    if (state.phase === 'connected') {
      this.statusPillPanel.style.backgroundColor = 'rgba(34, 197, 94, 0.24)';
      this.statusPillText.style.color = '#86efac';
      this.statusPillText.text = state.deviceLabel
        ? `Connected: ${state.deviceLabel}`
        : 'Phone Connected';
    } else if (state.phase === 'connecting' || state.phase === 'reconnecting') {
      this.statusPillPanel.style.backgroundColor = 'rgba(56, 189, 248, 0.24)';
      this.statusPillText.style.color = '#7dd3fc';
      this.statusPillText.text =
        state.phase === 'connecting' ? 'Connecting...' : 'Reconnecting...';
    } else if (state.phase === 'error') {
      this.statusPillPanel.style.backgroundColor = 'rgba(239, 68, 68, 0.24)';
      this.statusPillText.style.color = '#fca5a5';
      this.statusPillText.text = 'Relay Retrying';
    } else if (state.phase === 'waiting') {
      this.statusPillPanel.style.backgroundColor = 'rgba(56, 189, 248, 0.18)';
      this.statusPillText.style.color = '#93c5fd';
      this.statusPillText.text = 'Ready to Pair';
    } else {
      this.statusPillPanel.style.backgroundColor = 'rgba(148, 163, 184, 0.18)';
      this.statusPillText.style.color = '#cbd5e1';
      this.statusPillText.text = 'Starting...';
    }

    if (state.detail) {
      this.detailText.text = state.detail;
    }
  }

  private async renderQrCode(url: string): Promise<void> {
    try {
      await QRCode.toCanvas(this.qrCanvas, url, {
        width: QR_CANVAS_SIZE,
        margin: 2,
        errorCorrectionLevel: 'M',
        color: {
          dark: '#0b0e14',
          light: '#ffffff',
        },
      });
      this.qrTexture.needsUpdate = true;
    } catch (err) {
      console.warn('PhoneLink QR generation failed:', err);
    }
  }

  dispose(): void {
    this.qrTexture.dispose();
  }
}
