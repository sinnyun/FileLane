import {
  createContext,
  useContext,
  createElement,
  useSyncExternalStore,
  type ComponentPropsWithRef,
  type ReactNode,
} from 'react';
import type { KubaiIconComponent } from 'kubai-icons-react';

export const iconThemes = {
  line: '线性',
  fill: '填充',
  duotone: '双色',
  color: '分层彩色',
} as const;
export type IconTheme = keyof typeof iconThemes;
export function isIconTheme(value: unknown): value is IconTheme {
  return typeof value === 'string' && Object.hasOwn(iconThemes, value);
}
export const themeStorageKey = 'filelane:ui-theme:v1';
function readTheme(): IconTheme {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(themeStorageKey) ?? '{}')?.iconTheme;
    if (isIconTheme(value)) return value;
  } catch {
    /* Storage may be unavailable in a preview window. */
  }
  return 'line';
}
const Theme = createContext<IconTheme>('line');
const listeners = new Set<() => void>();
let currentTheme = readTheme();

export function applyIconTheme(theme: IconTheme) {
  if (currentTheme === theme) return;
  currentTheme = theme;
  for (const notify of listeners) notify();
}

function onStorage(event: StorageEvent) {
  if (event.key === themeStorageKey || event.key === null) applyIconTheme(readTheme());
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  if (listeners.size === 1) window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(notify);
    if (!listeners.size) window.removeEventListener('storage', onStorage);
  };
}

export function IconThemeProvider({ children }: { children: ReactNode }) {
  const theme = useSyncExternalStore(subscribe, () => currentTheme);
  return createElement(Theme.Provider, { value: theme }, children);
}

type Glyph = KubaiIconComponent;
type Props = ComponentPropsWithRef<Glyph> & { previewTheme?: IconTheme };
export function themedIcon(
  Line: Glyph,
  Duo: Glyph | undefined,
  Color: Glyph | undefined,
  tint: string,
) {
  return function ThemedIcon({ previewTheme, ...props }: Props) {
    const current = useContext(Theme);
    const mode = previewTheme ?? current;
    const Icon =
      mode === 'color' ? (Color ?? Duo ?? Line) : mode === 'duotone' ? (Duo ?? Line) : Line;
    const variant =
      Icon === Line
        ? mode === 'fill'
          ? 'fill'
          : mode === 'duotone'
            ? 'line-duo'
            : 'outline'
        : mode === 'color'
          ? 'color'
          : undefined;
    return createElement(Icon, {
      ...props,
      variant: props.variant ?? variant,
      color: props.color ?? (mode === 'color' ? tint : undefined),
      badgeColor: props.badgeColor ?? (mode === 'color' ? 'semantic' : undefined),
      ...{ 'data-icon-theme': mode },
    });
  };
}
