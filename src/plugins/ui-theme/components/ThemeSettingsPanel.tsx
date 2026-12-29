import { iconThemes, type IconTheme } from '@shared/iconTheme';
import {
  CircleIcon,
  FileIcon,
  FolderIcon,
  ImageIcon,
  LayersIcon,
  NetworkIcon,
  SettingsIcon,
  SquareIcon,
  UndoIcon,
} from '@shared/icons';
import { useCallback, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import { getThemeController } from '../logic/controller';
import { DEFAULT_THEME_CONFIG, THEME_ACCENT_SWATCHES, THEME_PRESETS } from '../logic/presets';
import type { CategoryRadius, RadiusCategory, ThemeRadius } from '../types';

export interface ThemeSettingsPanelProps {
  ctx: Context;
}

const RADIUS_OPTIONS: readonly { id: ThemeRadius; label: string }[] = [
  { id: 'none', label: '直角' },
  { id: 'sm', label: '小' },
  { id: 'md', label: '中' },
  { id: 'lg', label: '大' },
];

const RADIUS_CATEGORY_OPTIONS: readonly { id: RadiusCategory; label: string }[] = [
  { id: 'card', label: '卡片' },
  { id: 'node', label: '画布节点' },
  { id: 'button', label: '按钮' },
];

export function ThemeSettingsPanel({ ctx }: ThemeSettingsPanelProps) {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      const controller = getThemeController(ctx);
      return controller ? controller.subscribe(onStoreChange) : () => {};
    },
    [ctx],
  );

  const config = useSyncExternalStore(
    subscribe,
    () => getThemeController(ctx)?.getConfig() ?? DEFAULT_THEME_CONFIG,
    () => DEFAULT_THEME_CONFIG,
  );

  const controller = getThemeController(ctx);

  return (
    <div className="flex flex-col gap-3 text-xs text-foreground" data-testid="theme-settings-panel">
      <section aria-label="图标主题" className="flex flex-col gap-1.5">
        <strong><LayersIcon size={14} aria-hidden="true" /> 图标主题</strong>
        <div className="grid grid-cols-2 gap-1.5">
          {(Object.keys(iconThemes) as IconTheme[]).map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={config.iconTheme === mode}
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-2 py-2 hover:bg-accent aria-pressed:border-primary aria-pressed:bg-primary/10"
              onClick={() => controller?.setIconTheme(mode)}
            >
              {iconThemes[mode]}
              <span className="flex gap-1.5">
                <FolderIcon previewTheme={mode} size={18} />
                <ImageIcon previewTheme={mode} size={18} />
                <SettingsIcon previewTheme={mode} size={18} />
              </span>
            </button>
          ))}
        </div>
        <span className="text-muted-foreground">
          切换后立即应用到所有工作空间。缺少对应风格时使用同库的其他样式。
        </span>
      </section>
      <div className="flex flex-col gap-1.5">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          <ImageIcon size={14} aria-hidden="true" /> 预设主题
        </span>
        <div className="grid grid-cols-2 gap-1.5">
          {THEME_PRESETS.map((preset) => {
            const active = config.presetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                data-theme-preset={preset.id}
                aria-pressed={active}
                onClick={() => controller?.setPreset(preset.id)}
                className={
                  active
                    ? 'flex items-center gap-1.5 rounded-md border border-primary bg-primary/15 px-2 py-1.5 text-left text-[11px] font-medium text-foreground'
                    : 'flex items-center gap-1.5 rounded-md border border-border bg-popover px-2 py-1.5 text-left text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground'
                }
              >
                <span
                  className="h-3 w-3 shrink-0 rounded-full border border-[var(--fl-border-control)]"
                  style={{ background: preset.tokens.background }}
                />
                <span className="truncate">{preset.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            <CircleIcon size={14} aria-hidden="true" /> 强调色
          </span>
          {config.accentOverride ? (
            <button
              type="button"
              onClick={() => controller?.setAccentOverride(null)}
              className="text-[10px] text-muted-foreground hover:text-foreground"
            >
              <UndoIcon size={14} aria-hidden="true" /> 默认
            </button>
          ) : null}
        </div>
        <div className="flex items-center gap-1.5">
          {THEME_ACCENT_SWATCHES.map((swatch) => {
            const active = config.accentOverride === swatch.value;
            return (
              <button
                key={swatch.value}
                type="button"
                title={swatch.label}
                aria-label={`强调色 ${swatch.label}`}
                aria-pressed={active}
                onClick={() => controller?.setAccentOverride(swatch.value)}
                className={
                  active
                    ? 'h-5 w-5 rounded-full ring-2 ring-foreground ring-offset-1 ring-offset-card'
                    : 'h-5 w-5 rounded-full border border-border transition-transform hover:scale-110'
                }
                style={{ background: swatch.value }}
              />
            );
          })}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          <SquareIcon size={14} aria-hidden="true" /> 通用圆角
        </span>
        <div className="grid grid-cols-4 gap-1">
          {RADIUS_OPTIONS.map((option) => {
            const active = config.radius === option.id;
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={active}
                onClick={() => controller?.setRadius(option.id)}
                className={
                  active
                    ? 'rounded-md border border-primary bg-primary/15 py-1 text-[11px] font-semibold text-foreground'
                    : 'rounded-md border border-border bg-popover py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground'
                }
              >
                <SquareIcon size={14} aria-hidden="true" /> {option.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          <LayersIcon size={14} aria-hidden="true" /> 分类圆角
        </span>
        {RADIUS_CATEGORY_OPTIONS.map(({ id, label }) => (
          <label key={id} className="flex items-center justify-between gap-2">
            <span>{id === 'card' ? <FileIcon size={14} aria-hidden="true" /> : id === 'node' ? <NetworkIcon size={14} aria-hidden="true" /> : <SquareIcon size={14} aria-hidden="true" />} {label}</span>
            <select
              aria-label={`${label}圆角`}
              value={config.radiusOverrides[id]}
              onChange={(event) =>
                controller?.setCategoryRadius(id, event.target.value as CategoryRadius)
              }
              className="rounded-md border border-border bg-popover px-2 py-1 text-[11px] text-foreground"
            >
              <option value="default">跟随通用</option>
              {RADIUS_OPTIONS.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label === '直角' ? '直角' : `${option.label}圆角`}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>

      <div className="flex justify-end pt-1">
        <button
          type="button"
          onClick={() => controller?.reset()}
          className="rounded-md border border-border bg-popover px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <UndoIcon size={14} aria-hidden="true" /> 重置主题
        </button>
      </div>
    </div>
  );
}
