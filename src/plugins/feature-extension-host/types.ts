import type { ExtensionRecord } from '@shared/extensionHost';
import type { ExtensionHostService } from './logic/service';

export interface ExtensionSnapshot {
  records: readonly ExtensionRecord[];
  pending: string | null;
  error: string | null;
  loaded: boolean;
}

declare module 'cordis' {
  interface Context { extensionHost?: ExtensionHostService }
}
