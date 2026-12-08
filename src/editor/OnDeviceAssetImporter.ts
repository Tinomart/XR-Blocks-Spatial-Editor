import * as xb from 'xrblocks';

import {
  formatFileSize,
  MAX_ASSET_FILE_BYTES,
  type ProjectFileEntry,
  type ProjectFileStore,
} from '../runtime/ProjectFileStore';

// CRITICAL for Android / Android XR Chrome (`SelectFileDialog.java`):
// Chromium checks `noSpecificType() = (mFileTypes.size() != 1 || contains("*/*"))`.
// Passing empty accept, `*/*`, or multiple comma-separated types makes
// `noSpecificType() == true`, which causes Chromium to attach Camera, Camcorder,
// Sound Recorder, and Gallery intents (`ACTION_CHOOSER`).
// Passing a single non-media extension that is NOT in Android's `MimeTypeMap`
// (`.xrblocks`) makes `noSpecificType() == false` and `shouldShowImageTypes() == false`
// (skipping Camera/PhotoPicker completely), while `convertToSupportedMimeTypes()`
// resolves empty and falls back to `Intent.ACTION_GET_CONTENT` with `type = "*/*"`,
// opening the system Files viewer directly with ALL file types selectable.
const ANDROID_FILES_VIEWER_ACCEPT = '.xrblocks';

function isAndroidDevice(): boolean {
  return /Android/i.test(navigator.userAgent || '');
}

interface OpenFilePickerHandle {
  getFile: () => Promise<File>;
}

type ShowOpenFilePickerFn = (options?: {
  multiple?: boolean;
  excludeAcceptAllOption?: boolean;
}) => Promise<OpenFilePickerHandle[]>;

export interface OnDeviceImporterCallbacks {
  getTargetFolder: () => string;
  onFilesImported: (entries: ProjectFileEntry[]) => void;
  onStatus: (message: string, isError?: boolean) => void;
}

/**
 * Clean, on-device asset importer for Android XR, Quest, and Desktop.
 *
 * Opens the system File Viewer directly so the user can pick any file
 * (3D models, images, audio, scripts) without Camera or Photo/Media choosers.
 */
export class OnDeviceAssetImporter {
  private readonly store: ProjectFileStore;
  private readonly callbacks: OnDeviceImporterCallbacks;
  private readonly filesInput: HTMLInputElement;

  private overlayEl: HTMLDivElement | null = null;
  private overlayListEl: HTMLDivElement | null = null;
  private overlayStatusEl: HTMLDivElement | null = null;
  private overlayFolderEl: HTMLDivElement | null = null;
  private targetFolderForPicker = '';
  private dragDepth = 0;
  private dropBannerEl: HTMLDivElement | null = null;

  constructor(store: ProjectFileStore, callbacks: OnDeviceImporterCallbacks) {
    this.store = store;
    this.callbacks = callbacks;

    this.filesInput = this.createHiddenInput(
      isAndroidDevice() ? ANDROID_FILES_VIEWER_ACCEPT : ''
    );

    window.addEventListener('dragenter', this.handleWindowDragEnter);
    window.addEventListener('dragover', this.handleWindowDragOver);
    window.addEventListener('dragleave', this.handleWindowDragLeave);
    window.addEventListener('drop', this.handleWindowDrop);
  }

  private createHiddenInput(accept: string): HTMLInputElement {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    if (accept) {
      input.accept = accept;
    }
    input.style.display = 'none';
    input.addEventListener('change', () => {
      const files = input.files ? Array.from(input.files) : [];
      input.value = '';
      if (files.length > 0) {
        void this.importLocalFiles(files, this.targetFolderForPicker);
      }
    });
    document.body.appendChild(input);
    return input;
  }

  private async triggerSystemFileBrowser(): Promise<void> {
    const pickerFn = (
      window as unknown as {showOpenFilePicker?: ShowOpenFilePickerFn}
    ).showOpenFilePicker;
    if (typeof pickerFn === 'function') {
      try {
        const handles = await pickerFn({
          multiple: true,
          excludeAcceptAllOption: false,
        });
        const files = await Promise.all(handles.map((h) => h.getFile()));
        if (files.length > 0) {
          await this.importLocalFiles(files, this.targetFolderForPicker);
        }
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        // Fall through to <input type="file"> if File System Access API is blocked.
      }
    }
    this.filesInput.click();
  }

  /**
   * Triggers native on-device file import.
   * - In 2D / Desktop mode: opens the native OS file picker immediately.
   * - In immersive WebXR: exits XR cleanly (preserving scene, code, and files)
   *   and shows the high-contrast 2D On-Device Asset Importer so Android XR's
   *   native file picker works reliably with a 1-tap Return to XR button.
   */
  async openDeviceFilePicker(folderPath?: string): Promise<void> {
    const targetFolder = folderPath ?? this.callbacks.getTargetFolder();
    this.targetFolderForPicker = targetFolder;

    const xrManager = xb.core.renderer?.xr;
    const activeSession = xrManager?.isPresenting
      ? xrManager.getSession?.() ?? null
      : null;

    if (activeSession) {
      this.callbacks.onStatus(
        'Opening device file picker on 2D screen (your project stays saved)...'
      );
      try {
        await activeSession.end();
      } catch {
        // Continue showing 2D importer even if session already ended.
      }
      this.show2DOverlay(targetFolder);
      return;
    }

    const hasNativePicker =
      typeof (window as unknown as {showOpenFilePicker?: ShowOpenFilePickerFn})
        .showOpenFilePicker === 'function';
    if (hasNativePicker) {
      try {
        await this.triggerSystemFileBrowser();
        return;
      } catch {
        // Fall through to 2D overlay.
      }
    }

    this.show2DOverlay(targetFolder);
  }

  /**
   * Imports either a copied image or a copied asset URL from the device clipboard.
   */
  async importFromClipboard(folderPath?: string): Promise<ProjectFileEntry[]> {
    const targetFolder = folderPath ?? this.callbacks.getTargetFolder();
    const imported: ProjectFileEntry[] = [];

    // 1. Check for binary image items on the clipboard first
    if (navigator.clipboard && typeof navigator.clipboard.read === 'function') {
      try {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const imgType = item.types.find((t) => t.startsWith('image/'));
          if (imgType) {
            const blob = await item.getType(imgType);
            const ext = imgType.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
            const name = `clipboard_${Date.now().toString(36)}.${ext}`;
            const entry = await this.store.addLocalBlob(
              name,
              blob,
              targetFolder,
              imgType
            );
            imported.push(entry);
          }
        }
        if (imported.length > 0) {
          this.notifyImported(imported);
          return imported;
        }
      } catch {
        // Fall through to readText if binary clipboard permission wasn't granted.
      }
    }

    // 2. Fall back to clipboard text (asset URL or raw code/JSON)
    if (
      navigator.clipboard &&
      typeof navigator.clipboard.readText === 'function'
    ) {
      let text = '';
      try {
        text = (await navigator.clipboard.readText()).trim();
      } catch {
        this.callbacks.onStatus(
          'Clipboard access blocked. Paste the URL into the URL field with Ctrl+V.',
          true
        );
        return [];
      }

      if (!text) {
        this.callbacks.onStatus('Clipboard is empty.', true);
        return [];
      }

      if (
        /^https?:\/\//i.test(text) ||
        text.startsWith('data:') ||
        /^github\.com\//i.test(text)
      ) {
        this.callbacks.onStatus('Downloading asset from clipboard URL...');
        try {
          const entry = await this.store.importAssetFromUrl(text, targetFolder);
          this.notifyImported([entry]);
          return [entry];
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.callbacks.onStatus(`URL import failed: ${msg}`, true);
          return [];
        }
      }

      this.callbacks.onStatus(
        'Clipboard text is not an image or asset URL.',
        true
      );
      return [];
    }

    this.callbacks.onStatus(
      'Clipboard API unavailable in this browser. Use the URL bar or Import button.',
      true
    );
    return [];
  }

  async importLocalFiles(
    files: File[],
    folderPath?: string
  ): Promise<ProjectFileEntry[]> {
    const targetFolder = folderPath ?? this.callbacks.getTargetFolder();
    const imported: ProjectFileEntry[] = [];
    const errors: string[] = [];

    for (const file of files) {
      if (file.size > MAX_ASSET_FILE_BYTES) {
        errors.push(
          `${file.name} (${formatFileSize(file.size)}) exceeds 50 MB limit`
        );
        continue;
      }
      try {
        const entry = await this.store.addLocalBlob(
          file.name,
          file,
          targetFolder,
          file.type || undefined
        );
        imported.push(entry);
      } catch (err) {
        errors.push(
          `${file.name}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    if (imported.length > 0) {
      this.notifyImported(imported);
    }

    if (errors.length > 0) {
      const msg = errors.join(' | ');
      this.callbacks.onStatus(msg, true);
      this.setOverlayStatus(msg, true);
    } else if (imported.length > 0) {
      const summary =
        imported.length === 1
          ? `Imported ${imported[0].name} (${formatFileSize(imported[0].size)}) into /${targetFolder}`
          : `Imported ${imported.length} files into /${targetFolder}`;
      this.setOverlayStatus(summary, false);
    }

    this.appendOverlayEntries(imported);
    return imported;
  }

  private notifyImported(entries: ProjectFileEntry[]): void {
    this.callbacks.onFilesImported(entries);
    if (entries.length === 1) {
      const e = entries[0];
      this.callbacks.onStatus(
        `Imported ${e.name} (${formatFileSize(e.size)}) into /${e.folderPath}`
      );
    } else if (entries.length > 1) {
      this.callbacks.onStatus(
        `Imported ${entries.length} files into /${entries[0].folderPath}`
      );
    }
  }

  private show2DOverlay(targetFolder: string): void {
    if (!this.overlayEl) {
      this.build2DOverlay();
    }
    if (!this.overlayEl) return;
    if (this.overlayFolderEl) {
      this.overlayFolderEl.textContent = `Target folder: /${targetFolder}`;
    }
    if (this.overlayListEl) {
      this.overlayListEl.innerHTML = '';
    }
    this.setOverlayStatus(
      'Pick any file — 3D models, images, audio, or code (up to 50 MB each). Files save automatically.',
      false
    );
    this.overlayEl.style.display = 'flex';
  }

  private hide2DOverlay(): void {
    if (this.overlayEl) {
      this.overlayEl.style.display = 'none';
    }
  }

  private setOverlayStatus(message: string, isError: boolean): void {
    if (!this.overlayStatusEl) return;
    this.overlayStatusEl.textContent = message;
    this.overlayStatusEl.style.color = isError ? '#fca5a5' : '#93c5fd';
  }

  private appendOverlayEntries(entries: ProjectFileEntry[]): void {
    if (!this.overlayListEl || entries.length === 0) return;
    for (const entry of entries) {
      const row = document.createElement('div');
      Object.assign(row.style, {
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        padding: '10px 14px',
        borderRadius: '10px',
        background: 'rgba(255,255,255,0.06)',
        border: '1px solid rgba(255,255,255,0.1)',
        fontSize: '14px',
        color: '#f1f3f8',
      });
      const left = document.createElement('span');
      left.textContent = `${entry.name}`;
      const right = document.createElement('span');
      right.textContent = `${entry.kind.toUpperCase()} · ${formatFileSize(entry.size)}`;
      right.style.color = '#9ca3af';
      right.style.fontSize = '12px';
      row.append(left, right);
      this.overlayListEl.prepend(row);
    }
  }

  private async resumeXRSession(): Promise<void> {
    this.hide2DOverlay();
    // Click XR Blocks' built-in Enter XR button if present so WebXR resumes cleanly
    const xrBtn = document.querySelector(
      'button[aria-label*="XR" i], button[aria-label*="AR" i], button[aria-label*="VR" i], #XRButton, .xr-button'
    ) as HTMLButtonElement | null;
    if (xrBtn && !xrBtn.disabled) {
      xrBtn.click();
      return;
    }
    // Fallback: look for any button whose label says Start / Enter XR / AR / VR
    const allButtons = Array.from(document.querySelectorAll('button'));
    const match = allButtons.find((btn) =>
      /\b(enter|start)\s*(xr|ar|vr)\b/i.test(btn.textContent ?? '')
    );
    if (match && !match.disabled) {
      match.click();
    }
  }

  private build2DOverlay(): void {
    const backdrop = document.createElement('div');
    backdrop.id = 'xb-ondevice-asset-importer';
    Object.assign(backdrop.style, {
      position: 'fixed',
      inset: '0',
      display: 'none',
      alignItems: 'center',
      justifyContent: 'center',
      background: 'rgba(10, 11, 16, 0.86)',
      backdropFilter: 'blur(12px)',
      zIndex: '99999',
      fontFamily: 'Inter, system-ui, -apple-system, sans-serif',
      padding: '20px',
    });

    const card = document.createElement('div');
    Object.assign(card.style, {
      width: 'min(540px, 100%)',
      maxHeight: '88vh',
      overflowY: 'auto',
      background: '#161820',
      border: '1px solid rgba(255,255,255,0.14)',
      borderRadius: '20px',
      padding: '24px',
      boxShadow: '0 24px 64px rgba(0,0,0,0.65)',
      display: 'flex',
      flexDirection: 'column',
      gap: '14px',
      color: '#f1f3f8',
    });

    const header = document.createElement('div');
    Object.assign(header.style, {
      display: 'flex',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: '12px',
    });
    const title = document.createElement('div');
    title.textContent = 'Import Assets from Device';
    Object.assign(title.style, {fontSize: '20px', fontWeight: '700'});
    const closeBtn = document.createElement('button');
    closeBtn.textContent = 'Close';
    Object.assign(closeBtn.style, {
      padding: '8px 14px',
      borderRadius: '10px',
      border: '1px solid rgba(255,255,255,0.16)',
      background: 'rgba(255,255,255,0.06)',
      color: '#e2e8f0',
      fontSize: '13px',
      fontWeight: '600',
      cursor: 'pointer',
    });
    closeBtn.onclick = () => this.hide2DOverlay();
    header.append(title, closeBtn);

    const folderEl = document.createElement('div');
    Object.assign(folderEl.style, {
      fontSize: '13px',
      color: '#9ca3af',
    });

    const actionsRow = document.createElement('div');
    Object.assign(actionsRow.style, {
      display: 'flex',
      flexWrap: 'wrap',
      gap: '10px',
    });

    const pickBtn = document.createElement('button');
    pickBtn.textContent = 'Browse Files';
    Object.assign(pickBtn.style, {
      flex: '1 1 200px',
      padding: '14px 18px',
      borderRadius: '12px',
      border: '0',
      background: '#e4e7ef',
      color: '#111318',
      fontSize: '15px',
      fontWeight: '700',
      cursor: 'pointer',
    });
    pickBtn.onclick = () => void this.triggerSystemFileBrowser();

    const pasteBtn = document.createElement('button');
    pasteBtn.textContent = 'Paste Clipboard';
    Object.assign(pasteBtn.style, {
      flex: '1 1 140px',
      padding: '14px 16px',
      borderRadius: '12px',
      border: '1px solid rgba(255,255,255,0.18)',
      background: 'rgba(255,255,255,0.08)',
      color: '#f1f3f8',
      fontSize: '14px',
      fontWeight: '600',
      cursor: 'pointer',
    });
    pasteBtn.onclick = () =>
      void this.importFromClipboard(this.targetFolderForPicker);

    actionsRow.append(pickBtn, pasteBtn);

    const statusEl = document.createElement('div');
    Object.assign(statusEl.style, {
      fontSize: '13px',
      lineHeight: '1.45',
      padding: '10px 12px',
      borderRadius: '10px',
      background: 'rgba(255,255,255,0.04)',
      color: '#93c5fd',
    });

    const listEl = document.createElement('div');
    Object.assign(listEl.style, {
      display: 'flex',
      flexDirection: 'column',
      gap: '8px',
    });

    const returnBtn = document.createElement('button');
    returnBtn.textContent = 'Return to XR';
    Object.assign(returnBtn.style, {
      width: '100%',
      padding: '14px 18px',
      borderRadius: '12px',
      border: '0',
      background: '#3b82f6',
      color: '#ffffff',
      fontSize: '15px',
      fontWeight: '700',
      cursor: 'pointer',
      marginTop: '4px',
    });
    returnBtn.onclick = () => void this.resumeXRSession();

    card.append(header, folderEl, actionsRow, statusEl, listEl, returnBtn);
    backdrop.append(card);
    document.body.appendChild(backdrop);

    this.overlayEl = backdrop;
    this.overlayFolderEl = folderEl;
    this.overlayStatusEl = statusEl;
    this.overlayListEl = listEl;
  }

  private ensureDropBanner(): HTMLDivElement {
    if (this.dropBannerEl) return this.dropBannerEl;
    const banner = document.createElement('div');
    Object.assign(banner.style, {
      position: 'fixed',
      inset: '16px',
      display: 'none',
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: '20px',
      border: '2px dashed rgba(147, 197, 253, 0.85)',
      background: 'rgba(15, 23, 42, 0.78)',
      color: '#f8fafc',
      fontFamily: 'Inter, system-ui, -apple-system, sans-serif',
      fontSize: '20px',
      fontWeight: '700',
      pointerEvents: 'none',
      zIndex: '100000',
    });
    banner.textContent = 'Drop assets here to import into Project Files';
    document.body.appendChild(banner);
    this.dropBannerEl = banner;
    return banner;
  }

  private readonly handleWindowDragEnter = (e: DragEvent): void => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    this.dragDepth++;
    this.ensureDropBanner().style.display = 'flex';
  };

  private readonly handleWindowDragOver = (e: DragEvent): void => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  };

  private readonly handleWindowDragLeave = (e: DragEvent): void => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    this.dragDepth = Math.max(0, this.dragDepth - 1);
    if (this.dragDepth === 0 && this.dropBannerEl) {
      this.dropBannerEl.style.display = 'none';
    }
  };

  private readonly handleWindowDrop = (e: DragEvent): void => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    this.dragDepth = 0;
    if (this.dropBannerEl) {
      this.dropBannerEl.style.display = 'none';
    }
    const files = Array.from(e.dataTransfer.files);
    void this.importLocalFiles(files);
  };

  dispose(): void {
    window.removeEventListener('dragenter', this.handleWindowDragEnter);
    window.removeEventListener('dragover', this.handleWindowDragOver);
    window.removeEventListener('dragleave', this.handleWindowDragLeave);
    window.removeEventListener('drop', this.handleWindowDrop);
    this.filesInput.remove();
    this.overlayEl?.remove();
    this.dropBannerEl?.remove();
  }
}
