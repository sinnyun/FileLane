import type { TraceDrawBatchGenerateRowResult } from '@shared/protocol';

export interface ScaffoldRow {
  id: string;
  enabled: boolean;
  outputFormat: 'cdr' | 'psd' | 'tracedraw';
  layout?: 'blank' | 'material' | 'poster' | 'text' | 'archive';
  templateId: string;
  outputName: string;
  targetSubdir: string;
  values: Record<string, string | number | boolean>;
  /** Session-only: switching templates must not destroy a row's unmatched fields. */
  templateValueDrafts?: Record<string, Record<string, string | number | boolean>>;
  widthMm: number;
  heightMm: number;
  dpi: number;
  fitToA3: boolean;
  groupName: string;
  paletteColors: string[];
  lastResult?: TraceDrawBatchGenerateRowResult;
}

export interface ProjectScaffoldService {
  isOpen(): boolean;
  openPanel(): void;
  closePanel(): void;
  togglePanel(): void;
  subscribe(listener: () => void): () => void;
}

declare module 'cordis' {
  interface Context {
    projectScaffold?: ProjectScaffoldService;
  }
}
