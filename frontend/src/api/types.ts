/**
 * Wire contract shared with the Rust backend.
 * Mirrors `backend/src-tauri/src/api/models.rs` (camelCase JSON keys).
 */

export interface HealthResponse {
  status: 'ok';
  service: string;
  version: string;
  apiVersion: string;
  uptimeSeconds: number;
}

export interface SystemInfoResponse {
  appName: string;
  appVersion: string;
  service: string;
  apiVersion: string;
  tauriVersion: string;
  os: string;
  osFamily: string;
  arch: string;
  pid: number;
  uptimeSeconds: number;
}

export interface EchoResponse {
  echo: string;
  length: number;
  receivedAt: string;
}

export interface ApiErrorBody {
  code: string;
  message: string;
}

export interface ApiErrorEnvelope {
  error: ApiErrorBody;
}

export type RootKind = 'workspace' | 'home' | 'desktop' | 'documents' | 'downloads' | 'drive';

export interface RootEntry {
  id: string;
  label: string;
  path: string;
  kind: RootKind;
}

export interface FsRootsResponse {
  roots: RootEntry[];
  defaultRoot: string;
}

export type FsEntryKind = 'dir' | 'file' | 'symlink';

export interface FsEntry {
  name: string;
  path: string;
  kind: FsEntryKind;
  size: number | null;
  extension: string | null;
  modifiedAt: string | null;
  isHidden: boolean;
  isReadonly: boolean;
  hasChildren: boolean | null;
}

export interface FsListResponse {
  path: string;
  name: string;
  parent: string | null;
  entries: FsEntry[];
  totalCount: number;
  hiddenCount: number;
  truncated: boolean;
}

export interface FsPreviewResponse {
  path: string;
  name: string;
  size: number;
  extension: string | null;
  mimeHint: string;
  modifiedAt: string | null;
  createdAt: string | null;
  isReadonly: boolean;
  isImage: boolean;
  isBinary: boolean;
  truncated: boolean;
  lineCount: number | null;
  content: string | null;
}

export interface FsSearchResponse {
  root: string;
  query: string;
  results: FsEntry[];
  visited: number;
  truncated: boolean;
}

export interface DeleteResponse {
  deleted: boolean;
  path: string;
}

export interface OpenResponse {
  opened: boolean;
  path: string;
}
