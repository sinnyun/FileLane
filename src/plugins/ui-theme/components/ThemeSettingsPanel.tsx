import { iconThemes, type IconTheme } from '@shared/iconTheme';
import {
  CheckIcon,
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
import {
  DEFAULT_THEME_CONFIG,
  getThemePreset,
  THEME_ACCENT_SWATCHES,
  THEME_PRESETS,
} from '../logic/presets';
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
  const activePreset = getThemePreset(config.presetId);
  const isLightScheme = activePreset.tokens.colorScheme === 'light';
  const activeSwatch = config.accentOverride
    ? THEME_ACCENT_SWATCHES.find(
        (swatch) =>
          swatch.value.toLowerCase() === config.accentOverride!.toLowerCase() ||
          swatch.lightValue.toLowerCase() === config.accentOverride!.toLowerCase(),
      )
    : null;

  return (
    <div className="flex flex-col gap-3 text-xs text-foreground" data-testid="theme-settings-panel">
      <section aria-label="图标主题" className="flex flex-col gap-1.5">
        <strong className="inline-flex items-center gap-1.5"><LayersIcon size={14} aria-hidden="true" /> 图标主题</strong>
        <div className="grid grid-cols-2 gap-1.5">
          {(Object.keys(iconThemes) as IconTheme[]).map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={config.iconTheme === mode}
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-2.5 py-2 hover:bg-accent aria-pressed:border-primary aria-pressed:bg-primary/10"
              onClick={() => controller?.setIconTheme(mode)}
            >
              <span>{iconThemes[mode]}</span>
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
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground">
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
                title={preset.description}
                onClick={() => controller?.setPreset(preset.id)}
                className={
                  active
                    ? 'flex items-center gap-2 rounded-md border border-primary bg-primary/12 px-2.5 py-1.5 text-left text-[12px] font-medium text-foreground'
                    : 'flex items-center gap-2 rounded-md border border-border bg-popover px-2.5 py-1.5 text-left text-[12px] font-medium text-foreground/85 transition-colors hover:bg-accent hover:text-foreground'
                }
              >
                <span
                  aria-hidden="true"
                  className="inline-flex h-4 w-7 shrink-0 overflow-hidden rounded border border-[var(--fl-border-control)]"
                >
                  <span className="w-1/2 h-full" style={{ background: preset.tokens.background }} />
                  <span className="w-1/4 h-full" style={{ background: preset.tokens.card }} />
                  <span className="w-1/4 h-full" style={{ background: preset.tokens.primary }} />
                </span>
                <span className="min-w-0 flex-1 truncate">{preset.label}</span>
                {active ? <CheckIcon size={13} aria-hidden="true" className="shrink-0 text-primary" /> : null}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground">
            <CircleIcon size={14} aria-hidden="true" /> 强调色
            <span className="font-normal text-foreground/80">
              · {activeSwatch ? activeSwatch.label : '跟随主题默认'}
            </span>
          </span>
          {config.accentOverride ? (
            <button
              type="button"
              onClick={() => controller?.setAccentOverride(null)}
              className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
            >
              <UndoIcon size={13} aria-hidden="true" /> 恢复默认
            </button>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {THEME_ACCENT_SWATCHES.map((swatch) => {
            const active =
              config.accentOverride?.toLowerCase() === swatch.value.toLowerCase() ||
              config.accentOverride?.toLowerCase() === swatch.lightValue.toLowerCase();
            const displayColor = isLightScheme ? swatch.lightValue : swatch.value;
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
                    ? 'inline-flex h-6 w-6 items-center justify-center rounded-full ring-2 ring-foreground ring-offset-2 ring-offset-card'
                    : 'inline-flex h-6 w-6 items-center justify-center rounded-full border border-[var(--fl-border-control)] transition-transform hover:scale-110'
                }
                style={{
                  background: displayColor,
                  color: isLightScheme ? '#ffffff' : '#0b1020',
                }}
              >
                {active ? <CheckIcon size={12} aria-hidden="true" /> : null}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground">
          <SquareIcon size={14} aria-hidden="true" /> 通用圆角
        </span>
        <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="通用圆角">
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
                    ? 'inline-flex items-center justify-center gap-1 rounded-md border border-primary bg-primary/15 px-2 py-1.5 text-[12px] font-semibold text-primary'
                    : 'inline-flex items-center justify-center gap-1 rounded-md border border-border bg-popover px-2 py-1.5 text-[12px] text-foreground/85 hover:bg-accent hover:text-foreground'
                }
              >
                {active ? <CheckIcon size={12} aria-hidden="true" /> : null}
                <span>{option.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground">
          <LayersIcon size={14} aria-hidden="true" /> 分类圆角
        </span>
        {RADIUS_CATEGORY_OPTIONS.map(({ id, label }) => (
          <label key={id} className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5">
              {id === 'card' ? (
                <FileIcon size={14} aria-hidden="true" />
              ) : id === 'node' ? (
                <NetworkIcon size={14} aria-hidden="true" />
              ) : (
                <SquareIcon size={14} aria-hidden="true" />
              )}
              {label}
            </span>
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
          className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-border bg-popover px-3 py-1.5 text-[12px] text-foreground/85 transition-colors hover:bg-accent hover:text-foreground"
        >
          <UndoIcon size={14} aria-hidden="true" />
          <span>重置主题</span>
        </button>
      </div>
    </div>
  );
}
