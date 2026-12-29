import { applyIconTheme, isIconTheme } from '@shared/iconTheme';
import type { Context } from 'cordis';
import type {
  CategoryRadius,
  RadiusCategory,
  ThemeConfig,
  ThemePresetId,
  ThemeRadius,
  ThemeServiceApi,
} from '../types';
import {
  DEFAULT_THEME_CONFIG,
  THEME_PRESETS,
  THEME_STORAGE_KEY,
  applyThemeToElement,
  clearThemeFromElement,
  getThemePreset,
  isValidPresetId,
  isValidRadius,
  isValidCategoryRadius,
  RADIUS_CATEGORIES,
} from './presets';

interface ThemeRecord {
  api: ThemeServiceApi;
  config: ThemeConfig;
  listeners: Set<() => void>;
}

const records = new WeakMap<Context, ThemeRecord>();

function resolveKey(ctx: Context): Context {
  return ctx.root ?? ctx;
}

function loadStoredConfig(): ThemeConfig {
  if (typeof window === 'undefined' || !window.localStorage) {
    return { ...DEFAULT_THEME_CONFIG };
  }
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_THEME_CONFIG };
    }
    const parsed = JSON.parse(raw) as Partial<ThemeConfig>;
    const radiusOverrides = { ...DEFAULT_THEME_CONFIG.radiusOverrides };
    for (const category of RADIUS_CATEGORIES) {
      const radius = parsed.radiusOverrides?.[category];
      if (isValidCategoryRadius(radius)) radiusOverrides[category] = radius;
    }
    return {
      iconTheme: isIconTheme(parsed.iconTheme) ? parsed.iconTheme : 'line',
      presetId: isValidPresetId(parsed.presetId) ? parsed.presetId : DEFAULT_THEME_CONFIG.presetId,
      accentOverride:
        typeof parsed.accentOverride === 'string' && parsed.accentOverride.trim().length > 0
          ? parsed.accentOverride.trim()
          : null,
      radius: isValidRadius(parsed.radius) ? parsed.radius : DEFAULT_THEME_CONFIG.radius,
      radiusOverrides,
    };
  } catch {
    return { ...DEFAULT_THEME_CONFIG };
  }
}

function saveStoredConfig(config: ThemeConfig): void {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore storage quota or restricted context errors.
  }
}

function syncDom(config: ThemeConfig): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    applyIconTheme(config.iconTheme);
    applyThemeToElement(document.documentElement, config);
  }
}

export function createThemeController(ctx: Context): ThemeServiceApi {
  const initialConfig = loadStoredConfig();
  const record: ThemeRecord = {
    api: null as unknown as ThemeServiceApi,
    config: initialConfig,
    listeners: new Set(),
  };

  const commit = (next: ThemeConfig): void => {
    record.config = next;
    saveStoredConfig(next);
    syncDom(next);
    for (const listener of record.listeners) {
      listener();
    }
  };

  const api: ThemeServiceApi = {
    getConfig: () => record.config,
    getPreset: () => getThemePreset(record.config.presetId),
    listPresets: () => THEME_PRESETS,
    setIconTheme: (iconTheme) => {
      if (isIconTheme(iconTheme) && iconTheme !== record.config.iconTheme) commit({ ...record.config, iconTheme });
    },
    setPreset: (presetId: ThemePresetId) => {
      if (!isValidPresetId(presetId) || record.config.presetId === presetId) {
        return;
      }
      commit({ ...record.config, presetId });
    },
    cyclePreset: () => {
      const idx = THEME_PRESETS.findIndex((p) => p.id === record.config.presetId);
      const nextPreset = THEME_PRESETS[(idx + 1) % THEME_PRESETS.length]!;
      commit({ ...record.config, presetId: nextPreset.id });
      return nextPreset.id;
    },
    toggleColorScheme: () => {
      const current = getThemePreset(record.config.presetId);
      const nextId: ThemePresetId =
        current.tokens.colorScheme === 'dark' ? 'slate-light' : 'obsidian-dark';
      commit({ ...record.config, presetId: nextId });
      return nextId;
    },
    setAccentOverride: (color: string | null) => {
      const normalized = color && color.trim().length > 0 ? color.trim() : null;
      if (record.config.accentOverride === normalized) {
        return;
      }
      commit({ ...record.config, accentOverride: normalized });
    },
    setRadius: (radius: ThemeRadius) => {
      if (!isValidRadius(radius) || record.config.radius === radius) {
        return;
      }
      commit({ ...record.config, radius });
    },
    setCategoryRadius: (category: RadiusCategory, radius: CategoryRadius) => {
      if (
        !RADIUS_CATEGORIES.includes(category) ||
        !isValidCategoryRadius(radius) ||
        record.config.radiusOverrides[category] === radius
      )
        return;
      commit({
        ...record.config,
        radiusOverrides: { ...record.config.radiusOverrides, [category]: radius },
      });
    },
    reset: () => {
      commit({ ...DEFAULT_THEME_CONFIG });
    },
    subscribe: (listener) => {
      record.listeners.add(listener);
      return () => {
        record.listeners.delete(listener);
      };
    },
  };

  record.api = api;
  records.set(resolveKey(ctx), record);
  syncDom(initialConfig);
  return api;
}

export function getThemeController(ctx: Context): ThemeServiceApi | undefined {
  // The service survives Vite replacing this module during development.
  return (
    (ctx.get('theme') as ThemeServiceApi | null | undefined) ?? records.get(resolveKey(ctx))?.api
  );
}

export function disposeThemeController(ctx: Context): void {
  const record = records.get(resolveKey(ctx));
  if (record) {
    record.listeners.clear();
    records.delete(resolveKey(ctx));
  }
  if (typeof document !== 'undefined' && document.documentElement) {
    clearThemeFromElement(document.documentElement);
  }
}

export function themeBackup(ctx: Context) {
  return {
    read: () => getThemeController(ctx)?.getConfig(),
    prepare(value: unknown) {
      const theme = getThemeController(ctx);
      const config = value as ThemeConfig;
      if (
        !theme ||
        !config ||
        (config.iconTheme !== undefined && !isIconTheme(config.iconTheme)) ||
        !isValidPresetId(config.presetId) ||
        !isValidRadius(config.radius) ||
        (config.accentOverride !== null &&
          (typeof config.accentOverride !== 'string' ||
            !/^#[a-f0-9]{6}$/i.test(config.accentOverride))) ||
        !RADIUS_CATEGORIES.every((key) => isValidCategoryRadius(config.radiusOverrides?.[key]))
      ) {
        throw new Error('外观配置无效');
      }
      return () => {
        theme.setIconTheme(config.iconTheme ?? 'line');
        theme.setPreset(config.presetId);
        theme.setAccentOverride(config.accentOverride);
        theme.setRadius(config.radius);
        for (const key of RADIUS_CATEGORIES)
          theme.setCategoryRadius(key, config.radiusOverrides[key]);
      };
    },
  };
}
