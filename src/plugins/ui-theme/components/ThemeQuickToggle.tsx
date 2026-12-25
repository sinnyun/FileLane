import { useCallback, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import { getThemeController } from '../logic/controller';
import { DEFAULT_THEME_CONFIG, getThemePreset } from '../logic/presets';

export interface ThemeQuickToggleProps {
  ctx: Context;
}

export function ThemeQuickToggle({ ctx }: ThemeQuickToggleProps) {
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
  const preset = getThemePreset(config.presetId);

  return (
    <button
      type="button"
      className="fl-btn inline-flex items-center gap-1.5 rounded-md border border-border bg-popover px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
      title={`Current theme: ${preset.label} (click to cycle)`}
      aria-label="Switch Theme"
      data-testid="theme-quick-toggle"
      onClick={() => getThemeController(ctx)?.cyclePreset()}
    >
      <span
        className="inline-block h-2.5 w-2.5 rounded-full border border-border"
        style={{ background: config.accentOverride ?? preset.tokens.primary }}
      />
      <span>{preset.label}</span>
    </button>
  );
}
