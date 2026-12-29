export type ThemePresetId =
  | 'obsidian-dark'
  | 'slate-light'
  | 'lattice-light'
  | 'lattice-dark'
  | 'midnight-indigo'
  | 'nordic-forest';

export type ThemeRadius = 'none' | 'sm' | 'md' | 'lg';
export type RadiusCategory = 'card' | 'node' | 'button';
export type CategoryRadius = ThemeRadius | 'default';

export interface ThemeTokens {
  colorScheme: 'dark' | 'light';
  background: string;
  foreground: string;
  card: string;
  cardForeground: string;
  popover: string;
  popoverForeground: string;
  primary: string;
  primaryForeground: string;
  secondary: string;
  secondaryForeground: string;
  muted: string;
  mutedForeground: string;
  accent: string;
  accentForeground: string;
  destructive: string;
  destructiveForeground: string;
  border: string;
  input: string;
  ring: string;
  canvasBg: string;
  canvasDot: string;
  nodeBg: string;
  nodeBorder: string;
}

export interface ThemePreset {
  id: ThemePresetId;
  label: string;
  description: string;
  tokens: ThemeTokens;
}

export interface ThemeConfig {
  iconTheme: import('@shared/iconTheme').IconTheme;
  presetId: ThemePresetId;
  accentOverride: string | null;
  radius: ThemeRadius;
  radiusOverrides: Record<RadiusCategory, CategoryRadius>;
}

export interface ThemeServiceApi {
  getConfig(): ThemeConfig;
  getPreset(): ThemePreset;
  listPresets(): readonly ThemePreset[];
  setIconTheme(theme: ThemeConfig['iconTheme']): void;
  setPreset(presetId: ThemePresetId): void;
  cyclePreset(): ThemePresetId;
  toggleColorScheme(): ThemePresetId;
  setAccentOverride(color: string | null): void;
  setRadius(radius: ThemeRadius): void;
  setCategoryRadius(category: RadiusCategory, radius: CategoryRadius): void;
  reset(): void;
  subscribe(listener: () => void): () => void;
}
