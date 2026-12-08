import * as THREE from 'three';
import * as xb from 'xrblocks';

import type {
  SandboxConsoleEntry,
  SandboxConsoleLevel,
} from '../runtime/AppSandbox';
import {STUDIO_COLORS, STUDIO_METRICS} from './StudioTheme';
import {StudioButton, StudioWindowCard} from './StudioWindow';

export interface PlayConsoleWindowCallbacks {
  onClear: () => void;
  onClose: () => void;
}

const _camPos = new THREE.Vector3();
const _camFwd = new THREE.Vector3();
const _camRight = new THREE.Vector3();
const _spawnPos = new THREE.Vector3();

function colorForLevel(level: SandboxConsoleLevel): string {
  if (level === 'error') return '#f87171';
  if (level === 'warn') return '#fbbf24';
  if (level === 'info') return '#60a5fa';
  return STUDIO_COLORS.text;
}

function bgForLevel(level: SandboxConsoleLevel): string {
  if (level === 'error') return 'rgba(239, 68, 68, 0.16)';
  if (level === 'warn') return 'rgba(245, 158, 11, 0.14)';
  return STUDIO_COLORS.subSurface;
}

/**
 * Spatial Play-Mode Pause Debug Console (`PlayConsoleWindowCard`).
 *
 * Appears when Play Mode is paused so the user can read live console logs,
 * warnings, and runtime errors while inspecting & tweaking scene objects in
 * real time.
 */
export class PlayConsoleWindowCard extends StudioWindowCard {
  private readonly logScroll: xb.UIScrollView;
  private lastEntrySignature = '';

  constructor(callbacks: PlayConsoleWindowCallbacks) {
    const clearBtn = new StudioButton({
      label: 'Clear',
      icon: 'delete_sweep',
      variant: 'secondary',
      compact: true,
      onClick: () => callbacks.onClear(),
    });

    const logScroll = new xb.UIScrollView({
      ariaLabel: 'Play mode console output',
      style: {
        width: '100%',
        flexGrow: 1,
        flexBasis: 0,
        minHeight: 200,
        gap: 6,
        padding: 4,
      },
    });

    super({
      name: 'PlayConsoleWindowCard',
      icon: 'terminal',
      title: 'Play Console',
      subtitle: 'Paused live session (edits do not alter project)',
      size: {width: 0.56, height: 0.48},
      visible: false,
      closable: true,
      onClose: () => callbacks.onClose(),
      closeAriaLabel: 'Close play console window',
      headerActions: [clearBtn],
      body: [logScroll],
      footerText: 'Live edits apply on Continue and reset when you End Play Mode.',
    });

    this.logScroll = logScroll;
    this.position.set(0.46, 1.32, -0.96);
    this.rotation.y = -0.22;
  }

  openNearUser(entries: SandboxConsoleEntry[]): void {
    const cam = xb.core.renderer?.xr?.isPresenting
      ? xb.core.renderer.xr.getCamera()
      : xb.core.camera;
    if (cam) {
      cam.updateWorldMatrix(true, false);
      cam.getWorldPosition(_camPos);
      _camFwd.set(0, 0, -1).applyQuaternion(cam.quaternion);
      _camFwd.y = 0;
      if (_camFwd.lengthSq() < 1e-4) _camFwd.set(0, 0, -1);
      else _camFwd.normalize();

      _camRight.set(1, 0, 0).applyQuaternion(cam.quaternion);
      _camRight.y = 0;
      if (_camRight.lengthSq() < 1e-4) _camRight.set(1, 0, 0);
      else _camRight.normalize();

      _spawnPos
        .copy(_camPos)
        .addScaledVector(_camFwd, 0.92)
        .addScaledVector(_camRight, 0.36);
      _spawnPos.y = THREE.MathUtils.clamp(_camPos.y - 0.04, 1.0, 1.75);

      if (this.parent) {
        this.parent.updateWorldMatrix(true, false);
        this.position.copy(_spawnPos);
        this.parent.worldToLocal(this.position);
      } else {
        this.position.copy(_spawnPos);
      }
      this.lookAt(_camPos.x, _spawnPos.y, _camPos.z);
    }

    this.syncLogs(entries);
    this.visible = true;
  }

  syncLogs(entries: SandboxConsoleEntry[]): void {
    const lastId = entries.length > 0 ? entries[entries.length - 1].id : 0;
    const sig = `${entries.length}:${lastId}`;
    if (sig === this.lastEntrySignature) return;
    this.lastEntrySignature = sig;

    const existing = [...this.logScroll.children];
    for (const child of existing) {
      this.logScroll.remove(child);
    }

    if (entries.length === 0) {
      this.logScroll.add(
        new xb.UIPanel({
          style: {
            width: '100%',
            padding: 12,
            borderRadius: STUDIO_METRICS.sectionRadius,
            backgroundColor: STUDIO_COLORS.subSurface,
          },
          children: [
            new xb.UIText({
              text: 'No console output yet. console.log(), warn(), error(), and runtime exceptions appear here.',
              pointerEvents: 'none',
              style: {
                width: '100%',
                fontSize: 13,
                color: STUDIO_COLORS.mutedText,
              },
            }),
          ],
        })
      );
      return;
    }

    const recent = entries.slice(-60);
    const rows: xb.UIElement[] = recent.map(
      (entry) =>
        new xb.UIPanel({
          style: {
            width: '100%',
            flexDirection: 'column',
            gap: 2,
            padding: 8,
            borderRadius: 10,
            backgroundColor: bgForLevel(entry.level),
          },
          children: [
            new xb.UIText({
              text: `[${entry.time}] ${entry.level.toUpperCase()}`,
              pointerEvents: 'none',
              style: {
                fontSize: 11,
                color: colorForLevel(entry.level),
              },
            }),
            new xb.UIText({
              text: entry.text,
              pointerEvents: 'none',
              style: {
                width: '100%',
                fontSize: 13,
                color: STUDIO_COLORS.text,
              },
            }),
          ],
        })
    );

    this.logScroll.add(...rows);
    this.logScroll.scrollTop = 999999;
  }
}
