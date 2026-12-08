import {
  formatPairingCode,
  isValidPairingCode,
  normalizePairingCode,
  readInitialPairingCodeFromLocation,
} from './PhoneProtocol';
import {
  PhoneClientSession,
  type PhoneConnectionPhase,
  type TransportRouteKind,
} from './PhoneRelayTransport';

const LAST_CODE_KEY = 'xb_studio_phone_last_code_v1';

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

const SPECIAL_KEYS = new Set([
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
  'Escape',
]);

const CODE_FALLBACK: Record<string, readonly [string, string]> = {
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

const KEYCODE_FALLBACK: Record<number, string> = {
  8: 'Backspace',
  9: 'Tab',
  13: 'Enter',
  27: 'Escape',
  32: ' ',
  33: 'PageUp',
  34: 'PageDown',
  35: 'End',
  36: 'Home',
  37: 'ArrowLeft',
  38: 'ArrowUp',
  39: 'ArrowRight',
  40: 'ArrowDown',
  46: 'Delete',
};

function resolveFallbackKey(
  code: string,
  shiftKey: boolean,
  keyCode: number
): string | null {
  if (code) {
    if (SPECIAL_KEYS.has(code)) return code;
    if (code.length === 4 && code.startsWith('Key')) {
      const ch = code[3];
      return shiftKey ? ch.toUpperCase() : ch.toLowerCase();
    }
    const pair = CODE_FALLBACK[code];
    if (pair) return shiftKey ? pair[1] : pair[0];
  }
  return KEYCODE_FALLBACK[keyCode] ?? null;
}

function isAltGrOrOption(e: KeyboardEvent): boolean {
  if (
    (typeof e.getModifierState === 'function' && e.getModifierState('AltGraph')) ||
    (e.ctrlKey && e.altKey)
  ) {
    return true;
  }
  return (
    e.altKey &&
    !e.ctrlKey &&
    !e.metaKey &&
    e.key.length === 1 &&
    !/^[a-zA-Z0-9]$/.test(e.key)
  );
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function loadRememberedCode(): string {
  try {
    return normalizePairingCode(sessionStorage.getItem(LAST_CODE_KEY) ?? '');
  } catch {
    return '';
  }
}

function saveRememberedCode(code: string): void {
  try {
    if (code) sessionStorage.setItem(LAST_CODE_KEY, code);
  } catch {
    // ignore
  }
}

/**
 * Minimal, zero-latency Bluetooth Keyboard Relay page.
 *
 * Once connected, hides all pairing controls and listens directly on `window`
 * `keydown` + `paste`—zero text boxes to tap into, zero DOM mutations per key,
 * zero extra buttons. Every keystroke fires synchronously onto the WebRTC
 * DataChannel the microsecond the key is pressed.
 */
export function mountPhoneCompanionPage(): void {
  document.title = 'XR Keyboard Relay';

  document.documentElement.style.userSelect = 'none';
  document.body.style.userSelect = 'none';
  document.body.style.margin = '0';
  document.body.style.background = '#0b0e14';
  document.body.style.color = '#f1f5f9';
  document.body.style.fontFamily =
    'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

  const root = document.getElementById('root') ?? document.body;
  root.innerHTML = '';

  const styleEl = document.createElement('style');
  styleEl.textContent = `
    * { box-sizing: border-box; }
    .kb-wrap {
      min-height: 100dvh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
    }
    .kb-card {
      width: 100%;
      max-width: 420px;
      padding: 24px;
      border-radius: 18px;
      background: #141925;
      border: 1px solid rgba(148, 163, 184, 0.18);
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .kb-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .kb-title {
      font-size: 18px;
      font-weight: 700;
      letter-spacing: -0.01em;
    }
    .kb-pill {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      padding: 5px 11px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
      background: rgba(148, 163, 184, 0.16);
      color: #cbd5e1;
      white-space: nowrap;
    }
    .kb-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #64748b;
    }
    .kb-pill.connected { background: rgba(34, 197, 94, 0.18); color: #86efac; }
    .kb-pill.connected .kb-dot { background: #22c55e; }
    .kb-pill.connecting { background: rgba(56, 189, 248, 0.18); color: #7dd3fc; }
    .kb-pill.connecting .kb-dot { background: #38bdf8; }
    .kb-pill.error { background: rgba(239, 68, 68, 0.18); color: #fca5a5; }
    .kb-pill.error .kb-dot { background: #ef4444; }
    .kb-row {
      display: flex;
      gap: 8px;
    }
    .kb-code {
      flex: 1;
      min-width: 0;
      height: 48px;
      padding: 0 14px;
      border-radius: 12px;
      border: 1px solid rgba(148, 163, 184, 0.28);
      background: #0b0f18;
      color: #f8fafc;
      font-size: 20px;
      font-weight: 700;
      letter-spacing: 0.18em;
      text-transform: uppercase;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      outline: none;
      user-select: text;
    }
    .kb-code:focus {
      border-color: #38bdf8;
    }
    .kb-btn {
      height: 48px;
      padding: 0 20px;
      border-radius: 12px;
      border: 1px solid rgba(148, 163, 184, 0.2);
      background: #2563eb;
      color: #ffffff;
      font-size: 15px;
      font-weight: 600;
      cursor: pointer;
    }
    .kb-btn.disconnect {
      width: 100%;
      height: 44px;
      background: rgba(239, 68, 68, 0.16);
      border-color: rgba(239, 68, 68, 0.42);
      color: #fecaca;
    }
    .kb-status-box {
      padding: 16px;
      border-radius: 12px;
      background: #0b0f18;
      border: 1px solid rgba(34, 197, 94, 0.28);
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .kb-active-title {
      font-size: 15px;
      font-weight: 600;
      color: #e2e8f0;
    }
    .kb-meta {
      font-size: 13px;
      color: #94a3b8;
    }
    .kb-hidden { display: none !important; }
  `;
  document.head.appendChild(styleEl);

  const initialCode =
    readInitialPairingCodeFromLocation() || loadRememberedCode();

  const wrap = document.createElement('div');
  wrap.className = 'kb-wrap';
  wrap.innerHTML = `
    <div class="kb-card">
      <div class="kb-top">
        <div class="kb-title">XR Keyboard Relay</div>
        <div class="kb-pill" id="kb-pill">
          <span class="kb-dot"></span>
          <span id="kb-pill-text">Offline</span>
        </div>
      </div>

      <div id="kb-pair-view" style="display:flex;flex-direction:column;gap:12px;">
        <div class="kb-row">
          <input
            id="kb-code-input"
            class="kb-code"
            type="text"
            maxlength="7"
            autocomplete="off"
            autocorrect="off"
            autocapitalize="characters"
            spellcheck="false"
            placeholder="ABC-123"
            value="${escapeHtml(initialCode ? formatPairingCode(initialCode) : '')}"
          />
          <button id="kb-connect-btn" class="kb-btn" type="button">Connect</button>
        </div>
        <div class="kb-meta" id="kb-pair-detail">Enter the 6-character code from your headset.</div>
      </div>

      <div id="kb-live-view" class="kb-hidden" style="display:flex;flex-direction:column;gap:14px;">
        <div class="kb-status-box">
          <div class="kb-active-title" id="kb-target">Ready — start typing on your keyboard</div>
          <div class="kb-meta" id="kb-metrics">Direct keyboard relay active</div>
        </div>
        <button id="kb-disconnect-btn" class="kb-btn disconnect" type="button">Disconnect</button>
      </div>
    </div>
  `;
  root.appendChild(wrap);

  const pillEl = wrap.querySelector('#kb-pill') as HTMLDivElement;
  const pillTextEl = wrap.querySelector('#kb-pill-text') as HTMLSpanElement;
  const pairView = wrap.querySelector('#kb-pair-view') as HTMLDivElement;
  const liveView = wrap.querySelector('#kb-live-view') as HTMLDivElement;
  const codeInput = wrap.querySelector('#kb-code-input') as HTMLInputElement;
  const connectBtn = wrap.querySelector('#kb-connect-btn') as HTMLButtonElement;
  const pairDetailEl = wrap.querySelector('#kb-pair-detail') as HTMLDivElement;
  const targetEl = wrap.querySelector('#kb-target') as HTMLDivElement;
  const metricsEl = wrap.querySelector('#kb-metrics') as HTMLDivElement;
  const disconnectBtn = wrap.querySelector('#kb-disconnect-btn') as HTMLButtonElement;

  let wakeLock: {release?: () => Promise<void>} | null = null;
  const requestWakeLock = async () => {
    try {
      const nav = navigator as Navigator & {
        wakeLock?: {request: (type: 'screen') => Promise<{release?: () => Promise<void>}>};
      };
      if (nav.wakeLock && !wakeLock) {
        wakeLock = await nav.wakeLock.request('screen');
      }
    } catch {
      // Ignore if unsupported or denied
    }
  };
  const releaseWakeLock = () => {
    if (wakeLock?.release) {
      void wakeLock.release().catch(() => {});
    }
    wakeLock = null;
  };

  const renderState = (phase: PhoneConnectionPhase, detail: string) => {
    pillEl.className = 'kb-pill';
    if (phase === 'connected') {
      pillEl.classList.add('connected');
      pillTextEl.textContent = 'Connected';
      pairView.classList.add('kb-hidden');
      liveView.classList.remove('kb-hidden');
      codeInput.blur();
      void requestWakeLock();
    } else if (phase === 'connecting' || phase === 'reconnecting') {
      pillEl.classList.add('connecting');
      pillTextEl.textContent =
        phase === 'reconnecting' ? 'Reconnecting' : 'Connecting';
      pairView.classList.remove('kb-hidden');
      liveView.classList.add('kb-hidden');
      pairDetailEl.textContent = detail;
    } else if (phase === 'error') {
      pillEl.classList.add('error');
      pillTextEl.textContent = 'Error';
      pairView.classList.remove('kb-hidden');
      liveView.classList.add('kb-hidden');
      pairDetailEl.textContent = detail;
      releaseWakeLock();
    } else {
      pillTextEl.textContent = 'Offline';
      pairView.classList.remove('kb-hidden');
      liveView.classList.add('kb-hidden');
      pairDetailEl.textContent = detail;
      releaseWakeLock();
    }
  };

  const client = new PhoneClientSession({
    onStateChange: (phase, detail) => {
      renderState(phase, detail);
      if (phase === 'connected') {
        saveRememberedCode(client.currentCode);
      }
    },
    onTargetChange: (focused, label) => {
      targetEl.textContent = focused
        ? `Typing into: ${label || 'XR Field'}`
        : 'Connected — focus any field in XR to type';
    },
    onMetrics: (rttMs: number, route: TransportRouteKind) => {
      const routeSuffix = route ? ` • ${route}` : '';
      metricsEl.textContent = `Latency: ${rttMs} ms${routeSuffix}`;
    },
  });

  // Zero-DOM-overhead direct hardware keyboard relay on `window`!
  window.addEventListener(
    'keydown',
    (e: KeyboardEvent) => {
      if (!client.isConnected) return;
      if (document.activeElement === codeInput) return;

      let key = e.key;
      if (MODIFIER_ONLY_KEYS.has(key) || key === 'Dead') return;

      if (!key || key === 'Unidentified' || key === 'Process' || e.keyCode === 229) {
        const fallback = resolveFallbackKey(e.code, e.shiftKey, e.keyCode);
        if (!fallback) return;
        key = fallback;
      }

      const altGr = isAltGrOrOption(e);
      const isShortcutMod = (e.ctrlKey || e.metaKey) && !altGr;

      // Let Ctrl/Cmd+V fire native paste event so clipboard text relays cleanly
      if (isShortcutMod && key.toLowerCase() === 'v') {
        return;
      }

      e.preventDefault();
      e.stopPropagation();

      if (isShortcutMod) {
        const lower = key.toLowerCase();
        if (lower === 'a') {
          client.sendKeyFast('SelectAll');
          return;
        }
        client.sendKeyFast(key, {
          shiftKey: e.shiftKey,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
        });
        return;
      }

      if (key.length === 1 && (!e.altKey || altGr)) {
        client.sendTextFast(key);
        return;
      }

      if (SPECIAL_KEYS.has(key)) {
        client.sendKeyFast(key, {
          shiftKey: e.shiftKey,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
        });
      }
    },
    true
  );

  window.addEventListener(
    'paste',
    (e: ClipboardEvent) => {
      if (!client.isConnected) return;
      if (document.activeElement === codeInput) return;
      const text = e.clipboardData?.getData('text/plain');
      if (text) {
        e.preventDefault();
        client.sendTextFast(text.replace(/\r\n?/g, '\n'));
      }
    },
    true
  );

  const doConnect = () => {
    const clean = normalizePairingCode(codeInput.value);
    codeInput.value = formatPairingCode(clean);
    if (!isValidPairingCode(clean)) {
      renderState('error', 'Enter all 6 characters shown in the headset.');
      return;
    }
    client.connect(clean);
  };

  connectBtn.addEventListener('click', doConnect);
  disconnectBtn.addEventListener('click', () => client.disconnect());

  codeInput.addEventListener('input', () => {
    const clean = normalizePairingCode(codeInput.value);
    const formatted = formatPairingCode(clean);
    if (codeInput.value !== formatted) {
      codeInput.value = formatted;
    }
  });

  codeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      doConnect();
    }
  });

  if (isValidPairingCode(initialCode)) {
    client.connect(initialCode);
  }

  window.addEventListener('beforeunload', () => {
    releaseWakeLock();
    client.dispose();
  });
}
