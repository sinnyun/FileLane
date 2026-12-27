import { useSyncExternalStore } from 'react';
import type { SettingField } from '@core/services/ui.service';
const noop = () => () => {};
export function useFieldValue(f: SettingField) {
  return useSyncExternalStore<string | boolean | number>(f.subscribe ?? noop, () => f.value);
}
