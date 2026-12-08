import {
  type ExportedProjectFile,
  sanitizeRelativePath,
} from './ProjectExporter';

export interface GitHubUserInfo {
  login: string;
  name: string | null;
  htmlUrl: string;
}

export interface GitHubRepoSummary {
  fullName: string;
  owner: string;
  name: string;
  defaultBranch: string;
  isPrivate: boolean;
  hasPages: boolean;
  htmlUrl: string;
}

export interface GitHubOpenedProject {
  owner: string;
  repo: string;
  branch: string;
  title: string;
  mainFileName: string;
  mainCode: string;
  otherFiles: Array<{
    path: string;
    bytes: Uint8Array;
    mimeType: string;
  }>;
}

export interface GitHubPublishResult {
  owner: string;
  repo: string;
  branch: string;
  commitSha: string;
  repoUrl: string;
  pagesUrl: string;
  pagesEnabled: boolean;
}

const GITHUB_API = 'https://api.github.com';
const VALID_SLUG = /^[A-Za-z0-9._-]{1,100}$/;
const MAX_OPEN_FILES = 40;
const MAX_OPEN_FILE_BYTES = 50 * 1024 * 1024;

function guessMimeFromPath(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith('.js') || lower.endsWith('.mjs')) return 'text/javascript';
  if (lower.endsWith('.ts')) return 'text/typescript';
  if (lower.endsWith('.json')) return 'application/json';
  if (lower.endsWith('.html')) return 'text/html';
  if (lower.endsWith('.css')) return 'text/css';
  if (lower.endsWith('.md') || lower.endsWith('.txt')) return 'text/plain';
  if (lower.endsWith('.glb')) return 'model/gltf-binary';
  if (lower.endsWith('.gltf')) return 'model/gltf+json';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  return 'application/octet-stream';
}

function encodeBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    let chunkStr = '';
    for (let j = 0; j < slice.length; j++) {
      chunkStr += String.fromCharCode(slice[j]);
    }
    binary += chunkStr;
  }
  return btoa(binary);
}

function decodeBase64(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, '');
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function parseRepoSpec(
  rawInput: string,
  defaultOwner?: string
): {owner: string; repo: string} {
  let cleaned = rawInput.trim();
  // Allow pasting full https://github.com/owner/repo URLs
  cleaned = cleaned.replace(/^https?:\/\/(www\.)?github\.com\//i, '');
  cleaned = cleaned.replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');

  const parts = cleaned.split('/').filter(Boolean);
  let owner = '';
  let repo = '';

  if (parts.length === 1 && defaultOwner) {
    owner = defaultOwner.trim();
    repo = parts[0];
  } else if (parts.length >= 2) {
    owner = parts[0];
    repo = parts[1];
  }

  if (!VALID_SLUG.test(owner) || !VALID_SLUG.test(repo)) {
    throw new Error(
      'Enter a valid repository like "owner/repo" (or just "repo-name" once connected).'
    );
  }
  return {owner, repo};
}

async function githubFetch<T>(
  token: string,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const cleanToken = token.trim();
  if (!cleanToken) {
    throw new Error('Connect a GitHub token first.');
  }

  const res = await fetch(`${GITHUB_API}${path}`, {
    ...init,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${cleanToken}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(init.body ? {'Content-Type': 'application/json'} : {}),
      ...(init.headers ?? {}),
    },
  });

  if (!res.ok) {
    let detail = `GitHub HTTP ${res.status}`;
    try {
      const errBody = (await res.json()) as {
        message?: string;
        errors?: Array<{message?: string}>;
      };
      if (errBody.message) {
        detail = errBody.message;
        if (errBody.errors?.[0]?.message) {
          detail += ` (${errBody.errors[0].message})`;
        }
      }
    } catch {
      // Keep status message.
    }
    throw new Error(detail);
  }

  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

export async function validateGitHubToken(
  token: string
): Promise<GitHubUserInfo> {
  const data = await githubFetch<{
    login: string;
    name: string | null;
    html_url: string;
  }>(token, '/user');
  return {
    login: data.login,
    name: data.name,
    htmlUrl: data.html_url,
  };
}

export async function listGitHubRepos(
  token: string,
  limit = 20
): Promise<GitHubRepoSummary[]> {
  const data = await githubFetch<
    Array<{
      full_name: string;
      owner: {login: string};
      name: string;
      default_branch: string;
      private: boolean;
      has_pages: boolean;
      html_url: string;
    }>
  >(token, `/user/repos?sort=updated&per_page=${Math.min(50, limit)}&affiliation=owner,collaborator`);

  return data.map((r) => ({
    fullName: r.full_name,
    owner: r.owner.login,
    name: r.name,
    defaultBranch: r.default_branch || 'main',
    isPrivate: Boolean(r.private),
    hasPages: Boolean(r.has_pages),
    htmlUrl: r.html_url,
  }));
}

export async function createGitHubRepo(
  token: string,
  repoName: string,
  description = 'XR Blocks project built in Spatial Studio',
  isPrivate = false
): Promise<GitHubRepoSummary> {
  const cleanName = repoName.trim();
  if (!VALID_SLUG.test(cleanName)) {
    throw new Error('Repository name can only contain letters, numbers, ".", "_", or "-".');
  }

  const created = await githubFetch<{
    full_name: string;
    owner: {login: string};
    name: string;
    default_branch: string;
    private: boolean;
    has_pages: boolean;
    html_url: string;
  }>(token, '/user/repos', {
    method: 'POST',
    body: JSON.stringify({
      name: cleanName,
      description,
      private: isPrivate,
      auto_init: true,
    }),
  });

  return {
    fullName: created.full_name,
    owner: created.owner.login,
    name: created.name,
    defaultBranch: created.default_branch || 'main',
    isPrivate: Boolean(created.private),
    hasPages: Boolean(created.has_pages),
    htmlUrl: created.html_url,
  };
}

function shouldSkipRepoPath(path: string): boolean {
  const lower = path.toLowerCase();
  if (
    lower.startsWith('.git/') ||
    lower.startsWith('.github/') ||
    lower.startsWith('node_modules/') ||
    lower.startsWith('dist/') ||
    lower === '.gitignore' ||
    lower === 'package-lock.json' ||
    lower === 'bun.lock' ||
    lower === 'yarn.lock'
  ) {
    return true;
  }
  return false;
}

function scoreMainEntryCandidate(path: string): number {
  const lower = path.toLowerCase();
  if (lower === 'main.js') return 100;
  if (lower === 'app.js') return 90;
  if (lower === 'index.js') return 85;
  if (lower === 'src/main.js') return 80;
  if (lower === 'src/index.js') return 75;
  if (lower.endsWith('/main.js')) return 70;
  if (lower.endsWith('.js') || lower.endsWith('.mjs')) return 40;
  return 0;
}

export async function openGitHubRepoProject(
  token: string,
  owner: string,
  repo: string
): Promise<GitHubOpenedProject> {
  const repoInfo = await githubFetch<{
    default_branch: string;
    name: string;
  }>(token, `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`);

  const branch = repoInfo.default_branch || 'main';
  const treeResp = await githubFetch<{
    tree: Array<{
      path: string;
      type: string;
      sha: string;
      size?: number;
    }>;
  }>(
    token,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1`
  );

  const blobs = treeResp.tree.filter(
    (item) =>
      item.type === 'blob' &&
      !shouldSkipRepoPath(item.path) &&
      (item.size ?? 0) <= MAX_OPEN_FILE_BYTES
  );

  if (blobs.length === 0) {
    throw new Error('Repository has no project files yet.');
  }

  // Pick main JS entry file
  const sortedCandidates = [...blobs].sort(
    (a, b) => scoreMainEntryCandidate(b.path) - scoreMainEntryCandidate(a.path)
  );
  const mainCandidate =
    scoreMainEntryCandidate(sortedCandidates[0]?.path ?? '') > 0
      ? sortedCandidates[0]
      : null;

  const toFetch = blobs.slice(0, MAX_OPEN_FILES);
  if (mainCandidate && !toFetch.some((b) => b.path === mainCandidate.path)) {
    toFetch.unshift(mainCandidate);
  }

  const decoder = new TextDecoder();
  let mainFileName = 'main.js';
  let mainCode = '';
  const otherFiles: Array<{path: string; bytes: Uint8Array; mimeType: string}> =
    [];

  for (const item of toFetch) {
    const cleanPath = sanitizeRelativePath(item.path);
    if (!cleanPath) continue;

    const blobResp = await githubFetch<{content: string; encoding: string}>(
      token,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs/${encodeURIComponent(item.sha)}`
    );

    const bytes =
      blobResp.encoding === 'base64'
        ? decodeBase64(blobResp.content)
        : new TextEncoder().encode(blobResp.content);

    if (mainCandidate && item.path === mainCandidate.path) {
      mainFileName = cleanPath.split('/').pop() || 'main.js';
      mainCode = decoder.decode(bytes);
    } else {
      otherFiles.push({
        path: cleanPath,
        bytes,
        mimeType: guessMimeFromPath(cleanPath),
      });
    }
  }

  // Fallback: extract inline <script type="module"> from index.html if no .js file existed
  if (!mainCode) {
    const htmlEntry = otherFiles.find(
      (f) => f.path.toLowerCase() === 'index.html'
    );
    if (htmlEntry) {
      const htmlText = decoder.decode(htmlEntry.bytes);
      const doc = new DOMParser().parseFromString(htmlText, 'text/html');
      const inlineMod = Array.from(
        doc.querySelectorAll('script[type="module"]')
      ).find((el) => !el.getAttribute('src') && (el.textContent ?? '').trim());
      if (inlineMod?.textContent) {
        mainCode = inlineMod.textContent.trim();
      }
    }
  }

  if (!mainCode) {
    throw new Error(
      'No JavaScript entry file (e.g. main.js) found in this repository.'
    );
  }

  return {
    owner,
    repo,
    branch,
    title: repoInfo.name || repo,
    mainFileName,
    mainCode,
    otherFiles,
  };
}

/**
 * Commits all project files atomically using the GitHub Git Data API and
 * optionally enables GitHub Pages on the default branch root (`/`).
 */
export async function publishProjectToGitHub(params: {
  token: string;
  owner: string;
  repo: string;
  commitMessage: string;
  files: ExportedProjectFile[];
  enablePages?: boolean;
}): Promise<GitHubPublishResult> {
  const {token, owner, repo, commitMessage, files} = params;
  const encOwner = encodeURIComponent(owner);
  const encRepo = encodeURIComponent(repo);

  const repoInfo = await githubFetch<{
    default_branch: string;
    html_url: string;
    has_pages: boolean;
  }>(token, `/repos/${encOwner}/${encRepo}`);

  const branch = repoInfo.default_branch || 'main';
  const encBranch = encodeURIComponent(branch);

  // Check if the default branch already has a commit
  let parentCommitSha: string | null = null;
  let baseTreeSha: string | null = null;
  try {
    const ref = await githubFetch<{object: {sha: string}}>(
      token,
      `/repos/${encOwner}/${encRepo}/git/ref/heads/${encBranch}`
    );
    parentCommitSha = ref.object.sha;
    const commit = await githubFetch<{tree: {sha: string}}>(
      token,
      `/repos/${encOwner}/${encRepo}/git/commits/${encodeURIComponent(parentCommitSha)}`
    );
    baseTreeSha = commit.tree.sha;
  } catch {
    parentCommitSha = null;
    baseTreeSha = null;
  }

  // Create blobs for each file in the project bundle
  const treeEntries: Array<{
    path: string;
    mode: '100644';
    type: 'blob';
    sha: string;
  }> = [];

  for (const file of files) {
    const cleanPath = sanitizeRelativePath(file.path);
    if (!cleanPath) continue;
    const blobResp = await githubFetch<{sha: string}>(
      token,
      `/repos/${encOwner}/${encRepo}/git/blobs`,
      {
        method: 'POST',
        body: JSON.stringify({
          content: encodeBase64(file.bytes),
          encoding: 'base64',
        }),
      }
    );
    treeEntries.push({
      path: cleanPath,
      mode: '100644',
      type: 'blob',
      sha: blobResp.sha,
    });
  }

  // Create tree
  const treePayload: Record<string, unknown> = {tree: treeEntries};
  if (baseTreeSha) {
    treePayload.base_tree = baseTreeSha;
  }
  const createdTree = await githubFetch<{sha: string}>(
    token,
    `/repos/${encOwner}/${encRepo}/git/trees`,
    {
      method: 'POST',
      body: JSON.stringify(treePayload),
    }
  );

  // Create commit
  const createdCommit = await githubFetch<{sha: string}>(
    token,
    `/repos/${encOwner}/${encRepo}/git/commits`,
    {
      method: 'POST',
      body: JSON.stringify({
        message: commitMessage.trim() || 'Update XR project from Spatial Studio',
        tree: createdTree.sha,
        parents: parentCommitSha ? [parentCommitSha] : [],
      }),
    }
  );

  // Update or create branch ref
  if (parentCommitSha) {
    await githubFetch(
      token,
      `/repos/${encOwner}/${encRepo}/git/refs/heads/${encBranch}`,
      {
        method: 'PATCH',
        body: JSON.stringify({sha: createdCommit.sha, force: false}),
      }
    );
  } else {
    await githubFetch(token, `/repos/${encOwner}/${encRepo}/git/refs`, {
      method: 'POST',
      body: JSON.stringify({
        ref: `refs/heads/${branch}`,
        sha: createdCommit.sha,
      }),
    });
  }

  // Enable GitHub Pages from branch root `/` if requested
  let pagesEnabled = Boolean(repoInfo.has_pages);
  let pagesUrl = `https://${owner.toLowerCase()}.github.io/${repo}/`;

  if (params.enablePages !== false) {
    try {
      const existingPages = await githubFetch<{html_url?: string}>(
        token,
        `/repos/${encOwner}/${encRepo}/pages`
      );
      pagesEnabled = true;
      if (existingPages.html_url) {
        pagesUrl = existingPages.html_url;
      }
    } catch {
      try {
        const createdPages = await githubFetch<{html_url?: string}>(
          token,
          `/repos/${encOwner}/${encRepo}/pages`,
          {
            method: 'POST',
            body: JSON.stringify({
              source: {
                branch,
                path: '/',
              },
            }),
          }
        );
        pagesEnabled = true;
        if (createdPages.html_url) {
          pagesUrl = createdPages.html_url;
        }
      } catch {
        // GitHub Pages may already be queued or require public repo / Pages permission.
      }
    }
  }

  return {
    owner,
    repo,
    branch,
    commitSha: createdCommit.sha,
    repoUrl: repoInfo.html_url,
    pagesUrl,
    pagesEnabled,
  };
}
