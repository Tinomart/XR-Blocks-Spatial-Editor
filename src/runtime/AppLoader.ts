import {BUILTIN_URL_APPS, getLocalAppByUrl} from '../templates/starterApps';
import type {LoadedApp} from '../types';

function inferTitleFromCode(code: string, fallbackUrl: string): string {
  const titleMatch = code.match(/setAppTitle\(\s*['"`]([^'"`]+)['"`]\s*\)/);
  if (titleMatch?.[1]) return titleMatch[1];

  const classMatch = code.match(/class\s+([A-Za-z0-9_]+)\s+extends\s+xb\./);
  if (classMatch?.[1]) return classMatch[1];

  const clean = fallbackUrl.split('?')[0].split('#')[0];
  const segments = clean.split('/').filter(Boolean);
  const last = segments[segments.length - 1] ?? 'XR App';
  if (last === 'main.js' || last === 'index.html' || last === 'index.js') {
    return segments[segments.length - 2] ?? 'XR App';
  }
  return last.replace(/\.(js|mjs|html)$/i, '');
}

function resolveUrl(inputUrl: string): string {
  const trimmed = inputUrl.trim();
  if (trimmed.startsWith('local://')) return trimmed;
  try {
    return new URL(trimmed, window.location.href).href;
  } catch {
    return trimmed;
  }
}

export async function loadAppFromUrl(rawUrl: string): Promise<LoadedApp> {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('Enter an XR Blocks app URL to load.');
  }

  if (trimmed.startsWith('local://')) {
    const localApp = getLocalAppByUrl(trimmed);
    if (!localApp || !localApp.code) {
      throw new Error(`Saved app not found for URL: ${trimmed}`);
    }
    return {
      id: localApp.id,
      title: localApp.title,
      url: localApp.url,
      baseUrl: window.location.origin + '/',
      code: localApp.code,
      isLocal: true,
    };
  }

  const preset = BUILTIN_URL_APPS.find(
    (item) => item.url === trimmed || resolveUrl(item.url) === resolveUrl(trimmed)
  );
  const resolved = resolveUrl(trimmed);

  const response = await fetch(resolved, {cache: 'no-store'});
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} fetching ${trimmed}`);
  }

  const contentType = response.headers.get('content-type') ?? '';
  const body = await response.text();
  const looksLikeHtml =
    contentType.includes('text/html') ||
    /\.html?($|\?)/i.test(resolved) ||
    /^\s*<!doctype\s+html/i.test(body) ||
    /^\s*<html[\s>]/i.test(body);

  if (!looksLikeHtml) {
    return {
      id: preset?.id ?? `url-${Date.now()}`,
      title: preset?.title ?? inferTitleFromCode(body, trimmed),
      url: trimmed,
      baseUrl: new URL('./', resolved).href,
      code: body,
      isLocal: false,
    };
  }

  const doc = new DOMParser().parseFromString(body, 'text/html');
  const htmlTitle = doc.querySelector('title')?.textContent?.trim();
  const moduleScripts = Array.from(
    doc.querySelectorAll('script[type="module"]')
  );

  let entryScriptUrl = resolved;
  let code = '';

  const externalModule = moduleScripts.find((el) => el.getAttribute('src'));
  if (externalModule) {
    const src = externalModule.getAttribute('src')!;
    const scriptUrl = new URL(src, resolved).href;
    const jsRes = await fetch(scriptUrl, {cache: 'no-store'});
    if (!jsRes.ok) {
      throw new Error(`HTTP ${jsRes.status} fetching module ${src}`);
    }
    code = await jsRes.text();
    entryScriptUrl = scriptUrl;
  } else {
    const inlineModule = moduleScripts.find(
      (el) => (el.textContent ?? '').trim().length > 0
    );
    if (!inlineModule) {
      throw new Error('No <script type="module"> entry found in HTML page.');
    }
    code = inlineModule.textContent ?? '';
  }

  return {
    id: preset?.id ?? `url-${Date.now()}`,
    title:
      preset?.title ??
      (htmlTitle && htmlTitle !== 'Document'
        ? htmlTitle.replace(/\s*\|\s*XR Blocks.*$/i, '')
        : inferTitleFromCode(code, trimmed)),
    url: trimmed,
    baseUrl: new URL('./', entryScriptUrl).href,
    code,
    isLocal: false,
  };
}
