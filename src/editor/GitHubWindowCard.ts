import type * as THREE from 'three';
import * as xb from 'xrblocks';

import {
  createGitHubRepo,
  type GitHubOpenedProject,
  type GitHubRepoSummary,
  type GitHubUserInfo,
  listGitHubRepos,
  openGitHubRepoProject,
  parseRepoSpec,
  publishProjectToGitHub,
  validateGitHubToken,
} from '../runtime/GitHubClient';
import {
  buildStandaloneProjectBundle,
  exportProjectAsZip,
  slugifyProjectName,
} from '../runtime/ProjectExporter';
import type {ProjectFileStore} from '../runtime/ProjectFileStore';
import {
  createGroupedSection,
  STUDIO_COLORS,
  STUDIO_METRICS,
} from './StudioTheme';
import {StudioButton, StudioWindowCard} from './StudioWindow';
import {SpatialField} from './TextInputBridge';
import {placeWindowNearAnchor} from './WindowPlacement';

const SESSION_TOKEN_KEY = 'xb_studio_gh_token_session_v1';
const PERSIST_TOKEN_KEY = 'xb_studio_gh_token_persist_v1';
const LAST_REPO_KEY = 'xb_studio_gh_last_repo_v1';

export interface GitHubWindowCallbacks {
  getProjectState: () => {
    title: string;
    mainFileName: string;
    mainCode: string;
  };
  getFileStore: () => ProjectFileStore;
  onProjectOpened: (project: GitHubOpenedProject) => Promise<void>;
  onClose: () => void;
}

function loadSavedToken(): {token: string; remembered: boolean} {
  try {
    const persisted = localStorage.getItem(PERSIST_TOKEN_KEY);
    if (persisted) return {token: persisted, remembered: true};
  } catch {
    // Ignore storage access errors.
  }
  try {
    const session = sessionStorage.getItem(SESSION_TOKEN_KEY);
    if (session) return {token: session, remembered: false};
  } catch {
    // Ignore storage access errors.
  }
  return {token: '', remembered: false};
}

function saveTokenStorage(token: string, remember: boolean): void {
  try {
    if (!token) {
      sessionStorage.removeItem(SESSION_TOKEN_KEY);
      localStorage.removeItem(PERSIST_TOKEN_KEY);
      return;
    }
    if (remember) {
      localStorage.setItem(PERSIST_TOKEN_KEY, token);
      sessionStorage.removeItem(SESSION_TOKEN_KEY);
    } else {
      sessionStorage.setItem(SESSION_TOKEN_KEY, token);
      localStorage.removeItem(PERSIST_TOKEN_KEY);
    }
  } catch {
    // Ignore storage quota errors.
  }
}

function loadLastRepo(): string {
  try {
    return localStorage.getItem(LAST_REPO_KEY) ?? '';
  } catch {
    return '';
  }
}

function saveLastRepo(repoSpec: string): void {
  try {
    if (repoSpec) {
      localStorage.setItem(LAST_REPO_KEY, repoSpec);
    }
  } catch {
    // Ignore storage errors.
  }
}

/**
 * Spatial GitHub & Project Export window (`GitHubWindowCard`).
 *
 * Lets the developer create, open, commit, and publish standalone XR Blocks
 * apps to GitHub Pages 100% inside the headset (no PC required), or export the
 * complete project as a runnable `.zip` archive.
 */
export class GitHubWindowCard extends StudioWindowCard {
  private readonly callbacks: GitHubWindowCallbacks;

  private readonly bannerText: xb.UIText;
  private readonly tokenField: SpatialField;
  private readonly connectBtn: StudioButton;
  private readonly signOutBtn: StudioButton;
  private readonly rememberBtn: StudioButton;
  private readonly repoField: SpatialField;
  private readonly commitField: SpatialField;
  private readonly repoChips: StudioButton[];
  private readonly repoListHint: xb.UIText;
  private readonly openRepoBtn: StudioButton;
  private readonly newRepoBtn: StudioButton;
  private readonly publishBtn: StudioButton;
  private readonly exportZipBtn: StudioButton;
  private readonly liveUrlText: xb.UIText;

  private token = '';
  private rememberToken = false;
  private user: GitHubUserInfo | null = null;
  private repos: GitHubRepoSummary[] = [];
  private busy = false;

  constructor(callbacks: GitHubWindowCallbacks) {
    const saved = loadSavedToken();
    const initialRepo = loadLastRepo();

    const bannerText = new xb.UIText({
      text: 'Paste a GitHub Personal Access Token (Ctrl+V or Paste Token) to open & publish repos.',
      pointerEvents: 'none',
      style: {
        width: '100%',
        padding: 10,
        borderRadius: STUDIO_METRICS.sectionRadius,
        backgroundColor: STUDIO_COLORS.subSurface,
        fontSize: 12,
        lineHeight: 1.35,
        color: STUDIO_COLORS.secondaryText,
      },
    });

    const tokenField = new SpatialField({
      value: saved.token ? `••••${saved.token.slice(-4)}` : '',
      placeholder: 'ghp_... or github_pat_... (Contents + Pages write)',
      ariaLabel: 'GitHub Personal Access Token',
      flexGrow: 1,
      height: 34,
      onSubmit: () => void this.handleConnect(),
    });

    const connectBtn = new StudioButton({
      label: 'Connect',
      icon: 'login',
      variant: 'primary',
      compact: true,
      style: {flexShrink: 0},
      onClick: () => void this.handleConnect(),
    });

    const signOutBtn = new StudioButton({
      label: 'Sign Out',
      icon: 'logout',
      variant: 'danger',
      compact: true,
      visible: false,
      style: {display: 'none', flexShrink: 0},
      onClick: () => this.handleSignOut(),
    });

    const rememberBtn = new StudioButton({
      label: saved.remembered ? 'Save Token: ON' : 'Save Token: OFF',
      icon: 'key',
      variant: saved.remembered ? 'active' : 'secondary',
      compact: true,
      style: {flexGrow: 1, flexBasis: 0},
      onClick: () => this.toggleRememberToken(),
    });

    const pasteTokenBtn = new StudioButton({
      label: 'Paste Token',
      icon: 'content_paste',
      variant: 'secondary',
      compact: true,
      style: {flexGrow: 1, flexBasis: 0},
      onClick: () => void this.handlePasteTokenFromClipboard(),
    });

    const tokenRow = new xb.UIPanel({
      style: {
        width: '100%',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        padding: 10,
      },
      children: [tokenField, connectBtn, signOutBtn],
    });

    const tokenOptionsRow = new xb.UIPanel({
      style: {
        width: '100%',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        padding: 10,
      },
      children: [rememberBtn, pasteTokenBtn],
    });

    const repoField = new SpatialField({
      value: initialRepo,
      placeholder: 'owner/repo (or new repo name)',
      ariaLabel: 'GitHub repository',
      flexGrow: 1,
      height: 34,
      onSubmit: () => void this.handleOpenRepo(),
    });

    const refreshReposBtn = new StudioButton({
      icon: 'refresh',
      iconOnly: true,
      compact: true,
      ariaLabel: 'Refresh repositories',
      variant: 'secondary',
      style: {flexShrink: 0},
      onClick: () => void this.refreshRepoList(),
    });

    const repoInputRow = new xb.UIPanel({
      style: {
        width: '100%',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        padding: 10,
      },
      children: [repoField, refreshReposBtn],
    });

    const repoListHint = new xb.UIText({
      text: 'Recent repos appear here once connected.',
      pointerEvents: 'none',
      style: {
        width: '100%',
        fontSize: 11,
        color: STUDIO_COLORS.mutedText,
      },
    });

    const repoChips: StudioButton[] = [];
    for (let i = 0; i < 4; i++) {
      const idx = i;
      const chip = new StudioButton({
        label: '',
        ariaLabel: `Recent repository ${i + 1}`,
        variant: 'secondary',
        compact: true,
        visible: false,
        style: {
          display: 'none',
          flexGrow: 1,
          flexBasis: 0,
        },
        onClick: () => {
          const picked = this.repos[idx];
          if (picked) {
            this.repoField.value = picked.fullName;
            saveLastRepo(picked.fullName);
            this.setStatus(`Selected ${picked.fullName}`);
          }
        },
      });
      repoChips.push(chip);
    }

    const repoChipsRowTop = new xb.UIPanel({
      style: {
        width: '100%',
        flexDirection: 'row',
        gap: 6,
      },
      children: [repoChips[0], repoChips[1]],
    });

    const repoChipsRowBottom = new xb.UIPanel({
      style: {
        width: '100%',
        flexDirection: 'row',
        gap: 6,
      },
      children: [repoChips[2], repoChips[3]],
    });

    const repoPickerBlock = new xb.UIPanel({
      style: {
        width: '100%',
        flexDirection: 'column',
        gap: 6,
        padding: 10,
      },
      children: [repoListHint, repoChipsRowTop, repoChipsRowBottom],
    });

    const commitField = new SpatialField({
      value: 'Update XR project from Spatial Studio',
      placeholder: 'Commit message...',
      ariaLabel: 'Git commit message',
      flexGrow: 1,
      height: 32,
    });

    const openRepoBtn = new StudioButton({
      label: 'Open Repo',
      icon: 'cloud_download',
      variant: 'secondary',
      compact: true,
      style: {flexGrow: 1, flexBasis: 0},
      onClick: () => void this.handleOpenRepo(),
    });

    const newRepoBtn = new StudioButton({
      label: 'New Repo',
      icon: 'create_new_folder',
      variant: 'secondary',
      compact: true,
      style: {flexGrow: 1, flexBasis: 0},
      onClick: () => void this.handleCreateRepo(),
    });

    const publishBtn = new StudioButton({
      label: 'Push & Publish',
      icon: 'cloud_upload',
      variant: 'success',
      compact: true,
      style: {flexGrow: 1, flexBasis: 0},
      onClick: () => void this.handlePublish(),
    });

    const repoActionsRow = new xb.UIPanel({
      style: {
        width: '100%',
        flexDirection: 'column',
        gap: 8,
        padding: 10,
      },
      children: [
        commitField,
        new xb.UIPanel({
          style: {
            width: '100%',
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
          },
          children: [openRepoBtn, newRepoBtn, publishBtn],
        }),
      ],
    });

    const liveUrlText = new xb.UIText({
      text: 'Live GitHub Pages URL will appear here after Push & Publish.',
      pointerEvents: 'none',
      style: {
        width: '100%',
        padding: 10,
        fontSize: 12,
        color: STUDIO_COLORS.mutedText,
      },
    });

    const exportZipBtn = new StudioButton({
      label: 'Export Standalone Project (.zip)',
      icon: 'folder_zip',
      variant: 'primary',
      style: {width: '100%'},
      onClick: () => void this.handleExportZip(),
    });

    const exportRow = new xb.UIPanel({
      style: {
        width: '100%',
        flexDirection: 'column',
        gap: 8,
        padding: 10,
      },
      children: [exportZipBtn],
    });

    super({
      name: 'GitHubWindowCard',
      icon: 'cloud_upload',
      title: 'GitHub & Export',
      subtitle: '100% Headset Workflow - Open, Commit & Publish to GitHub Pages',
      size: {width: 0.72, height: 'auto'},
      visible: false,
      closable: true,
      onClose: () => callbacks.onClose(),
      closeAriaLabel: 'Close GitHub and Export window',
      body: [
        bannerText,
        createGroupedSection('GitHub Account', [tokenRow, tokenOptionsRow]),
        createGroupedSection('Repository & GitHub Pages', [
          repoInputRow,
          repoPickerBlock,
          repoActionsRow,
          liveUrlText,
        ]),
        createGroupedSection('Offline Export', [exportRow]),
      ],
      footerText:
        'Push & Publish commits index.html, main.js, and all Files, then enables GitHub Pages.',
    });

    this.callbacks = callbacks;
    this.bannerText = bannerText;
    this.tokenField = tokenField;
    this.connectBtn = connectBtn;
    this.signOutBtn = signOutBtn;
    this.rememberBtn = rememberBtn;
    this.repoField = repoField;
    this.commitField = commitField;
    this.repoChips = repoChips;
    this.repoListHint = repoListHint;
    this.openRepoBtn = openRepoBtn;
    this.newRepoBtn = newRepoBtn;
    this.publishBtn = publishBtn;
    this.exportZipBtn = exportZipBtn;
    this.liveUrlText = liveUrlText;

    this.token = saved.token;
    this.rememberToken = saved.remembered;
    this.position.set(-0.56, 1.38, -1.02);

    if (this.token) {
      void this.verifyExistingToken();
    }
  }

  openNear(anchorCard: THREE.Object3D | null): void {
    placeWindowNearAnchor(this, anchorCard, {
      side: 'left',
      gapM: 0.06,
      forwardPopM: 0.06,
      fallbackDistanceM: 0.96,
    });
    this.visible = true;
  }

  private setBanner(text: string, tone: 'neutral' | 'success' | 'error' = 'neutral'): void {
    this.bannerText.text = text;
    this.bannerText.style.color =
      tone === 'success'
        ? STUDIO_COLORS.successText
        : tone === 'error'
          ? STUDIO_COLORS.errorText
          : STUDIO_COLORS.secondaryText;
  }

  private toggleRememberToken(): void {
    this.rememberToken = !this.rememberToken;
    this.rememberBtn.setLabel(
      this.rememberToken ? 'Save Token: ON' : 'Save Token: OFF'
    );
    this.rememberBtn.setVariant(this.rememberToken ? 'active' : 'secondary');
    if (this.token) {
      saveTokenStorage(this.token, this.rememberToken);
    }
    this.setStatus(
      this.rememberToken
        ? 'Token will be remembered in this headset browser.'
        : 'Token kept for this browser session only.'
    );
  }

  private async handlePasteTokenFromClipboard(): Promise<void> {
    if (
      !navigator.clipboard ||
      typeof navigator.clipboard.readText !== 'function'
    ) {
      this.setBanner(
        'Clipboard unavailable here — click the token field and press Ctrl+V.',
        'error'
      );
      return;
    }
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (!text) {
        this.setBanner('Clipboard is empty.', 'error');
        return;
      }
      this.tokenField.value = text;
      this.setBanner(
        'Pasted token from clipboard. Press Connect to sign in.',
        'success'
      );
      this.setStatus('Pasted token from clipboard.');
    } catch {
      this.setBanner(
        'Clipboard access blocked — click the token field and press Ctrl+V.',
        'error'
      );
    }
  }

  private async verifyExistingToken(): Promise<void> {
    if (!this.token) return;
    try {
      const user = await validateGitHubToken(this.token);
      this.user = user;
      this.syncAccountUi();
      await this.refreshRepoList();
    } catch {
      this.user = null;
      this.syncAccountUi();
    }
  }

  private syncAccountUi(): void {
    const signedIn = Boolean(this.user && this.token);
    this.signOutBtn.visible = signedIn;
    this.signOutBtn.style.display = signedIn ? 'flex' : 'none';
    this.connectBtn.setLabel(signedIn ? 'Reconnect' : 'Connect');

    if (signedIn && this.user) {
      this.setBanner(
        `Connected to GitHub as @${this.user.login} — ready to open, create, and publish repos.`,
        'success'
      );
      this.tokenField.value = `••••${this.token.slice(-4)}`;
    } else {
      this.setBanner(
        'Paste a GitHub Personal Access Token (Contents + Pages write) to open & publish repos.',
        'neutral'
      );
    }
  }

  private async handleConnect(): Promise<void> {
    if (this.busy) return;
    const raw = this.tokenField.value.trim();
    const candidate = raw.startsWith('••••') && this.token ? this.token : raw;
    if (!candidate) {
      this.setBanner('Enter or paste your GitHub Personal Access Token first.', 'error');
      return;
    }

    this.busy = true;
    this.setBanner('Verifying GitHub token...', 'neutral');
    try {
      const user = await validateGitHubToken(candidate);
      this.token = candidate;
      this.user = user;
      saveTokenStorage(this.token, this.rememberToken);
      this.syncAccountUi();
      await this.refreshRepoList();
      this.setStatus(`Signed in as @${user.login}`);
    } catch (err) {
      this.setBanner(
        `GitHub sign-in failed: ${err instanceof Error ? err.message : String(err)}`,
        'error'
      );
    } finally {
      this.busy = false;
    }
  }

  private handleSignOut(): void {
    this.token = '';
    this.user = null;
    this.repos = [];
    saveTokenStorage('', false);
    this.tokenField.value = '';
    this.renderRepoChips();
    this.syncAccountUi();
    this.setStatus('Signed out of GitHub and cleared saved token.');
  }

  private async refreshRepoList(): Promise<void> {
    if (!this.token) return;
    try {
      this.repos = await listGitHubRepos(this.token, 12);
      this.renderRepoChips();
    } catch (err) {
      this.repoListHint.text = `Could not list repos: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  private renderRepoChips(): void {
    if (this.repos.length === 0) {
      this.repoListHint.text = this.user
        ? 'No repositories yet — type a name above and press New Repo.'
        : 'Recent repos appear here once connected.';
    } else {
      this.repoListHint.text = 'Recent repos (pinch to select):';
    }

    for (let i = 0; i < this.repoChips.length; i++) {
      const btn = this.repoChips[i];
      const item = this.repos[i];
      if (item) {
        btn.setLabel(item.name);
        btn.visible = true;
        btn.style.display = 'flex';
      } else {
        btn.visible = false;
        btn.style.display = 'none';
      }
    }
  }

  private async handleCreateRepo(): Promise<void> {
    if (this.busy) return;
    if (!this.token || !this.user) {
      this.setBanner('Connect your GitHub account first.', 'error');
      return;
    }

    const raw = this.repoField.value.trim();
    const state = this.callbacks.getProjectState();
    const desiredName =
      raw.includes('/')
        ? raw.split('/').pop() ?? ''
        : raw || slugifyProjectName(state.title);

    this.busy = true;
    this.setBanner(`Creating public GitHub repository "${desiredName}"...`, 'neutral');
    try {
      const created = await createGitHubRepo(
        this.token,
        desiredName,
        `${state.title || 'XR Blocks App'} — built in XR Blocks Spatial Studio`,
        false
      );
      this.repoField.value = created.fullName;
      saveLastRepo(created.fullName);
      this.setBanner(
        `Created ${created.fullName}! Press Push & Publish to deploy it live.`,
        'success'
      );
      this.setStatus(`Created ${created.fullName}`);
      await this.refreshRepoList();
    } catch (err) {
      this.setBanner(
        `Create repo failed: ${err instanceof Error ? err.message : String(err)}`,
        'error'
      );
    } finally {
      this.busy = false;
    }
  }

  private async handleOpenRepo(): Promise<void> {
    if (this.busy) return;
    if (!this.token) {
      this.setBanner('Connect your GitHub account first.', 'error');
      return;
    }

    this.busy = true;
    try {
      const {owner, repo} = parseRepoSpec(
        this.repoField.value,
        this.user?.login
      );
      this.repoField.value = `${owner}/${repo}`;
      saveLastRepo(`${owner}/${repo}`);
      this.setBanner(`Loading ${owner}/${repo} from GitHub...`, 'neutral');

      const opened = await openGitHubRepoProject(this.token, owner, repo);
      await this.callbacks.onProjectOpened(opened);

      const liveUrl = `https://${owner.toLowerCase()}.github.io/${repo}/`;
      this.liveUrlText.text = `Pages URL: ${liveUrl}`;
      this.liveUrlText.style.color = STUDIO_COLORS.text;
      this.setBanner(
        `Opened ${owner}/${repo} (${opened.otherFiles.length + 1} files loaded).`,
        'success'
      );
      this.setStatus(`Loaded ${owner}/${repo} into Spatial Studio`);
    } catch (err) {
      this.setBanner(
        `Open repo failed: ${err instanceof Error ? err.message : String(err)}`,
        'error'
      );
    } finally {
      this.busy = false;
    }
  }

  private async handlePublish(): Promise<void> {
    if (this.busy) return;
    if (!this.token) {
      this.setBanner('Connect your GitHub account first.', 'error');
      return;
    }

    this.busy = true;
    try {
      const {owner, repo} = parseRepoSpec(
        this.repoField.value,
        this.user?.login
      );
      this.repoField.value = `${owner}/${repo}`;
      saveLastRepo(`${owner}/${repo}`);

      const project = this.callbacks.getProjectState();
      const store = this.callbacks.getFileStore();
      this.setBanner(`Packaging & pushing ${owner}/${repo}...`, 'neutral');

      const files = await buildStandaloneProjectBundle({
        title: project.title,
        mainFileName: project.mainFileName,
        mainCode: project.mainCode,
        store,
      });

      const result = await publishProjectToGitHub({
        token: this.token,
        owner,
        repo,
        commitMessage:
          this.commitField.value.trim() ||
          'Update XR project from Spatial Studio',
        files,
        enablePages: true,
      });

      this.liveUrlText.text = `Live URL: ${result.pagesUrl}`;
      this.liveUrlText.style.color = STUDIO_COLORS.successText;
      this.setBanner(
        `Pushed ${files.length} files (${result.commitSha.slice(0, 7)}) to ${owner}/${repo}! GitHub Pages updates in ~30s.`,
        'success'
      );
      this.setStatus(`Published to ${result.pagesUrl}`);
    } catch (err) {
      this.setBanner(
        `Publish failed: ${err instanceof Error ? err.message : String(err)}`,
        'error'
      );
    } finally {
      this.busy = false;
    }
  }

  private async handleExportZip(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const project = this.callbacks.getProjectState();
      const store = this.callbacks.getFileStore();
      const res = await exportProjectAsZip({
        title: project.title,
        mainFileName: project.mainFileName,
        mainCode: project.mainCode,
        store,
      });
      this.setBanner(
        `Exported ${res.fileName} (${res.fileCount} files, ${(res.sizeBytes / 1024).toFixed(1)} KB).`,
        'success'
      );
      this.setStatus(`Downloaded ${res.fileName}`);
    } catch (err) {
      this.setBanner(
        `ZIP export failed: ${err instanceof Error ? err.message : String(err)}`,
        'error'
      );
    } finally {
      this.busy = false;
    }
  }

  dispose(): void {
    this.tokenField.dispose();
    this.repoField.dispose();
    this.commitField.dispose();
  }
}
