import type {
  ApiErrorEnvelope,
  DeleteResponse,
  EchoResponse,
  FsEntry,
  FsListResponse,
  FsPreviewResponse,
  FsRootsResponse,
  FsSearchResponse,
  HealthResponse,
  OpenResponse,
  SystemInfoResponse,
} from './types';

/** Fallback used when `VITE_API_BASE_URL` is not defined (for example in unit tests). */
const FALLBACK_API_BASE_URL = 'http://127.0.0.1:47821/api';

/** Maximum echo message length, measured in Unicode code points. Mirrors the backend. */
export const ECHO_MAX_CHARS = 280;

/** Base URL for every API request, without a trailing slash. */
export const API_BASE_URL = normalizeBaseUrl(
  import.meta.env.VITE_API_BASE_URL ?? FALLBACK_API_BASE_URL,
);

/** Human-readable form of the API base URL for the UI. */
export const API_DISPLAY_URL = API_BASE_URL.startsWith('http')
  ? API_BASE_URL.replace(/^https?:\/\//, '')
  : `127.0.0.1:47821${API_BASE_URL.startsWith('/') ? API_BASE_URL : `/${API_BASE_URL}`}`;

/** Error thrown for every failed API call, including network failures (`status === 0`). */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

function normalizeBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return FALLBACK_API_BASE_URL;
  }
  return trimmed.replace(/\/+$/, '');
}

function isApiErrorEnvelope(value: unknown): value is ApiErrorEnvelope {
  if (typeof value !== 'object' || value === null || !('error' in value)) {
    return false;
  }

  const error = (value as { error?: unknown }).error;
  if (typeof error !== 'object' || error === null) {
    return false;
  }

  const candidate = error as { code?: unknown; message?: unknown };
  return typeof candidate.code === 'string' && typeof candidate.message === 'string';
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  if (init.body !== undefined) {
    headers.set('Content-Type', 'application/json');
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, { ...init, headers });
  } catch {
    throw new ApiError('Unable to reach the FileLane backend.', 0, 'network_error');
  }

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    if (isApiErrorEnvelope(payload)) {
      throw new ApiError(payload.error.message, response.status, payload.error.code);
    }
    throw new ApiError(
      `Request failed with HTTP ${response.status}.`,
      response.status,
      'http_error',
    );
  }

  return payload as T;
}

/** `GET /api/health` */
export function getHealth(): Promise<HealthResponse> {
  return request<HealthResponse>('/health');
}

/** `GET /api/system` */
export function getSystemInfo(): Promise<SystemInfoResponse> {
  return request<SystemInfoResponse>('/system');
}

/** `POST /api/echo` */
export function sendEcho(message: string): Promise<EchoResponse> {
  return request<EchoResponse>('/echo', {
    method: 'POST',
    body: JSON.stringify({ message }),
  });
}

function buildQuery(params: Record<string, string | number | boolean | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') {
      search.set(key, String(value));
    }
  }
  const encoded = search.toString();
  return encoded ? `?${encoded}` : '';
}

/** `GET /api/fs/roots` */
export function getFsRoots(): Promise<FsRootsResponse> {
  return request<FsRootsResponse>('/fs/roots');
}

/** `GET /api/fs/list` */
export function listDirectory(
  path: string | undefined,
  options: { showHidden?: boolean; limit?: number } = {},
): Promise<FsListResponse> {
  const query = buildQuery({
    path,
    showHidden: options.showHidden,
    limit: options.limit,
  });
  return request<FsListResponse>(`/fs/list${query}`);
}

/** `GET /api/fs/preview` */
export function previewFile(path: string): Promise<FsPreviewResponse> {
  return request<FsPreviewResponse>(`/fs/preview${buildQuery({ path })}`);
}

/** URL for `GET /api/fs/raw` (image preview nodes). */
export function getRawFileUrl(path: string): string {
  return `${API_BASE_URL}/fs/raw${buildQuery({ path })}`;
}

/** `GET /api/fs/search` */
export function searchFiles(
  root: string,
  query: string,
  options: { limit?: number; showHidden?: boolean } = {},
): Promise<FsSearchResponse> {
  return request<FsSearchResponse>(
    `/fs/search${buildQuery({
      root,
      query,
      limit: options.limit,
      showHidden: options.showHidden,
    })}`,
  );
}

/** `POST /api/fs/mkdir` */
export function createDirectory(parentPath: string, name: string): Promise<FsEntry> {
  return request<FsEntry>('/fs/mkdir', {
    method: 'POST',
    body: JSON.stringify({ parentPath, name }),
  });
}

/** `POST /api/fs/rename` */
export function renameEntry(path: string, newName: string): Promise<FsEntry> {
  return request<FsEntry>('/fs/rename', {
    method: 'POST',
    body: JSON.stringify({ path, newName }),
  });
}

/** `POST /api/fs/move` */
export function moveEntry(sourcePath: string, targetDir: string): Promise<FsEntry> {
  return request<FsEntry>('/fs/move', {
    method: 'POST',
    body: JSON.stringify({ sourcePath, targetDir }),
  });
}

/** `POST /api/fs/delete` */
export function deleteEntry(path: string, recursive = false): Promise<DeleteResponse> {
  return request<DeleteResponse>('/fs/delete', {
    method: 'POST',
    body: JSON.stringify({ path, recursive }),
  });
}

/** `POST /api/fs/open` */
export function openEntry(path: string): Promise<OpenResponse> {
  return request<OpenResponse>('/fs/open', {
    method: 'POST',
    body: JSON.stringify({ path }),
  });
}
