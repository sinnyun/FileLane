import type { ThemeConfig, ThemePreset, ThemePresetId, ThemeRadius } from '../types';

export const THEME_STORAGE_KEY = 'filelane:ui-theme:v1';

export const THEME_RADIUS_VALUES: Record<ThemeRadius, string> = {
  none: '0px',
  sm: '0.375rem',
  md: '0.5rem',
  lg: '0.75rem',
};

export const THEME_ACCENT_SWATCHES: readonly { label: string; value: string }[] = [
  { label: 'Cobalt', value: '#5b8cff' },
  { label: 'Violet', value: '#a78bfa' },
  { label: 'Emerald', value: '#34d399' },
  { label: 'Amber', value: '#f59e0b' },
  { label: 'Rose', value: '#f472b6' },
  { label: 'Cyan', value: '#22d3ee' },
];

export const THEME_PRESETS: readonly ThemePreset[] = [
  {
    id: 'obsidian-dark',
    label: 'Obsidian Dark',
    description: 'High-contrast dark studio canvas',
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
    label: 'Slate Light',
    description: 'Clean daylight workspace',
    tokens: {
      colorScheme: 'light',
      background: '#f8fafc',
      foreground: '#0f172a',
      card: '#ffffff',
      cardForeground: '#0f172a',
      popover: '#f1f5f9',
      popoverForeground: '#0f172a',
      primary: '#2563eb',
      primaryForeground: '#ffffff',
      secondary: '#e2e8f0',
      secondaryForeground: '#1e293b',
      muted: '#f1f5f9',
      mutedForeground: '#475569',
      accent: '#e2e8f0',
      accentForeground: '#0f172a',
      destructive: '#dc2626',
      destructiveForeground: '#ffffff',
      border: '#cbd5e1',
      input: '#cbd5e1',
      ring: '#2563eb',
      canvasBg: '#f1f5f9',
      canvasDot: '#cbd5e1',
      nodeBg: '#ffffff',
      nodeBorder: '#cbd5e1',
    },
  },
  {
    id: 'midnight-indigo',
    label: 'Midnight Indigo',
    description: 'Deep indigo surface with violet accents',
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
    label: 'Nordic Forest',
    description: 'Low-glare pine slate with emerald highlights',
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
  presetId: 'obsidian-dark',
  accentOverride: null,
  radius: 'md',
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
  return typeof value === 'string' && value in THEME_RADIUS_VALUES;
}

export function applyThemeToElement(element: HTMLElement, config: ThemeConfig): void {
  const preset = getThemePreset(config.presetId);
  const { tokens } = preset;
  const primary = config.accentOverride ?? tokens.primary;
  const ring = config.accentOverride ?? tokens.ring;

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
  element.style.setProperty('--fl-canvas-bg', tokens.canvasBg);
  element.style.setProperty('--fl-canvas-dot', tokens.canvasDot);
  element.style.setProperty('--fl-node-bg', tokens.nodeBg);
  element.style.setProperty('--fl-node-border', tokens.nodeBorder);
}

export function clearThemeFromElement(element: HTMLElement): void {
  delete element.dataset.theme;
  delete element.dataset.colorScheme;
  element.classList.remove('dark');
  element.style.removeProperty('color-scheme');
  for (const name of CSS_VAR_NAMES) {
    element.style.removeProperty(name);
  }
}
