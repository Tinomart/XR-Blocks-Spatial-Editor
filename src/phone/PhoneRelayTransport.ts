import {
  buildHostPeerId,
  buildPhonePeerId,
  decodeFastKeyModifiers,
  encodeFastKey,
  encodeFastText,
  generatePairingCode,
  type HostToPhoneMessage,
  isValidPairingCode,
  type KeyModifiers,
  normalizePairingCode,
  type PhoneToHostMessage,
} from './PhoneProtocol';

const PEERJS_BROKER_WSS = 'wss://0.peerjs.com:443/peerjs';
const ICE_SERVERS: RTCIceServer[] = [
  {urls: 'stun:stun.l.google.com:19302'},
  {urls: 'stun:stun1.l.google.com:19302'},
];

const HEARTBEAT_INTERVAL_MS = 15_000;
const SIGNAL_CONNECT_TIMEOUT_MS = 10_000;
// Gentle 2s ping keeps mobile Wi-Fi radios out of 802.11 Power Save sleep
// without creating background wakeups during WebXR typing.
const DC_PING_INTERVAL_MS = 2_000;
const DC_STALE_TIMEOUT_MS = 14_000;
const DATA_CHANNEL_LABEL = 'xbstudio-kb';

function randomBrokerToken(): string {
  const bytes = new Uint8Array(8);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(36).padStart(2, '0'))
    .join('')
    .slice(0, 12);
}

function brokerUrl(peerId: string): string {
  return `${PEERJS_BROKER_WSS}?key=peerjs&id=${encodeURIComponent(peerId)}&token=${randomBrokerToken()}&version=1.5.4`;
}

function connectionIdFor(a: string, b: string): string {
  return a < b ? `dc_${a}_${b}` : `dc_${b}_${a}`;
}

interface SignalEnvelope {
  type?: string;
  src?: string;
  dst?: string;
  payload?: {
    sdp?: RTCSessionDescriptionInit;
    candidate?: RTCIceCandidateInit;
    [key: string]: unknown;
  };
}

export type PhoneConnectionPhase =
  | 'idle'
  | 'starting'
  | 'waiting'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'error';

export type TransportRouteKind = 'LAN' | 'P2P' | 'Relay' | '';

export interface PhoneHostCallbacks {
  getAppTitle: () => string;
  onStateChange: (state: {
    phase: PhoneConnectionPhase;
    code: string;
    deviceLabel?: string;
    detail?: string;
  }) => void;
  onText: (text: string) => void;
  onKey: (key: string, modifiers?: KeyModifiers) => void;
  onConnected?: () => void;
}

/**
 * Headset-side ultra-low-latency WebRTC keyboard relay host.
 *
 * Uses zero-JSON fast-path frames (`T<ch>` / `K<mask>:<key>`) directly on an
 * ordered WebRTC DataChannel so keystrokes arrive and apply on the very next
 * XR frame with minimal overhead.
 */
export class PhoneHostSession {
  private readonly callbacks: PhoneHostCallbacks;
  private code = '';
  private hostPeerId = '';
  private ws: WebSocket | null = null;
  private heartbeatTimer: number | null = null;
  private reconnectSignalTimer: number | null = null;
  private keepaliveCheckTimer: number | null = null;

  private activePeerId: string | null = null;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private pendingIce: RTCIceCandidateInit[] = [];
  private authenticated = false;
  private deviceLabel = '';
  private lastActivityMs = 0;

  private phase: PhoneConnectionPhase = 'idle';
  private disposed = false;

  constructor(callbacks: PhoneHostCallbacks) {
    this.callbacks = callbacks;
  }

  get currentCode(): string {
    return this.code;
  }

  get isConnected(): boolean {
    return (
      this.authenticated &&
      this.dc !== null &&
      this.dc.readyState === 'open'
    );
  }

  async start(customCode?: string): Promise<string> {
    this.disposed = false;
    this.teardownPeer();
    this.closeSignaling();

    const nextCode =
      customCode && isValidPairingCode(normalizePairingCode(customCode))
        ? normalizePairingCode(customCode)
        : generatePairingCode();

    this.code = nextCode;
    this.hostPeerId = buildHostPeerId(nextCode);
    this.setPhase('starting', 'Connecting to signaling relay...');

    await this.openSignalingSocket();
    return this.code;
  }

  async regenerateCode(): Promise<string> {
    return this.start(generatePairingCode());
  }

  disconnectPhone(): void {
    this.teardownPeer();
    if (!this.disposed && this.code) {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.setPhase('waiting', 'Ready — scan QR or enter code on phone.');
      } else {
        this.scheduleSignalingReconnect(500);
      }
    }
  }

  sendControl(message: HostToPhoneMessage): boolean {
    if (!this.isConnected || !this.dc) return false;
    try {
      this.dc.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.teardownPeer();
    this.closeSignaling();
    this.phase = 'idle';
  }

  private setPhase(phase: PhoneConnectionPhase, detail?: string): void {
    this.phase = phase;
    this.callbacks.onStateChange({
      phase,
      code: this.code,
      deviceLabel: this.deviceLabel || undefined,
      detail,
    });
  }

  private closeSignaling(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.reconnectSignalTimer !== null) {
      window.clearTimeout(this.reconnectSignalTimer);
      this.reconnectSignalTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }

  private openSignalingSocket(retryAttempt = 0): Promise<void> {
    this.closeSignaling();
    if (this.disposed) return Promise.resolve();

    return new Promise((resolve) => {
      let settled = false;
      const ws = new WebSocket(brokerUrl(this.hostPeerId));
      this.ws = ws;

      const timeoutId = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          ws.close();
        } catch {
          // ignore
        }
        if (!this.disposed && !this.isConnected) {
          this.setPhase('error', 'Relay timed out — retrying...');
          this.scheduleSignalingReconnect(
            Math.min(2000 * (retryAttempt + 1), 8000)
          );
        }
        resolve();
      }, SIGNAL_CONNECT_TIMEOUT_MS);

      const finish = () => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timeoutId);
          resolve();
        }
      };

      ws.addEventListener('message', (ev) => {
        if (this.ws !== ws || this.disposed) return;
        const msg = parseSignal(ev.data);
        if (!msg?.type) return;

        if (msg.type === 'OPEN') {
          finish();
          this.heartbeatTimer = window.setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
              try {
                ws.send(JSON.stringify({type: 'HEARTBEAT'}));
              } catch {
                // ignore
              }
            }
          }, HEARTBEAT_INTERVAL_MS);
          if (!this.isConnected) {
            this.setPhase('waiting', 'Ready — scan QR or enter code on phone.');
          }
          return;
        }

        if (msg.type === 'ID-TAKEN') {
          finish();
          const fresh = generatePairingCode();
          this.code = fresh;
          this.hostPeerId = buildHostPeerId(fresh);
          this.scheduleSignalingReconnect(300);
          return;
        }

        if (msg.type === 'OFFER' && msg.src && msg.payload?.sdp) {
          void this.handleIncomingOffer(msg.src, msg.payload.sdp);
          return;
        }

        if (msg.type === 'CANDIDATE' && msg.src && msg.payload?.candidate) {
          void this.handleIncomingCandidate(msg.src, msg.payload.candidate);
        }
      });

      ws.addEventListener('error', () => {
        if (this.ws !== ws) return;
        finish();
        if (!this.disposed && !this.isConnected) {
          this.setPhase('error', 'Relay unavailable — retrying...');
        }
      });

      ws.addEventListener('close', () => {
        if (this.ws !== ws) return;
        this.ws = null;
        if (this.heartbeatTimer !== null) {
          window.clearInterval(this.heartbeatTimer);
          this.heartbeatTimer = null;
        }
        finish();
        if (!this.disposed && !this.isConnected) {
          this.setPhase('reconnecting', 'Reconnecting signaling...');
          this.scheduleSignalingReconnect(2000);
        }
      });
    });
  }

  private scheduleSignalingReconnect(delayMs: number): void {
    if (this.disposed) return;
    if (this.reconnectSignalTimer !== null) {
      window.clearTimeout(this.reconnectSignalTimer);
    }
    this.reconnectSignalTimer = window.setTimeout(() => {
      this.reconnectSignalTimer = null;
      if (!this.disposed && (!this.ws || this.ws.readyState !== WebSocket.OPEN)) {
        void this.openSignalingSocket();
      }
    }, delayMs);
  }

  private sendSignal(payload: Record<string, unknown>): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify(payload));
    } catch {
      // ignore
    }
  }

  private async handleIncomingOffer(
    remotePeerId: string,
    sdp: RTCSessionDescriptionInit
  ): Promise<void> {
    if (this.disposed) return;

    this.teardownPeer();

    const pc = new RTCPeerConnection({
      iceServers: ICE_SERVERS,
      iceCandidatePoolSize: 2,
    });
    this.pc = pc;
    this.activePeerId = remotePeerId;
    this.pendingIce = [];
    this.authenticated = false;
    this.deviceLabel = '';
    this.setPhase('connecting', 'Phone connecting...');

    pc.addEventListener('icecandidate', (ev) => {
      if (this.pc !== pc || !ev.candidate) return;
      this.sendSignal({
        type: 'CANDIDATE',
        dst: remotePeerId,
        payload: {
          candidate: ev.candidate.toJSON(),
          type: 'data',
          connectionId: connectionIdFor(this.hostPeerId, remotePeerId),
        },
      });
    });

    pc.addEventListener('connectionstatechange', () => {
      if (this.pc !== pc) return;
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.teardownPeer();
        if (!this.disposed) {
          this.setPhase('waiting', 'Phone disconnected. Ready to reconnect.');
          if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
            this.scheduleSignalingReconnect(300);
          }
        }
      }
    });

    pc.addEventListener('datachannel', (ev) => {
      if (this.pc !== pc) {
        try {
          ev.channel.close();
        } catch {
          // ignore
        }
        return;
      }
      this.attachDataChannel(ev.channel);
    });

    try {
      await pc.setRemoteDescription({type: 'offer', sdp: sdp.sdp ?? ''});
      if (this.pc !== pc || this.disposed) return;
      for (const candidate of this.pendingIce) {
        try {
          await pc.addIceCandidate(candidate);
        } catch {
          // ignore
        }
      }
      this.pendingIce = [];

      const answer = await pc.createAnswer();
      if (this.pc !== pc || this.disposed) return;
      await pc.setLocalDescription(answer);
      if (this.pc !== pc || this.disposed) return;

      this.sendSignal({
        type: 'ANSWER',
        dst: remotePeerId,
        payload: {
          sdp: {type: 'answer', sdp: answer.sdp ?? ''},
          type: 'data',
          connectionId: connectionIdFor(this.hostPeerId, remotePeerId),
        },
      });
    } catch {
      if (this.pc === pc) {
        this.teardownPeer();
        this.setPhase('waiting', 'Handshake failed — ready for retry.');
      }
    }
  }

  private async handleIncomingCandidate(
    remotePeerId: string,
    candidate: RTCIceCandidateInit
  ): Promise<void> {
    if (!this.pc || this.activePeerId !== remotePeerId) return;
    if (!this.pc.remoteDescription) {
      this.pendingIce.push(candidate);
      return;
    }
    try {
      await this.pc.addIceCandidate(candidate);
    } catch {
      // ignore
    }
  }

  private attachDataChannel(dc: RTCDataChannel): void {
    this.dc = dc;

    dc.addEventListener('open', () => {
      if (this.dc !== dc) return;
      this.lastActivityMs = Date.now();
      this.startKeepaliveMonitor();
    });

    dc.addEventListener('close', () => {
      if (this.dc !== dc) return;
      this.teardownPeer();
      if (!this.disposed) {
        this.setPhase('waiting', 'Phone disconnected. Ready to reconnect.');
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
          this.scheduleSignalingReconnect(300);
        }
      }
    });

    dc.addEventListener('message', (ev) => {
      if (this.dc !== dc || this.disposed || typeof ev.data !== 'string') return;
      this.lastActivityMs = Date.now();
      const raw = ev.data;
      if (raw.length === 0) return;

      const tag = raw.charCodeAt(0);

      // Fast path: printable text (`T<text>`) — ZERO JSON parsing!
      if (tag === 84 /* 'T' */) {
        if (this.authenticated && raw.length > 1) {
          this.callbacks.onText(raw.slice(1));
        }
        return;
      }

      // Fast path: special key (`K<mask>:<key>`) — ZERO JSON parsing!
      if (tag === 75 /* 'K' */) {
        if (this.authenticated && raw.length >= 4 && raw.charCodeAt(2) === 58) {
          this.callbacks.onKey(
            raw.slice(3),
            decodeFastKeyModifiers(raw[1])
          );
        }
        return;
      }

      // Fast path: ping (`P<ts>`) -> immediate pong (`Q<ts>`)
      if (tag === 80 /* 'P' */) {
        if (this.authenticated) {
          try {
            dc.send(`Q${raw.slice(1)}`);
          } catch {
            // ignore
          }
        }
        return;
      }

      // Control JSON frame (`{...}`)
      if (tag !== 123 /* '{' */) return;
      let msg: PhoneToHostMessage | null = null;
      try {
        msg = JSON.parse(raw) as PhoneToHostMessage;
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      if (msg.type === 'hello') {
        if (normalizePairingCode(msg.code) !== this.code) {
          try {
            dc.send(
              JSON.stringify({
                type: 'rejected',
                reason: 'Invalid pairing code.',
              } satisfies HostToPhoneMessage)
            );
          } catch {
            // ignore
          }
          this.teardownPeer();
          this.setPhase('waiting', 'Rejected mismatched pairing code.');
          return;
        }
        this.authenticated = true;
        this.deviceLabel = (msg.deviceLabel || 'Phone').slice(0, 40);
        try {
          dc.send(
            JSON.stringify({
              type: 'welcome',
              appTitle: this.callbacks.getAppTitle(),
            } satisfies HostToPhoneMessage)
          );
        } catch {
          // ignore
        }
        // Direct P2P DataChannel is live — shut down signaling WebSocket so
        // zero background broker heartbeats/reconnects run during XR typing.
        this.closeSignaling();
        this.setPhase('connected', `${this.deviceLabel} connected.`);
        this.callbacks.onConnected?.();
      }
    });
  }

  private startKeepaliveMonitor(): void {
    if (this.keepaliveCheckTimer !== null) {
      window.clearInterval(this.keepaliveCheckTimer);
    }
    this.keepaliveCheckTimer = window.setInterval(() => {
      if (!this.dc || this.dc.readyState !== 'open') return;
      if (Date.now() - this.lastActivityMs > DC_STALE_TIMEOUT_MS) {
        this.teardownPeer();
        if (!this.disposed) {
          this.setPhase('waiting', 'Connection timed out. Ready to reconnect.');
          if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
            this.scheduleSignalingReconnect(300);
          }
        }
      }
    }, 3_000);
  }

  private teardownPeer(): void {
    if (this.keepaliveCheckTimer !== null) {
      window.clearInterval(this.keepaliveCheckTimer);
      this.keepaliveCheckTimer = null;
    }
    try {
      this.dc?.close();
    } catch {
      // ignore
    }
    try {
      this.pc?.close();
    } catch {
      // ignore
    }
    this.dc = null;
    this.pc = null;
    this.activePeerId = null;
    this.pendingIce = [];
    this.authenticated = false;
    this.deviceLabel = '';
  }
}

export interface PhoneClientCallbacks {
  onStateChange: (phase: PhoneConnectionPhase, detail: string) => void;
  onTargetChange?: (focused: boolean, label: string) => void;
  onMetrics?: (rttMs: number, route: TransportRouteKind) => void;
}

/**
 * Phone-side ultra-low-latency WebRTC keyboard relay client.
 */
export class PhoneClientSession {
  private readonly callbacks: PhoneClientCallbacks;
  private code = '';
  private localPeerId = '';
  private hostPeerId = '';
  private ws: WebSocket | null = null;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private pendingIce: RTCIceCandidateInit[] = [];
  private heartbeatTimer: number | null = null;
  private pingTimer: number | null = null;
  private handshakeTimer: number | null = null;
  private retryTimer: number | null = null;

  private connected = false;
  private intentionalClose = false;
  private retryCount = 0;
  private lastPongMs = 0;
  private routeKind: TransportRouteKind = '';

  private readonly onVisibilityChange = (): void => {
    if (document.visibilityState !== 'visible') return;
    if (this.intentionalClose || !this.code) return;
    if (!this.isConnected) {
      this.retryCount = 0;
      this.connect(this.code);
    } else {
      this.sendPing();
    }
  };

  constructor(callbacks: PhoneClientCallbacks) {
    this.callbacks = callbacks;
    document.addEventListener('visibilitychange', this.onVisibilityChange);
  }

  get isConnected(): boolean {
    return this.connected && this.dc !== null && this.dc.readyState === 'open';
  }

  get currentCode(): string {
    return this.code;
  }

  connect(rawCode: string): void {
    const clean = normalizePairingCode(rawCode);
    if (!isValidPairingCode(clean)) {
      this.callbacks.onStateChange(
        'error',
        'Enter the 6-character code shown in the headset.'
      );
      return;
    }

    this.cleanupConnection();
    this.intentionalClose = false;
    this.code = clean;
    this.hostPeerId = buildHostPeerId(clean);
    this.localPeerId = buildPhonePeerId(clean);
    this.callbacks.onStateChange('connecting', `Connecting (${clean})...`);
    this.openSignalingAndOffer();
  }

  disconnect(): void {
    this.intentionalClose = true;
    this.cleanupConnection();
    this.callbacks.onStateChange('idle', 'Disconnected.');
  }

  /** Sends printable text immediately via 1-char-prefix fast path (zero JSON). */
  sendTextFast(text: string): boolean {
    if (!this.connected || !this.dc || this.dc.readyState !== 'open' || !text) {
      return false;
    }
    try {
      this.dc.send(encodeFastText(text));
      return true;
    } catch {
      return false;
    }
  }

  /** Sends a special key immediately via compact fast path (zero JSON). */
  sendKeyFast(key: string, modifiers?: KeyModifiers): boolean {
    if (!this.connected || !this.dc || this.dc.readyState !== 'open') {
      return false;
    }
    try {
      this.dc.send(encodeFastKey(key, modifiers));
      return true;
    } catch {
      return false;
    }
  }

  dispose(): void {
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    this.intentionalClose = true;
    this.cleanupConnection();
  }

  private sendPing(): void {
    if (!this.dc || this.dc.readyState !== 'open') return;
    try {
      this.dc.send(`P${performance.now().toFixed(1)}`);
    } catch {
      // ignore
    }
  }

  private async detectRouteKind(): Promise<void> {
    const pc = this.pc;
    if (!pc || typeof pc.getStats !== 'function') return;
    try {
      const stats = await pc.getStats();
      let selectedPair: Record<string, unknown> | null = null;
      const candidates = new Map<string, Record<string, unknown>>();
      stats.forEach((report) => {
        const rec = report as unknown as Record<string, unknown>;
        if (rec.type === 'local-candidate' || rec.type === 'remote-candidate') {
          candidates.set(String(rec.id), rec);
        } else if (
          rec.type === 'candidate-pair' &&
          (rec.selected === true || rec.nominated === true) &&
          rec.state === 'succeeded'
        ) {
          selectedPair = rec;
        }
      });
      if (selectedPair) {
        const local = candidates.get(String(selectedPair['localCandidateId']));
        const remote = candidates.get(String(selectedPair['remoteCandidateId']));
        const lt = String(local?.candidateType ?? '');
        const rt = String(remote?.candidateType ?? '');
        if (lt === 'relay' || rt === 'relay') {
          this.routeKind = 'Relay';
        } else if (lt === 'host' && rt === 'host') {
          this.routeKind = 'LAN';
        } else {
          this.routeKind = 'P2P';
        }
      }
    } catch {
      // ignore
    }
  }

  private openSignalingAndOffer(): void {
    if (this.intentionalClose) return;
    const ws = new WebSocket(brokerUrl(this.localPeerId));
    this.ws = ws;

    this.handshakeTimer = window.setTimeout(() => {
      if (!this.connected && !this.intentionalClose) {
        this.scheduleRetry('Headset not responding — retrying...');
      }
    }, SIGNAL_CONNECT_TIMEOUT_MS);

    ws.addEventListener('message', (ev) => {
      if (this.ws !== ws || this.intentionalClose) return;
      const msg = parseSignal(ev.data);
      if (!msg?.type) return;

      if (msg.type === 'OPEN') {
        this.heartbeatTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify({type: 'HEARTBEAT'}));
            } catch {
              // ignore
            }
          }
        }, HEARTBEAT_INTERVAL_MS);
        void this.initiateWebRTC();
        return;
      }

      if (msg.type === 'ANSWER' && msg.src === this.hostPeerId && msg.payload?.sdp) {
        void this.handleAnswer(msg.payload.sdp);
        return;
      }

      if (
        msg.type === 'CANDIDATE' &&
        msg.src === this.hostPeerId &&
        msg.payload?.candidate
      ) {
        void this.handleCandidate(msg.payload.candidate);
        return;
      }

      if (msg.type === 'EXPIRE' || msg.type === 'ERROR') {
        if (!this.connected) {
          this.scheduleRetry('Waiting for headset...');
        }
      }
    });

    ws.addEventListener('error', () => {
      if (this.ws !== ws || this.connected || this.intentionalClose) return;
      this.scheduleRetry('Signaling error — retrying...');
    });

    ws.addEventListener('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.heartbeatTimer !== null) {
        window.clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
      if (!this.connected && !this.intentionalClose) {
        this.scheduleRetry('Waiting for headset...');
      }
    });
  }

  private async initiateWebRTC(): Promise<void> {
    if (this.intentionalClose) return;

    const pc = new RTCPeerConnection({
      iceServers: ICE_SERVERS,
      iceCandidatePoolSize: 2,
    });
    this.pc = pc;
    this.pendingIce = [];

    pc.addEventListener('icecandidate', (ev) => {
      if (this.pc !== pc || !ev.candidate) return;
      this.sendSignal({
        type: 'CANDIDATE',
        dst: this.hostPeerId,
        payload: {
          candidate: ev.candidate.toJSON(),
          type: 'data',
          connectionId: connectionIdFor(this.localPeerId, this.hostPeerId),
        },
      });
    });

    pc.addEventListener('connectionstatechange', () => {
      if (this.pc !== pc || this.intentionalClose) return;
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.scheduleRetry('Connection lost — reconnecting...');
      }
    });

    const dc = pc.createDataChannel(DATA_CHANNEL_LABEL, {ordered: true});
    this.dc = dc;

    dc.addEventListener('open', () => {
      if (this.dc !== dc || this.intentionalClose) return;
      if (this.handshakeTimer !== null) {
        window.clearTimeout(this.handshakeTimer);
        this.handshakeTimer = null;
      }
      this.lastPongMs = Date.now();
      try {
        dc.send(
          JSON.stringify({
            type: 'hello',
            code: this.code,
            deviceLabel: guessDeviceLabel(),
          } satisfies PhoneToHostMessage)
        );
      } catch {
        // ignore
      }
    });

    dc.addEventListener('close', () => {
      if (this.dc !== dc || this.intentionalClose) return;
      this.scheduleRetry('Disconnected — reconnecting...');
    });

    dc.addEventListener('message', (ev) => {
      if (this.dc !== dc || this.intentionalClose || typeof ev.data !== 'string') {
        return;
      }
      const raw = ev.data;
      if (raw.length === 0) return;

      // Fast path pong (`Q<ts>`)
      if (raw.charCodeAt(0) === 81 /* 'Q' */) {
        this.lastPongMs = Date.now();
        const sentMs = Number(raw.slice(1));
        if (Number.isFinite(sentMs)) {
          const rtt = Math.max(0, Math.round(performance.now() - sentMs));
          this.callbacks.onMetrics?.(rtt, this.routeKind);
        }
        return;
      }

      if (raw.charCodeAt(0) !== 123 /* '{' */) return;
      let msg: HostToPhoneMessage | null = null;
      try {
        msg = JSON.parse(raw) as HostToPhoneMessage;
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      if (msg.type === 'welcome') {
        this.connected = true;
        this.retryCount = 0;
        this.lastPongMs = Date.now();
        this.closeSignalingSocketOnly();
        window.setTimeout(() => {
          if (this.isConnected && !this.routeKind) {
            void this.detectRouteKind();
          }
        }, 500);
        this.startPingLoop();
        this.sendPing();
        this.callbacks.onStateChange(
          'connected',
          msg.appTitle || 'XR Blocks Spatial Studio'
        );
        return;
      }

      if (msg.type === 'rejected') {
        this.intentionalClose = true;
        this.cleanupConnection();
        this.callbacks.onStateChange('error', msg.reason || 'Pairing rejected.');
        return;
      }

      if (msg.type === 'target') {
        this.callbacks.onTargetChange?.(msg.focused, msg.label);
      }
    });

    try {
      const offer = await pc.createOffer();
      if (this.pc !== pc || this.intentionalClose) return;
      await pc.setLocalDescription(offer);
      if (this.pc !== pc || this.intentionalClose) return;

      this.sendSignal({
        type: 'OFFER',
        dst: this.hostPeerId,
        payload: {
          sdp: {type: 'offer', sdp: offer.sdp ?? ''},
          type: 'data',
          connectionId: connectionIdFor(this.localPeerId, this.hostPeerId),
          label: DATA_CHANNEL_LABEL,
          reliable: true,
          serialization: 'binary',
          browser: 'chrome',
        },
      });
    } catch {
      if (this.pc === pc && !this.intentionalClose) {
        this.scheduleRetry('WebRTC setup failed — retrying...');
      }
    }
  }

  private async handleAnswer(sdp: RTCSessionDescriptionInit): Promise<void> {
    if (!this.pc || this.pc.remoteDescription) return;
    try {
      await this.pc.setRemoteDescription({type: 'answer', sdp: sdp.sdp ?? ''});
      for (const c of this.pendingIce) {
        try {
          await this.pc.addIceCandidate(c);
        } catch {
          // ignore
        }
      }
      this.pendingIce = [];
    } catch {
      this.scheduleRetry('Handshake error — retrying...');
    }
  }

  private async handleCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    if (!this.pc) return;
    if (!this.pc.remoteDescription) {
      this.pendingIce.push(candidate);
      return;
    }
    try {
      await this.pc.addIceCandidate(candidate);
    } catch {
      // ignore
    }
  }

  private closeSignalingSocketOnly(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
  }

  private startPingLoop(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
    }
    this.pingTimer = window.setInterval(() => {
      if (!this.isConnected) return;
      if (Date.now() - this.lastPongMs > DC_STALE_TIMEOUT_MS) {
        this.scheduleRetry('Connection timed out — reconnecting...');
        return;
      }
      this.sendPing();
    }, DC_PING_INTERVAL_MS);
  }

  private sendSignal(payload: Record<string, unknown>): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify(payload));
    } catch {
      // ignore
    }
  }

  private scheduleRetry(detail: string): void {
    if (this.intentionalClose) return;
    this.cleanupConnection();
    this.retryCount++;
    const delayMs = Math.min(1000 + this.retryCount * 600, 5000);
    this.callbacks.onStateChange('reconnecting', detail);
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      if (!this.intentionalClose && this.code) {
        this.localPeerId = buildPhonePeerId(this.code);
        this.openSignalingAndOffer();
      }
    }, delayMs);
  }

  private cleanupConnection(): void {
    this.connected = false;
    this.routeKind = '';
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.handshakeTimer !== null) {
      window.clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
    if (this.retryTimer !== null) {
      window.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    try {
      this.dc?.close();
    } catch {
      // ignore
    }
    try {
      this.pc?.close();
    } catch {
      // ignore
    }
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
    this.dc = null;
    this.pc = null;
    this.ws = null;
    this.pendingIce = [];
  }
}

function parseSignal(raw: unknown): SignalEnvelope | null {
  try {
    if (typeof raw === 'string') {
      return JSON.parse(raw) as SignalEnvelope;
    }
    if (raw instanceof ArrayBuffer) {
      return JSON.parse(new TextDecoder().decode(raw)) as SignalEnvelope;
    }
  } catch {
    return null;
  }
  return null;
}

function guessDeviceLabel(): string {
  const ua = navigator.userAgent || '';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) return 'Android';
  if (/Macintosh/i.test(ua)) return 'Mac';
  if (/Windows/i.test(ua)) return 'Windows';
  return 'Phone';
}
