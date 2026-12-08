export const PAIRING_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const PAIRING_CODE_LENGTH = 6;

export interface KeyModifiers {
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
}

export type PhoneToHostMessage =
  | {
      type: 'hello';
      code: string;
      deviceLabel?: string;
    }
  | {
      type: 'text';
      text: string;
    }
  | {
      type: 'key';
      key: string;
      modifiers?: KeyModifiers;
    };

export type HostToPhoneMessage =
  | {
      type: 'welcome';
      appTitle: string;
    }
  | {
      type: 'rejected';
      reason: string;
    }
  | {
      type: 'target';
      focused: boolean;
      label: string;
    };

/**
 * Ultra-compact fast-path wire encoding for zero-latency keystrokes:
 * - `T<text>`         : printable character or paste (2 bytes for single char!)
 * - `K<mask>:<key>`   : special key + 3-bit modifier mask (bit0=shift, bit1=ctrl, bit2=meta)
 * - `P<ms>` / `Q<ms>` : ping / pong for live RTT measurement
 * - `{...}`           : JSON control frame (hello / welcome / target / rejected)
 */
export function encodeFastText(text: string): string {
  return `T${text}`;
}

export function encodeFastKey(key: string, mod?: KeyModifiers): string {
  const mask =
    (mod?.shiftKey ? 1 : 0) |
    (mod?.ctrlKey ? 2 : 0) |
    (mod?.metaKey ? 4 : 0);
  return `K${mask}:${key}`;
}

export function decodeFastKeyModifiers(maskChar: string): KeyModifiers | undefined {
  const mask = Number(maskChar);
  if (!mask) return undefined;
  return {
    shiftKey: (mask & 1) !== 0,
    ctrlKey: (mask & 2) !== 0,
    metaKey: (mask & 4) !== 0,
  };
}

export function generatePairingCode(): string {
  const bytes = new Uint8Array(PAIRING_CODE_LENGTH);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += PAIRING_CODE_ALPHABET[bytes[i] & 31];
  }
  return out;
}

export function normalizePairingCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, PAIRING_CODE_LENGTH);
}

export function isValidPairingCode(code: string): boolean {
  return /^[A-HJ-NP-Z2-9]{6}$/.test(code);
}

export function formatPairingCode(code: string): string {
  const clean = normalizePairingCode(code);
  if (clean.length <= 3) return clean;
  return `${clean.slice(0, 3)}-${clean.slice(3)}`;
}

export function buildHostPeerId(code: string): string {
  return `xbstudio_v2_${normalizePairingCode(code)}_host`;
}

export function buildPhonePeerId(code: string): string {
  const bytes = new Uint8Array(4);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const suffix = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `xbstudio_v2_${normalizePairingCode(code)}_p_${suffix}`;
}

/**
 * Builds a GitHub-Pages-safe static URL (`./?phone=1#code=XXXXXX`).
 */
export function buildPhoneCompanionUrl(code: string): string {
  const url = new URL('./', window.location.href);
  url.search = '?phone=1';
  url.hash = `code=${normalizePairingCode(code)}`;
  return url.href;
}

export function isPhoneCompanionRoute(): boolean {
  const params = new URLSearchParams(window.location.search);
  if (params.get('phone') === '1' || params.has('phone')) return true;
  const hash = window.location.hash.replace(/^#/, '');
  if (hash.startsWith('phone') || new URLSearchParams(hash).has('code')) {
    return params.get('phone') !== '0';
  }
  return false;
}

export function readInitialPairingCodeFromLocation(): string {
  const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const fromHash = hashParams.get('code');
  if (fromHash) return normalizePairingCode(fromHash);
  const searchParams = new URLSearchParams(window.location.search);
  const fromSearch = searchParams.get('code');
  if (fromSearch) return normalizePairingCode(fromSearch);
  return '';
}
