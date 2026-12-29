import type { FrontendPluginDefinition } from '@core/kernel';

export function discoverPlugins(entries: Record<string, FrontendPluginDefinition>) {
  const ids = new Set<string>();
  return Object.entries(entries).map(([path, plugin]) => {
    const id = plugin?.manifest?.id;
    if (!id || typeof plugin.apply !== 'function') throw new Error('Invalid plugin entry: ' + path);
    if (ids.has(id)) throw new Error('Duplicate plugin ID: ' + id);
    ids.add(id);
    return plugin;
  });
}

export const BUILTIN_FRONTEND_PLUGINS: readonly FrontendPluginDefinition[] = discoverPlugins(
  import.meta.glob<FrontendPluginDefinition>(['./*/index.ts', '!./__tests__/**'], {
    eager: true,
    import: 'default',
  }),
);
