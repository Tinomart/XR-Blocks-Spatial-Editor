import * as xb from 'xrblocks';

/**
 * Single source of truth for the XR Blocks `grayGlass` palette and typography
 * tokens used by `StudioWindowCard`, `StudioButton`, and all studio panels.
 *
 * All UI text uses printable ASCII so XR Blocks consistently renders every
 * label in its crisp native MSDF vector text mode (never falling back to the
 * mismatched Unicode canvas text renderer).
 */
export const STUDIO_COLORS = {
  surface: 'rgba(25, 25, 25, 0.90)',
  raisedSurface: 'rgba(255, 255, 255, 0.10)',
  subSurface: 'rgba(225, 226, 232, 0.055)',
  inputBg: '#141519',
  inputFocusBg: '#1c1e26',
  border: 'rgba(255, 255, 255, 0.12)',
  borderStrong: 'rgba(225, 226, 232, 0.50)',
  accent: '#e1e2e8',
  primary: '#e1e2e8',
  primaryHover: '#ffffff',
  primaryText: '#111318',
  success: 'rgba(74, 222, 128, 0.22)',
  successHover: 'rgba(74, 222, 128, 0.34)',
  successLabel: '#bbf7d0',
  secondary: 'rgba(225, 226, 232, 0.09)',
  secondaryHover: 'rgba(225, 226, 232, 0.18)',
  danger: 'rgba(225, 226, 232, 0.09)',
  dangerHover: 'rgba(239, 68, 68, 0.38)',
  active: 'rgba(225, 226, 232, 0.22)',
  activeHover: 'rgba(225, 226, 232, 0.30)',
  warning: 'rgba(251, 191, 36, 0.22)',
  warningHover: 'rgba(251, 191, 36, 0.34)',
  warningLabel: '#fde68a',
  text: '#e1e2e8',
  secondaryText: '#c4c6cc',
  mutedText: '#989a9f',
  successText: '#86efac',
  errorText: '#fca5a5',
} as const;

export const STUDIO_METRICS = {
  cardPadding: 18,
  cardGap: 12,
  cardRadius: 24,
  sectionRadius: 14,
  innerRadius: 4,
  buttonHeight: 36,
  compactButtonHeight: 30,
  closeButtonSize: 34,
  iconSize: 16,
  compactIconSize: 14,
  headerIconSize: 18,
  titleFontSize: 18,
  bodyFontSize: 14,
  compactFontSize: 12,
  captionFontSize: 12,
} as const;

export const WINDOW_CARD_STYLE = {
  flexDirection: 'column' as const,
  gap: STUDIO_METRICS.cardGap,
  padding: STUDIO_METRICS.cardPadding,
  borderRadius: STUDIO_METRICS.cardRadius,
  backgroundColor: STUDIO_COLORS.surface,
  borderWidth: 0,
};

export type StudioButtonVariant =
  | 'primary'
  | 'success'
  | 'secondary'
  | 'danger'
  | 'active'
  | 'warning'
  | 'keycap'
  | 'modifier';

export interface ButtonColors {
  bg: string;
  hover: string;
  color: string;
  hoverColor: string;
}

export const BUTTON_PALETTE: Record<StudioButtonVariant, ButtonColors> = {
  primary: {
    bg: STUDIO_COLORS.primary,
    hover: STUDIO_COLORS.primaryHover,
    color: STUDIO_COLORS.primaryText,
    hoverColor: STUDIO_COLORS.primaryText,
  },
  success: {
    bg: STUDIO_COLORS.success,
    hover: STUDIO_COLORS.successHover,
    color: STUDIO_COLORS.successLabel,
    hoverColor: '#ffffff',
  },
  secondary: {
    bg: STUDIO_COLORS.secondary,
    hover: STUDIO_COLORS.secondaryHover,
    color: STUDIO_COLORS.text,
    hoverColor: '#ffffff',
  },
  danger: {
    bg: STUDIO_COLORS.danger,
    hover: STUDIO_COLORS.dangerHover,
    color: STUDIO_COLORS.text,
    hoverColor: '#ffffff',
  },
  active: {
    bg: STUDIO_COLORS.active,
    hover: STUDIO_COLORS.activeHover,
    color: '#ffffff',
    hoverColor: '#ffffff',
  },
  warning: {
    bg: STUDIO_COLORS.warning,
    hover: STUDIO_COLORS.warningHover,
    color: STUDIO_COLORS.warningLabel,
    hoverColor: '#ffffff',
  },
  keycap: {
    bg: 'rgba(225, 226, 232, 0.08)',
    hover: 'rgba(225, 226, 232, 0.18)',
    color: STUDIO_COLORS.text,
    hoverColor: '#ffffff',
  },
  modifier: {
    bg: 'rgba(225, 226, 232, 0.15)',
    hover: 'rgba(225, 226, 232, 0.24)',
    color: STUDIO_COLORS.text,
    hoverColor: '#ffffff',
  },
};

export function getStudioButtonStyle(
  variant: StudioButtonVariant = 'secondary',
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  const p = BUTTON_PALETTE[variant];
  return {
    height: STUDIO_METRICS.buttonHeight,
    minHeight: STUDIO_METRICS.buttonHeight,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingTop: 0,
    paddingBottom: 0,
    paddingLeft: 12,
    paddingRight: 12,
    borderRadius: 18,
    backgroundColor: p.bg,
    color: p.color,
    borderWidth: 0,
    ':hover': {
      backgroundColor: p.hover,
      color: p.hoverColor,
    },
    ':active': {
      backgroundColor: p.hover,
      color: p.hoverColor,
    },
    ...extra,
  };
}

/**
 * Applies XR Blocks' built-in `grayGlass` theme globally.
 */
export function applyStudioTheme(): void {
  if (!xb.ui) return;
  xb.ui.theme = 'grayGlass';
}

export function createSectionHeader(label: string): xb.UIText {
  return new xb.UIText({
    text: label,
    pointerEvents: 'none',
    style: {
      width: '100%',
      fontSize: STUDIO_METRICS.captionFontSize,
      lineHeight: 1.2,
      color: STUDIO_COLORS.mutedText,
    },
  });
}

/**
 * Grouped frosted section matching XR Blocks' `grayGlass` card hierarchy:
 * muted section title above stacked rows with soft outer corners (`14px`) and
 * subtle inner corners (`4px`).
 */
export function createGroupedSection(
  headerText: string,
  rows: xb.UIPanel[]
): xb.UIPanel {
  rows.forEach((row, idx) => {
    const topR =
      idx === 0 ? STUDIO_METRICS.sectionRadius : STUDIO_METRICS.innerRadius;
    const botR =
      idx === rows.length - 1
        ? STUDIO_METRICS.sectionRadius
        : STUDIO_METRICS.innerRadius;
    Object.assign(row.style, {
      backgroundColor: STUDIO_COLORS.subSurface,
      borderTopLeftRadius: topR,
      borderTopRightRadius: topR,
      borderBottomRightRadius: botR,
      borderBottomLeftRadius: botR,
    });
  });

  return new xb.UIPanel({
    style: {
      width: '100%',
      flexDirection: 'column',
      gap: 6,
      flexShrink: 0,
    },
    children: [
      createSectionHeader(headerText),
      new xb.UIPanel({
        style: {
          width: '100%',
          flexDirection: 'column',
          gap: 3,
        },
        children: rows,
      }),
    ],
  });
}

export function createStatusFooter(initialText: string): xb.UIText {
  return new xb.UIText({
    text: initialText,
    pointerEvents: 'none',
    style: {
      width: '100%',
      fontSize: STUDIO_METRICS.captionFontSize,
      lineHeight: 1.25,
      color: STUDIO_COLORS.mutedText,
      flexShrink: 0,
    },
  });
}
