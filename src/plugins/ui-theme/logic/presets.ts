import type {
  CategoryRadius,
  RadiusCategory,
  ThemeConfig,
  ThemePreset,
  ThemePresetId,
  ThemeRadius,
} from '../types';

import { themeStorageKey } from '@shared/iconTheme';
export const THEME_STORAGE_KEY = themeStorageKey;

export const THEME_RADIUS_VALUES: Record<ThemeRadius, string> = {
  none: '0px',
  sm: '0.375rem',
  md: '0.5rem',
  lg: '0.75rem',
};

export const CATEGORY_RADIUS_VALUES: Record<ThemeRadius, string> = {
  none: '0px',
  sm: '4px',
  md: '8px',
  lg: '16px',
};

export const RADIUS_CATEGORIES: readonly RadiusCategory[] = ['card', 'node', 'button'];

export function isValidCategoryRadius(value: unknown): value is CategoryRadius {
  return value === 'default' || isValidRadius(value);
}

export const THEME_ACCENT_SWATCHES: readonly {
  label: string;
  value: string;
  lightValue: string;
}[] = [
  { label: '钴蓝', value: '#5b8cff', lightValue: '#1d4ed8' },
  { label: '紫罗兰', value: '#a78bfa', lightValue: '#6d28d9' },
  { label: '祖母绿', value: '#34d399', lightValue: '#047857' },
  { label: '琥珀', value: '#f59e0b', lightValue: '#b45309' },
  { label: '玫瑰红', value: '#f472b6', lightValue: '#be185d' },
  { label: '青色', value: '#22d3ee', lightValue: '#0e7490' },
];

export function resolveAccentColor(
  accentOverride: string | null,
  fallback: string,
  colorScheme: 'dark' | 'light',
): string {
  if (!accentOverride) return fallback;
  if (colorScheme === 'light') {
    const normalized = accentOverride.trim().toLowerCase();
    const matched = THEME_ACCENT_SWATCHES.find(
      (swatch) =>
        swatch.value.toLowerCase() === normalized ||
        swatch.lightValue.toLowerCase() === normalized,
    );
    if (matched) return matched.lightValue;
  }
  return accentOverride;
}

export const THEME_PRESETS: readonly ThemePreset[] = [
  {
    id: 'obsidian-dark',
    label: '黑曜暗黑',
    description: '高对比度暗色工作室画布',
    tokens: {
      colorScheme: 'dark',
      background: '#0f1115',
      foreground: '#e6e9ef',
      card: '#171a21',
      cardForeground: '#e6e9ef',
      popover: '#1f242e',
      popoverForeground: '#e6e9ef',
      primary: '#5b8cff',
      primaryForeground: '#0b1020',
      secondary: '#242a36',
      secondaryForeground: '#d8dde6',
      muted: '#1b202a',
      mutedForeground: '#98a2b3',
      accent: '#272d3a',
      accentForeground: '#e6e9ef',
      destructive: '#f87171',
      destructiveForeground: '#2b0b0e',
      border: '#2a3140',
      input: '#2a3140',
      ring: '#5b8cff',
      canvasBg: '#121316',
      canvasDot: '#262a34',
      nodeBg: '#1a1d24',
      nodeBorder: '#2b2f3a',
    },
  },
  {
    id: 'slate-light',
    label: '板岩浅色',
    description: '高对比日间中性审图工作区',
    tokens: {
      colorScheme: 'light',
      background: '#f8fafc',
      foreground: '#0f172a',
      card: '#ffffff',
      cardForeground: '#0f172a',
      popover: '#ffffff',
      popoverForeground: '#0f172a',
      primary: '#1d4ed8',
      primaryForeground: '#ffffff',
      secondary: '#e2e8f0',
      secondaryForeground: '#1e293b',
      muted: '#f1f5f9',
      mutedForeground: '#475569',
      accent: '#e2e8f0',
      accentForeground: '#0f172a',
      destructive: '#b91c1c',
      destructiveForeground: '#ffffff',
      border: '#d0d7e2',
      input: '#8f9bb0',
      ring: '#1d4ed8',
      canvasBg: '#eef2f6',
      canvasDot: '#c4cdd9',
      nodeBg: '#ffffff',
      nodeBorder: '#cbd5e1',
    },
  },
  {
    id: 'lattice-light',
    label: 'Lattice 晨曦',
    description: '无色偏中性审图灰阶与深海蓝强调色',
    tokens: {
      colorScheme: 'light',
      background: '#f0f2f5',
      foreground: '#14181f',
      card: '#ffffff',
      cardForeground: '#14181f',
      popover: '#ffffff',
      popoverForeground: '#14181f',
      primary: '#004369',
      primaryForeground: '#ffffff',
      secondary: '#e6eaf0',
      secondaryForeground: '#334155',
      muted: '#f6f7f9',
      mutedForeground: '#475569',
      accent: '#e5ebf2',
      accentForeground: '#14181f',
      destructive: '#b91c1c',
      destructiveForeground: '#ffffff',
      border: '#d2d8e1',
      input: '#8d99ab',
      ring: '#004369',
      canvasBg: '#eff1f5',
      canvasDot: 'rgba(100,116,139,0.24)',
      nodeBg: '#ffffff',
      nodeBorder: '#d8dee8',
    },
  },
  {
    id: 'lattice-dark',
    label: 'Lattice 深空',
    description: '柔和暗调分层容器与深海蓝高亮',
    tokens: {
      colorScheme: 'dark',
      background: '#11131b',
      foreground: '#e1e2ed',
      card: '#191b23',
      cardForeground: '#e1e2ed',
      popover: '#1d1f28',
      popoverForeground: '#e1e2ed',
      primary: '#95ccff',
      primaryForeground: '#003352',
      secondary: '#272a32',
      secondaryForeground: '#c0c7d0',
      muted: '#1d1f28',
      mutedForeground: '#8b919a',
      accent: '#32343d',
      accentForeground: '#e1e2ed',
      destructive: '#ffb4ab',
      destructiveForeground: '#690005',
      border: '#2d313d',
      input: '#41474f',
      ring: '#95ccff',
      canvasBg: '#11131b',
      canvasDot: 'rgba(139,145,154,0.18)',
      nodeBg: '#191b23',
      nodeBorder: '#272a32',
    },
  },
  {
    id: 'midnight-indigo',
    label: '午夜靛蓝',
    description: '深靛蓝底色搭配紫罗兰强调色',
    tokens: {
      colorScheme: 'dark',
      background: '#0b0d17',
      foreground: '#e8ebff',
      card: '#121629',
      cardForeground: '#e8ebff',
      popover: '#191f38',
      popoverForeground: '#e8ebff',
      primary: '#818cf8',
      primaryForeground: '#0b0d17',
      secondary: '#1e2545',
      secondaryForeground: '#d3daf8',
      muted: '#161b33',
      mutedForeground: '#94a0c8',
      accent: '#232b4f',
      accentForeground: '#eef1ff',
      destructive: '#fb7185',
      destructiveForeground: '#2a0912',
      border: '#273157',
      input: '#273157',
      ring: '#818cf8',
      canvasBg: '#0e1120',
      canvasDot: '#262f52',
      nodeBg: '#141930',
      nodeBorder: '#2a355c',
    },
  },
  {
    id: 'nordic-forest',
    label: '北欧森林',
    description: '低眩光松岩绿搭配祖母绿高光',
    tokens: {
      colorScheme: 'dark',
      background: '#0d1412',
      foreground: '#e4f0ec',
      card: '#131d1a',
      cardForeground: '#e4f0ec',
      popover: '#1a2723',
      popoverForeground: '#e4f0ec',
      primary: '#34d399',
      primaryForeground: '#071a13',
      secondary: '#1f2f2a',
      secondaryForeground: '#cde4dc',
      muted: '#172320',
      mutedForeground: '#8aa89e',
      accent: '#233530',
      accentForeground: '#e4f0ec',
      destructive: '#f87171',
      destructiveForeground: '#2b0b0e',
      border: '#263b34',
      input: '#263b34',
      ring: '#34d399',
      canvasBg: '#0f1815',
      canvasDot: '#233630',
      nodeBg: '#15211e',
      nodeBorder: '#294039',
    },
  },
];

export const DEFAULT_THEME_CONFIG: ThemeConfig = {
  iconTheme: 'line',
  presetId: 'obsidian-dark',
  accentOverride: null,
  radius: 'md',
  radiusOverrides: { card: 'default', node: 'default', button: 'default' },
};

const CSS_VAR_NAMES = [
  '--background',
  '--foreground',
  '--card',
  '--card-foreground',
  '--popover',
  '--popover-foreground',
  '--primary',
  '--primary-foreground',
  '--secondary',
  '--secondary-foreground',
  '--muted',
  '--muted-foreground',
  '--accent',
  '--accent-foreground',
  '--destructive',
  '--destructive-foreground',
  '--border',
  '--input',
  '--ring',
  '--radius',
  '--fl-card-radius',
  '--fl-node-radius',
  '--fl-button-radius',
  '--fl-canvas-bg',
  '--fl-canvas-dot',
  '--fl-node-bg',
  '--fl-node-border',
] as const;

export function getThemePreset(presetId: ThemePresetId): ThemePreset {
  return THEME_PRESETS.find((preset) => preset.id === presetId) ?? THEME_PRESETS[0]!;
}

export function isValidPresetId(value: unknown): value is ThemePresetId {
  return typeof value === 'string' && THEME_PRESETS.some((preset) => preset.id === value);
}

export function isValidRadius(value: unknown): value is ThemeRadius {
  return typeof value === 'string' && Object.hasOwn(THEME_RADIUS_VALUES, value);
}

export function applyThemeToElement(element: HTMLElement, config: ThemeConfig): void {
  const preset = getThemePreset(config.presetId);
  const { tokens } = preset;
  const primary = resolveAccentColor(config.accentOverride, tokens.primary, tokens.colorScheme);
  const ring = resolveAccentColor(config.accentOverride, tokens.ring, tokens.colorScheme);

  element.dataset.theme = preset.id;
  element.dataset.colorScheme = tokens.colorScheme;
  element.classList.toggle('dark', tokens.colorScheme === 'dark');
  element.style.colorScheme = tokens.colorScheme;

  element.style.setProperty('--background', tokens.background);
  element.style.setProperty('--foreground', tokens.foreground);
  element.style.setProperty('--card', tokens.card);
  element.style.setProperty('--card-foreground', tokens.cardForeground);
  element.style.setProperty('--popover', tokens.popover);
  element.style.setProperty('--popover-foreground', tokens.popoverForeground);
  element.style.setProperty('--primary', primary);
  element.style.setProperty('--primary-foreground', tokens.primaryForeground);
  element.style.setProperty('--secondary', tokens.secondary);
  element.style.setProperty('--secondary-foreground', tokens.secondaryForeground);
  element.style.setProperty('--muted', tokens.muted);
  element.style.setProperty('--muted-foreground', tokens.mutedForeground);
  element.style.setProperty('--accent', tokens.accent);
  element.style.setProperty('--accent-foreground', tokens.accentForeground);
  element.style.setProperty('--destructive', tokens.destructive);
  element.style.setProperty('--destructive-foreground', tokens.destructiveForeground);
  element.style.setProperty('--border', tokens.border);
  element.style.setProperty('--input', tokens.input);
  element.style.setProperty('--ring', ring);
  element.style.setProperty('--radius', THEME_RADIUS_VALUES[config.radius]);
  for (const category of RADIUS_CATEGORIES) {
    const override = config.radiusOverrides[category];
    // Keep the original component styles at the default global setting.
    const radius =
      override === 'default' ? (config.radius === 'md' ? 'default' : config.radius) : override;
    const attribute = `data-radius-${category}`;
    const variable = `--fl-${category}-radius`;
    if (radius === 'default') {
      element.removeAttribute(attribute);
      element.style.removeProperty(variable);
    } else {
      element.setAttribute(attribute, radius);
      element.style.setProperty(variable, CATEGORY_RADIUS_VALUES[radius]);
    }
  }
  element.style.setProperty('--fl-canvas-bg', tokens.canvasBg);
  element.style.setProperty('--fl-canvas-dot', tokens.canvasDot);
  element.style.setProperty('--fl-node-bg', tokens.nodeBg);
  element.style.setProperty('--fl-node-border', tokens.nodeBorder);
}

export function clearThemeFromElement(element: HTMLElement): void {
  delete element.dataset.theme;
  delete element.dataset.colorScheme;
  for (const category of RADIUS_CATEGORIES) {
    element.removeAttribute(`data-radius-${category}`);
  }
  element.classList.remove('dark');
  element.style.removeProperty('color-scheme');
  for (const name of CSS_VAR_NAMES) {
    element.style.removeProperty(name);
  }
}
