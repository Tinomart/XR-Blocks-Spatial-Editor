import {zipSync} from 'fflate';

import type {ProjectFileStore} from './ProjectFileStore';

export interface ExportedProjectFile {
  path: string;
  bytes: Uint8Array;
}

export interface ProjectExportOptions {
  title: string;
  mainFileName: string;
  mainCode: string;
  store: ProjectFileStore;
}

const textEncoder = new TextEncoder();

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function slugifyProjectName(title: string): string {
  const clean = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return clean || 'xr-project';
}

export function sanitizeRelativePath(rawPath: string): string {
  return rawPath
    .split('/')
    .map((seg) => seg.trim().replace(/[\x00-\x1f<>:"\\|?*]/g, '_'))
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
    .join('/');
}

/**
 * Generates a standalone, zero-build `index.html` using an ES module importmap
 * so the exported XR Blocks project runs directly on GitHub Pages or any static
 * HTTPS host without requiring npm or a build pipeline.
 */
export function buildStandaloneIndexHtml(
  title: string,
  mainFileName: string
): string {
  const safeTitle = escapeHtml(title.trim() || 'XR Blocks App');
  const safeEntry = encodeURI(mainFileName.replace(/^\/+/, ''));

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${safeTitle}</title>
    <style>
      html,
      body {
        margin: 0;
        padding: 0;
        width: 100%;
        height: 100%;
        overflow: hidden;
        background: #0e1015;
      }
    </style>
    <script type="importmap">
      {
        "imports": {
          "three": "https://cdn.jsdelivr.net/npm/three@0.186.0/build/three.module.js",
          "three/addons/": "https://cdn.jsdelivr.net/npm/three@0.186.0/examples/jsm/",
          "xrblocks": "https://cdn.jsdelivr.net/npm/xrblocks@0.25.0/build/xrblocks.js"
        }
      }
    </script>
  </head>
  <body>
    <script type="module" src="./${safeEntry}"></script>
  </body>
</html>
`;
}

export function buildProjectReadme(title: string, mainFileName: string): string {
  const cleanTitle = title.trim() || 'XR Blocks App';
  return [
    `# ${cleanTitle}`,
    '',
    'Created with XR Blocks Spatial Studio.',
    '',
    '## Run Live',
    '- Host this repository directly on **GitHub Pages** (Settings -> Pages -> Deploy from branch root `/`).',
    `- Entry script: \`${mainFileName}\` (loaded via \`index.html\` with zero build step).`,
    '- Open the HTTPS URL on your Android XR headset browser and enter XR.',
    '',
  ].join('\n');
}

/**
 * Collects the active main script, all folders/files from `ProjectFileStore`,
 * and generates standalone `index.html` + `README.md` if not already present.
 */
export async function buildStandaloneProjectBundle(
  options: ProjectExportOptions
): Promise<ExportedProjectFile[]> {
  const filesByPath = new Map<string, Uint8Array>();

  const cleanMainName =
    sanitizeRelativePath(options.mainFileName || 'main.js') || 'main.js';
  filesByPath.set(cleanMainName, textEncoder.encode(options.mainCode));

  const storeFiles = options.store.getProjectFiles();
  for (const entry of storeFiles) {
    if (entry.isMain) continue;
    const rawRel = entry.folderPath
      ? `${entry.folderPath}/${entry.name}`
      : entry.name;
    const relPath = sanitizeRelativePath(rawRel);
    if (!relPath || relPath === cleanMainName) continue;
    const bytes = await options.store.readFileBytes(entry);
    filesByPath.set(relPath, bytes);
  }

  if (!filesByPath.has('index.html')) {
    filesByPath.set(
      'index.html',
      textEncoder.encode(
        buildStandaloneIndexHtml(options.title, cleanMainName)
      )
    );
  }

  if (!filesByPath.has('README.md')) {
    filesByPath.set(
      'README.md',
      textEncoder.encode(buildProjectReadme(options.title, cleanMainName))
    );
  }

  return Array.from(filesByPath.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, bytes]) => ({path, bytes}));
}

/**
 * Packages the entire active XR project into a runnable `.zip` archive and
 * triggers a browser download (100% client-side, zero backend).
 */
export async function exportProjectAsZip(
  options: ProjectExportOptions
): Promise<{fileName: string; fileCount: number; sizeBytes: number}> {
  const bundle = await buildStandaloneProjectBundle(options);
  const zipInput: Record<string, Uint8Array> = {};
  for (const item of bundle) {
    zipInput[item.path] = item.bytes;
  }

  const zipped = zipSync(zipInput, {level: 6});
  const zipCopy = new Uint8Array(zipped.byteLength);
  zipCopy.set(zipped);
  const blob = new Blob([zipCopy], {type: 'application/zip'});
  const fileName = `${slugifyProjectName(options.title)}.zip`;

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);

  return {
    fileName,
    fileCount: bundle.length,
    sizeBytes: zipped.byteLength,
  };
}
