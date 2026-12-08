export const MAX_ASSET_FILE_BYTES = 50 * 1024 * 1024; // 50 MB

export type ProjectFileKind = 'code' | 'model' | 'image' | 'data';

export interface ProjectFileEntry {
  id: string;
  name: string;
  folderPath: string; // '' = project root, 'models', 'scripts/helpers', etc.
  mimeType: string;
  size: number;
  kind: ProjectFileKind;
  blobUrl: string;
  textContent?: string;
  sourceUrl?: string;
  isMain?: boolean;
  addedAt: number;
}

interface PersistedFileRecord {
  id: string;
  name: string;
  folderPath?: string;
  mimeType: string;
  size: number;
  kind: ProjectFileKind;
  blob?: Blob;
  textContent?: string;
  sourceUrl?: string;
  addedAt: number;
}

type StoreListener = () => void;

const IDB_NAME = 'xb_spatial_studio_files_v1';
const IDB_STORE = 'files';
const FOLDERS_STORAGE_KEY = 'xb_spatial_studio_folders_v1';

export function normalizeFolderPath(raw: string): string {
  return raw
    .split('/')
    .map((s) => s.trim().replace(/[^a-zA-Z0-9._ -]/g, ''))
    .filter((s) => s.length > 0 && s !== '.' && s !== '..')
    .join('/');
}

export function getParentFolderPath(path: string): string {
  const norm = normalizeFolderPath(path);
  if (!norm) return '';
  const idx = norm.lastIndexOf('/');
  return idx === -1 ? '' : norm.slice(0, idx);
}

export function inferFileKind(name: string, mimeType = ''): ProjectFileKind {
  const lower = name.toLowerCase();
  if (
    /\.(glb|gltf|spz|obj|fbx|usdz)$/.test(lower) ||
    mimeType.includes('gltf') ||
    mimeType.includes('model/')
  ) {
    return 'model';
  }
  if (
    /\.(png|jpe?g|webp|gif|svg|bmp|avif)$/.test(lower) ||
    mimeType.startsWith('image/')
  ) {
    return 'image';
  }
  if (
    /\.(js|mjs|cjs|ts|json|css|html|txt|md|glsl|vert|frag)$/.test(lower) ||
    mimeType.startsWith('text/') ||
    mimeType.includes('javascript') ||
    mimeType.includes('json')
  ) {
    return 'code';
  }
  return 'data';
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function nextId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function openFilesDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, {keyPath: 'id'});
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function persistRecord(record: PersistedFileRecord): Promise<void> {
  const db = await openFilesDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function deletePersistedRecord(id: string): Promise<void> {
  const db = await openFilesDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function loadAllPersistedRecords(): Promise<PersistedFileRecord[]> {
  const db = await openFilesDb();
  if (!db) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () =>
        resolve(
          Array.isArray(req.result) ? (req.result as PersistedFileRecord[]) : []
        );
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

function loadSavedFolders(): string[] {
  try {
    const raw = localStorage.getItem(FOLDERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is string => typeof x === 'string')
      .map(normalizeFolderPath)
      .filter(Boolean);
  } catch {
    return [];
  }
}

function persistFolders(folders: Set<string>): void {
  try {
    localStorage.setItem(
      FOLDERS_STORAGE_KEY,
      JSON.stringify(Array.from(folders).sort())
    );
  } catch {
    // Ignore storage quota errors.
  }
}

/**
 * Manages the active project's folders and files (`main.js`, custom scripts,
 * and imported models/images/assets) with IndexedDB persistence.
 */
export class ProjectFileStore {
  private projectFiles: ProjectFileEntry[] = [];
  private readonly folders = new Set<string>(loadSavedFolders());
  private readonly listeners = new Set<StoreListener>();

  subscribe(listener: StoreListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  getProjectFiles(): ProjectFileEntry[] {
    return [...this.projectFiles];
  }

  getFileById(id: string): ProjectFileEntry | undefined {
    return this.projectFiles.find((f) => f.id === id);
  }

  updateCodeFileContent(id: string, nextCode: string): ProjectFileEntry | null {
    const file = this.projectFiles.find((f) => f.id === id);
    if (!file) return null;
    const blob = new Blob([nextCode], {type: file.mimeType || 'text/javascript'});
    file.textContent = nextCode;
    file.size = blob.size;
    if (!file.isMain) {
      if (file.blobUrl.startsWith('blob:')) {
        URL.revokeObjectURL(file.blobUrl);
      }
      file.blobUrl = URL.createObjectURL(blob);
      void persistRecord({
        id: file.id,
        name: file.name,
        folderPath: file.folderPath,
        mimeType: file.mimeType,
        size: file.size,
        kind: file.kind,
        blob,
        textContent: nextCode,
        sourceUrl: file.sourceUrl,
        addedAt: file.addedAt,
      });
    }
    this.emit();
    return file;
  }

  getFoldersIn(parentPath: string): Array<{name: string; fullPath: string}> {
    const normParent = normalizeFolderPath(parentPath);
    const prefix = normParent ? `${normParent}/` : '';
    const direct = new Map<string, string>();

    const register = (path: string) => {
      const norm = normalizeFolderPath(path);
      if (!norm) return;
      if (prefix && !norm.startsWith(prefix)) return;
      const remainder = prefix ? norm.slice(prefix.length) : norm;
      if (!remainder) return;
      const firstSeg = remainder.split('/')[0];
      if (!firstSeg) return;
      const fullPath = prefix ? `${prefix}${firstSeg}` : firstSeg;
      direct.set(firstSeg.toLowerCase(), fullPath);
    };

    for (const f of this.folders) register(f);
    for (const file of this.projectFiles) {
      if (file.folderPath) register(file.folderPath);
    }

    return Array.from(direct.values())
      .sort((a, b) => a.localeCompare(b))
      .map((fullPath) => ({
        name: fullPath.split('/').pop() ?? fullPath,
        fullPath,
      }));
  }

  getFilesIn(folderPath: string): ProjectFileEntry[] {
    const norm = normalizeFolderPath(folderPath);
    return this.projectFiles
      .filter((f) => normalizeFolderPath(f.folderPath) === norm)
      .sort((a, b) => {
        if (a.isMain && !b.isMain) return -1;
        if (!a.isMain && b.isMain) return 1;
        return a.name.localeCompare(b.name);
      });
  }

  createFolder(parentPath: string, desiredName?: string): string {
    const normParent = normalizeFolderPath(parentPath);
    const existingNames = new Set(
      this.getFoldersIn(normParent).map((f) => f.name.toLowerCase())
    );
    let base = normalizeFolderPath(desiredName ?? '').split('/')[0] || 'Folder';
    let candidate = base;
    let counter = 2;
    while (existingNames.has(candidate.toLowerCase())) {
      candidate = `${base}_${counter++}`;
    }
    const fullPath = normParent ? `${normParent}/${candidate}` : candidate;
    this.folders.add(fullPath);
    persistFolders(this.folders);
    this.emit();
    return fullPath;
  }

  deleteFolder(folderPath: string): boolean {
    const norm = normalizeFolderPath(folderPath);
    if (!norm) return false;
    const prefix = `${norm}/`;

    // Protect main.js by moving it back to root if it was inside this folder
    for (const file of this.projectFiles) {
      const fp = normalizeFolderPath(file.folderPath);
      if (fp === norm || fp.startsWith(prefix)) {
        if (file.isMain) {
          file.folderPath = '';
        }
      }
    }

    // Remove all non-main files inside this folder subtree
    const toRemove = this.projectFiles.filter((f) => {
      if (f.isMain) return false;
      const fp = normalizeFolderPath(f.folderPath);
      return fp === norm || fp.startsWith(prefix);
    });
    for (const f of toRemove) {
      if (f.blobUrl.startsWith('blob:')) {
        URL.revokeObjectURL(f.blobUrl);
      }
      void deletePersistedRecord(f.id);
    }
    this.projectFiles = this.projectFiles.filter(
      (f) => !toRemove.some((r) => r.id === f.id)
    );

    // Remove folder and nested subfolders
    for (const existing of Array.from(this.folders)) {
      if (existing === norm || existing.startsWith(prefix)) {
        this.folders.delete(existing);
      }
    }
    persistFolders(this.folders);
    this.emit();
    return true;
  }

  createCodeFile(folderPath: string, desiredName?: string): ProjectFileEntry {
    const normFolder = normalizeFolderPath(folderPath);
    const existingNames = new Set(
      this.getFilesIn(normFolder).map((f) => f.name.toLowerCase())
    );
    let base = (desiredName ?? 'script').trim().replace(/\.js$/i, '') || 'script';
    let fileName = `${base}.js`;
    let counter = 2;
    while (existingNames.has(fileName.toLowerCase())) {
      fileName = `${base}_${counter++}.js`;
    }

    const starterCode = [
      "import * as THREE from 'three';",
      "import * as xb from 'xrblocks';",
      '',
      'export class CustomScript extends xb.Script {',
      '  init() {',
      '    const box = new THREE.Mesh(',
      '      new THREE.BoxGeometry(0.24, 0.24, 0.24),',
      '      new THREE.MeshStandardMaterial({color: 0x60a5fa, roughness: 0.4, metalness: 0.2})',
      '    );',
      '    box.position.set(0, 1.35, -1.0);',
      '    this.add(box);',
      '  }',
      '}',
      '',
    ].join('\n');

    const blob = new Blob([starterCode], {type: 'text/javascript'});
    const entry: ProjectFileEntry = {
      id: nextId('script'),
      name: fileName,
      folderPath: normFolder,
      mimeType: 'text/javascript',
      size: blob.size,
      kind: 'code',
      blobUrl: URL.createObjectURL(blob),
      textContent: starterCode,
      addedAt: Date.now(),
    };

    if (normFolder) {
      this.folders.add(normFolder);
      persistFolders(this.folders);
    }
    this.projectFiles.push(entry);
    void persistRecord({
      id: entry.id,
      name: entry.name,
      folderPath: entry.folderPath,
      mimeType: entry.mimeType,
      size: entry.size,
      kind: entry.kind,
      blob,
      textContent: starterCode,
      addedAt: entry.addedAt,
    });
    this.emit();
    return entry;
  }

  moveFileToFolder(fileId: string, targetFolderPath: string): boolean {
    const file = this.projectFiles.find((f) => f.id === fileId);
    if (!file) return false;
    const normTarget = normalizeFolderPath(targetFolderPath);
    if (normalizeFolderPath(file.folderPath) === normTarget) return false;
    file.folderPath = normTarget;
    if (normTarget) {
      this.folders.add(normTarget);
      persistFolders(this.folders);
    }
    if (!file.isMain) {
      void this.repersistFileMetadata(file);
    }
    this.emit();
    return true;
  }

  moveFolderToFolder(sourcePath: string, targetParentPath: string): boolean {
    const normSrc = normalizeFolderPath(sourcePath);
    const normParent = normalizeFolderPath(targetParentPath);
    if (!normSrc) return false;
    // Prevent moving a folder into itself or its own descendant
    if (normParent === normSrc || normParent.startsWith(`${normSrc}/`)) {
      return false;
    }
    const leaf = normSrc.split('/').pop() ?? normSrc;
    const nextPath = normParent ? `${normParent}/${leaf}` : leaf;
    if (nextPath === normSrc) return false;

    const srcPrefix = `${normSrc}/`;
    const nextFolders = new Set<string>();
    for (const f of this.folders) {
      if (f === normSrc) nextFolders.add(nextPath);
      else if (f.startsWith(srcPrefix)) {
        nextFolders.add(`${nextPath}/${f.slice(srcPrefix.length)}`);
      } else {
        nextFolders.add(f);
      }
    }
    nextFolders.add(nextPath);
    this.folders.clear();
    for (const f of nextFolders) this.folders.add(f);
    persistFolders(this.folders);

    for (const file of this.projectFiles) {
      const fp = normalizeFolderPath(file.folderPath);
      if (fp === normSrc) {
        file.folderPath = nextPath;
        if (!file.isMain) void this.repersistFileMetadata(file);
      } else if (fp.startsWith(srcPrefix)) {
        file.folderPath = `${nextPath}/${fp.slice(srcPrefix.length)}`;
        if (!file.isMain) void this.repersistFileMetadata(file);
      }
    }

    this.emit();
    return true;
  }

  renameFile(fileId: string, desiredName: string): boolean {
    const file = this.projectFiles.find((f) => f.id === fileId);
    if (!file) return false;
    const clean = desiredName
      .trim()
      .replace(/[\x00-\x1f<>:"/\\|?*]/g, '_')
      .slice(0, 96);
    if (!clean || clean === file.name) return false;

    const siblings = this.getFilesIn(file.folderPath);
    if (
      siblings.some(
        (other) =>
          other.id !== file.id &&
          other.name.toLowerCase() === clean.toLowerCase()
      )
    ) {
      return false;
    }

    file.name = clean;
    file.kind = inferFileKind(clean, file.mimeType);
    if (!file.isMain) {
      void this.repersistFileMetadata(file);
    }
    this.emit();
    return true;
  }

  renameFolder(sourcePath: string, desiredName: string): string | null {
    const normSrc = normalizeFolderPath(sourcePath);
    if (!normSrc) return null;
    const leaf = normalizeFolderPath(desiredName).split('/')[0];
    if (!leaf) return null;

    const parent = getParentFolderPath(normSrc);
    const nextPath = parent ? `${parent}/${leaf}` : leaf;
    if (nextPath === normSrc) return null;

    const siblings = this.getFoldersIn(parent);
    if (
      siblings.some(
        (s) =>
          s.fullPath !== normSrc &&
          s.name.toLowerCase() === leaf.toLowerCase()
      )
    ) {
      return null;
    }

    const srcPrefix = `${normSrc}/`;
    const nextFolders = new Set<string>();
    for (const f of this.folders) {
      if (f === normSrc) nextFolders.add(nextPath);
      else if (f.startsWith(srcPrefix)) {
        nextFolders.add(`${nextPath}/${f.slice(srcPrefix.length)}`);
      } else {
        nextFolders.add(f);
      }
    }
    nextFolders.add(nextPath);
    this.folders.clear();
    for (const f of nextFolders) this.folders.add(f);
    persistFolders(this.folders);

    for (const file of this.projectFiles) {
      const fp = normalizeFolderPath(file.folderPath);
      if (fp === normSrc) {
        file.folderPath = nextPath;
        if (!file.isMain) void this.repersistFileMetadata(file);
      } else if (fp.startsWith(srcPrefix)) {
        file.folderPath = `${nextPath}/${fp.slice(srcPrefix.length)}`;
        if (!file.isMain) void this.repersistFileMetadata(file);
      }
    }

    this.emit();
    return nextPath;
  }

  private async repersistFileMetadata(file: ProjectFileEntry): Promise<void> {
    const db = await openFilesDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        const store = tx.objectStore(IDB_STORE);
        const getReq = store.get(file.id);
        getReq.onsuccess = () => {
          const existing = getReq.result as PersistedFileRecord | undefined;
          if (existing) {
            existing.folderPath = file.folderPath;
            existing.name = file.name;
            store.put(existing);
          }
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async loadPersistedFiles(): Promise<void> {
    const records = await loadAllPersistedRecords();
    if (records.length === 0) return;

    let added = false;
    records.sort((a, b) => a.addedAt - b.addedAt);
    for (const rec of records) {
      if (this.projectFiles.some((f) => f.id === rec.id)) continue;
      let blobUrl = rec.sourceUrl ?? '';
      if (rec.blob instanceof Blob) {
        blobUrl = URL.createObjectURL(rec.blob);
      }
      if (!blobUrl && rec.textContent === undefined) continue;
      const folderPath = normalizeFolderPath(rec.folderPath ?? '');
      if (folderPath) this.folders.add(folderPath);
      this.projectFiles.push({
        id: rec.id,
        name: rec.name,
        folderPath,
        mimeType: rec.mimeType,
        size: rec.size,
        kind: rec.kind,
        blobUrl,
        textContent: rec.textContent,
        sourceUrl: rec.sourceUrl,
        addedAt: rec.addedAt,
      });
      added = true;
    }

    if (added) {
      persistFolders(this.folders);
      this.emit();
    }
  }

  setMainFile(name: string, code: string, sourceUrl?: string): void {
    const baseName = name.trim() || 'main.js';
    const cleanName = baseName.endsWith('.js') ? baseName : `${baseName}.js`;
    const size = new Blob([code], {type: 'text/javascript'}).size;
    const existing = this.projectFiles.find((f) => f.isMain);
    if (existing) {
      existing.name = cleanName;
      existing.textContent = code;
      existing.size = size;
      existing.sourceUrl = sourceUrl;
      existing.addedAt = Date.now();
    } else {
      this.projectFiles.unshift({
        id: 'main_app_js',
        name: cleanName,
        folderPath: '',
        mimeType: 'text/javascript',
        size,
        kind: 'code',
        blobUrl: '',
        textContent: code,
        sourceUrl,
        isMain: true,
        addedAt: Date.now(),
      });
    }
    this.emit();
  }

  removeProjectFile(id: string): boolean {
    const idx = this.projectFiles.findIndex((f) => f.id === id && !f.isMain);
    if (idx === -1) return false;
    const [removed] = this.projectFiles.splice(idx, 1);
    if (removed.blobUrl.startsWith('blob:')) {
      URL.revokeObjectURL(removed.blobUrl);
    }
    void deletePersistedRecord(id);
    this.emit();
    return true;
  }

  /**
   * Stores a local file or blob imported from the device file picker,
   * clipboard, or drag-and-drop, persists it in IndexedDB, and adds it
   * directly into the specified folder.
   */
  async addLocalBlob(
    name: string,
    blob: Blob,
    folderPath = '',
    mimeType?: string
  ): Promise<ProjectFileEntry> {
    if (blob.size > MAX_ASSET_FILE_BYTES) {
      throw new Error(
        `"${name}" (${formatFileSize(blob.size)}) exceeds the 50 MB asset limit.`
      );
    }
    const cleanName = name.trim() || 'imported_asset';
    return this.storeBlobFile(
      cleanName,
      mimeType || blob.type || 'application/octet-stream',
      blob,
      normalizeFolderPath(folderPath)
    );
  }

  /**
   * Downloads an asset directly from an HTTPS/data URL (automatically
   * converting GitHub `/blob/` links to raw URLs) and stores it in the
   * specified project folder with IndexedDB persistence.
   */
  async importAssetFromUrl(
    rawUrl: string,
    folderPath = ''
  ): Promise<ProjectFileEntry> {
    const normalizedUrl = normalizeDirectAssetUrl(rawUrl);
    if (!normalizedUrl) {
      throw new Error('Enter a valid https:// or data: asset URL.');
    }

    const res = await fetch(normalizedUrl);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} while downloading asset.`);
    }

    const contentLength = Number(res.headers.get('content-length') ?? '0');
    if (contentLength > MAX_ASSET_FILE_BYTES) {
      throw new Error(
        `Asset (${formatFileSize(contentLength)}) exceeds the 50 MB limit.`
      );
    }

    const blob = await res.blob();
    if (blob.size > MAX_ASSET_FILE_BYTES) {
      throw new Error(
        `Asset (${formatFileSize(blob.size)}) exceeds the 50 MB limit.`
      );
    }

    const mimeType =
      blob.type ||
      res.headers.get('content-type')?.split(';')[0]?.trim() ||
      'application/octet-stream';
    const fileName = deriveFileNameFromUrl(
      normalizedUrl,
      mimeType,
      res.headers.get('content-disposition')
    );

    const entry = await this.storeBlobFile(
      fileName,
      mimeType,
      blob,
      normalizeFolderPath(folderPath)
    );
    entry.sourceUrl = normalizedUrl;
    return entry;
  }

  /**
   * Adds or replaces a non-main project file from raw bytes (used when opening
   * a repository from GitHub).
   */
  async importProjectFile(
    relativePath: string,
    bytes: Uint8Array,
    mimeType?: string
  ): Promise<ProjectFileEntry> {
    const cleanPath = relativePath.replace(/^\/+/, '');
    const slashIdx = cleanPath.lastIndexOf('/');
    const folderPath =
      slashIdx === -1 ? '' : normalizeFolderPath(cleanPath.slice(0, slashIdx));
    const fileName =
      slashIdx === -1 ? cleanPath : cleanPath.slice(slashIdx + 1);
    const resolvedMime = mimeType || 'application/octet-stream';
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy], {type: resolvedMime});
    return this.storeBlobFile(fileName, resolvedMime, blob, folderPath);
  }

  /**
   * Removes all non-main files and folders (used before importing a fresh
   * GitHub repository project).
   */
  clearNonMainFiles(): void {
    const toRemove = this.projectFiles.filter((f) => !f.isMain);
    for (const f of toRemove) {
      if (f.blobUrl.startsWith('blob:')) {
        URL.revokeObjectURL(f.blobUrl);
      }
      void deletePersistedRecord(f.id);
    }
    this.projectFiles = this.projectFiles.filter((f) => f.isMain);
    this.folders.clear();
    persistFolders(this.folders);
    this.emit();
  }

  /**
   * Reads raw bytes for any project file (text or binary) for ZIP export or
   * GitHub commits.
   */
  async readFileBytes(entry: ProjectFileEntry): Promise<Uint8Array> {
    if (entry.textContent !== undefined) {
      return new TextEncoder().encode(entry.textContent);
    }
    if (entry.blobUrl) {
      const res = await fetch(entry.blobUrl);
      if (res.ok) {
        return new Uint8Array(await res.arrayBuffer());
      }
    }
    return new Uint8Array(0);
  }

  private async storeBlobFile(
    name: string,
    mimeType: string,
    blob: Blob,
    folderPath = ''
  ): Promise<ProjectFileEntry> {
    const kind = inferFileKind(name, mimeType);
    let textContent: string | undefined;
    if (kind === 'code') {
      try {
        textContent = await blob.text();
      } catch {
        textContent = undefined;
      }
    }

    const normFolder = normalizeFolderPath(folderPath);
    if (normFolder) {
      this.folders.add(normFolder);
      persistFolders(this.folders);
    }

    const blobUrl = URL.createObjectURL(blob);
    const entry: ProjectFileEntry = {
      id: nextId('proj'),
      name,
      folderPath: normFolder,
      mimeType,
      size: blob.size,
      kind,
      blobUrl,
      textContent,
      addedAt: Date.now(),
    };
    this.projectFiles.push(entry);
    void persistRecord({
      id: entry.id,
      name: entry.name,
      folderPath: entry.folderPath,
      mimeType: entry.mimeType,
      size: entry.size,
      kind: entry.kind,
      blob,
      textContent,
      addedAt: entry.addedAt,
    });
    this.emit();
    return entry;
  }

  dispose(): void {
    for (const file of this.projectFiles) {
      if (file.blobUrl.startsWith('blob:')) {
        URL.revokeObjectURL(file.blobUrl);
      }
    }
    this.listeners.clear();
  }
}

export function normalizeDirectAssetUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('data:') || trimmed.startsWith('blob:')) {
    return trimmed;
  }

  let parsed: URL;
  try {
    parsed = new URL(
      /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
    );
  } catch {
    return null;
  }

  // Convert github.com/<owner>/<repo>/blob/<ref>/<path> -> raw.githubusercontent.com
  if (parsed.hostname === 'github.com') {
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length >= 5 && parts[2] === 'blob') {
      const [owner, repo, , ref, ...rest] = parts;
      return `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${rest.join('/')}`;
    }
  }

  // Convert dropbox share links to direct download
  if (parsed.hostname === 'www.dropbox.com') {
    parsed.hostname = 'dl.dropboxusercontent.com';
    parsed.searchParams.delete('dl');
    return parsed.toString();
  }

  return parsed.toString();
}

function extensionForMime(mime: string): string {
  const m = mime.toLowerCase();
  if (m.includes('gltf-binary')) return '.glb';
  if (m.includes('gltf+json')) return '.gltf';
  if (m === 'image/png') return '.png';
  if (m === 'image/jpeg') return '.jpg';
  if (m === 'image/webp') return '.webp';
  if (m === 'image/gif') return '.gif';
  if (m === 'image/svg+xml') return '.svg';
  if (m.includes('javascript')) return '.js';
  if (m.includes('json')) return '.json';
  if (m.startsWith('text/')) return '.txt';
  return '.bin';
}

function deriveFileNameFromUrl(
  urlStr: string,
  mimeType: string,
  contentDisposition: string | null
): string {
  if (contentDisposition) {
    const match = contentDisposition.match(
      /filename\*?=(?:UTF-8''|")?([^";\n]+)"?/i
    );
    if (match?.[1]) {
      try {
        const decoded = decodeURIComponent(match[1].trim());
        if (decoded) return decoded.replace(/[/\\]/g, '_');
      } catch {
        return match[1].trim().replace(/[/\\]/g, '_');
      }
    }
  }

  if (!urlStr.startsWith('data:')) {
    try {
      const parsed = new URL(urlStr);
      const segments = parsed.pathname.split('/').filter(Boolean);
      const last = segments[segments.length - 1];
      if (last) {
        const decoded = decodeURIComponent(last).replace(/[/\\]/g, '_');
        if (decoded.includes('.')) return decoded;
        return `${decoded}${extensionForMime(mimeType)}`;
      }
    } catch {
      // Fall through to default name
    }
  }

  return `asset_${Date.now().toString(36)}${extensionForMime(mimeType)}`;
}
