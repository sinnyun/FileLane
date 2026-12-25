import { ApiError, ECHO_MAX_CHARS } from '../api/client';

/** Count user-perceived code points the same way the Rust backend counts `char`s. */
export function countCharacters(value: string): number {
  return Array.from(value).length;
}

/** Format an uptime in seconds as a compact Chinese duration. */
export function formatUptime(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));

  if (seconds < 60) {
    return `${seconds} 秒`;
  }

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${minutes} 分 ${String(seconds % 60).padStart(2, '0')} 秒`;
  }

  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours} 小时 ${String(minutes % 60).padStart(2, '0')} 分`;
  }

  const days = Math.floor(hours / 24);
  return `${days} 天 ${hours % 24} 小时`;
}

/** Format a local clock time as `HH:mm:ss`. */
export function formatClockTime(date: Date | null): string {
  if (date === null || Number.isNaN(date.getTime())) {
    return '—';
  }

  return new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}

/** Format an RFC 3339 timestamp returned by the backend as local `HH:mm:ss`. */
export function formatIsoTime(isoTimestamp: string): string {
  return formatClockTime(new Date(isoTimestamp));
}

/** Turn any thrown value into a helpful Chinese connection message. */
export function describeConnectionError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'network_error') {
      return '无法连接后端。请先运行 pnpm dev:api 或 pnpm dev，然后重试。';
    }
    return error.message;
  }

  if (error instanceof Error) {
    return error.message;
  }

  return '发生未知错误，请稍后重试。';
}

/** Map echo failures to concise, user-facing Chinese copy. */
export function describeEchoError(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'empty_message':
        return '消息不能为空，写点什么再发送。';
      case 'message_too_long':
        return `消息不能超过 ${ECHO_MAX_CHARS} 个字符。`;
      case 'invalid_payload':
        return '请求体格式不被后端接受（invalid_payload）。';
      case 'network_error':
        return '无法连接后端。请确认 pnpm dev:api 或桌面应用正在运行。';
      default:
        return error.message;
    }
  }

  if (error instanceof Error) {
    return error.message;
  }

  return '请求失败，请稍后重试。';
}

const OS_NAMES: Record<string, string> = {
  windows: 'Windows',
  macos: 'macOS',
  linux: 'Linux',
  ios: 'iOS',
  android: 'Android',
  freebsd: 'FreeBSD',
};

/** Friendly OS name with a graceful fallback to the raw identifier. */
export function formatOsName(os: string): string {
  return OS_NAMES[os.toLowerCase()] ?? os;
}

const ARCH_NAMES: Record<string, string> = {
  x86_64: 'x86_64',
  aarch64: 'ARM64',
  arm: 'ARM',
  x86: 'x86',
  riscv64: 'RISC-V 64',
};

/** Friendly CPU architecture name with a graceful fallback to the raw identifier. */
export function formatArchName(arch: string): string {
  return ARCH_NAMES[arch.toLowerCase()] ?? arch;
}

const HTTP_STATUS_TEXT: Record<number, string> = {
  200: 'OK',
  400: 'Bad Request',
  404: 'Not Found',
  405: 'Method Not Allowed',
  422: 'Unprocessable Entity',
  500: 'Internal Server Error',
};

/** Short HTTP reason phrase for status badges. */
export function formatHttpStatus(status: number): string {
  return `${status} ${HTTP_STATUS_TEXT[status] ?? 'Error'}`;
}

/** Format a byte count into a compact human-readable size string. */
export function formatFileSize(bytes: number | null): string {
  if (bytes === null || Number.isNaN(bytes) || bytes < 0) {
    return '—';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const precision = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(precision)} ${units[unitIndex]}`;
}

/** Format an ISO timestamp into a compact localized date-time string. */
export function formatDateTime(isoTimestamp: string | null): string {
  if (!isoTimestamp) {
    return '—';
  }
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) {
    return '—';
  }
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

/** Map filesystem API errors to concise Chinese messages. */
export function describeFsError(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'network_error':
        return '无法连接后端服务。请先运行 pnpm dev:api 或 pnpm dev。';
      case 'path_not_found':
        return '路径不存在，可能已被移动或删除。';
      case 'permission_denied':
        return '没有访问该路径的权限。';
      case 'already_exists':
        return '目标位置已存在同名文件或文件夹。';
      case 'not_a_directory':
        return '目标路径不是文件夹。';
      case 'invalid_name':
        return '名称不合法，不能包含路径分隔符或系统保留字符。';
      case 'invalid_destination':
        return '不能将文件夹移动到它自己或它的子文件夹中。';
      case 'cannot_rename_root':
      case 'cannot_move_root':
      case 'cannot_delete_root':
        return '不能对根目录或磁盘执行此操作。';
      default:
        return error.message;
    }
  }
  if (error instanceof Error) {
    return error.message;
  }
  return '操作失败，请稍后重试。';
}

export type FileCategory = 'code' | 'doc' | 'image' | 'data' | 'archive' | 'media' | 'generic';

const CODE_EXTS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'rs',
  'py',
  'go',
  'java',
  'c',
  'cpp',
  'h',
  'hpp',
  'cs',
  'css',
  'scss',
  'html',
  'htm',
  'vue',
  'svelte',
  'sh',
  'ps1',
  'bat',
  'sql',
  'kt',
  'swift',
  'rb',
  'php',
]);

const DOC_EXTS = new Set(['md', 'markdown', 'txt', 'pdf', 'doc', 'docx', 'rtf', 'log', 'csv']);
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp', 'avif']);
const DATA_EXTS = new Set(['json', 'yaml', 'yml', 'toml', 'xml', 'ini', 'env', 'lock', 'conf']);
const ARCHIVE_EXTS = new Set(['zip', 'tar', 'gz', 'tgz', '7z', 'rar', 'xz', 'bz2']);
const MEDIA_EXTS = new Set(['mp3', 'wav', 'flac', 'ogg', 'm4a', 'mp4', 'mkv', 'mov', 'webm', 'avi']);

export function getFileCategory(extension: string | null): FileCategory {
  if (!extension) {
    return 'generic';
  }
  const ext = extension.toLowerCase();
  if (CODE_EXTS.has(ext)) return 'code';
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (DATA_EXTS.has(ext)) return 'data';
  if (DOC_EXTS.has(ext)) return 'doc';
  if (ARCHIVE_EXTS.has(ext)) return 'archive';
  if (MEDIA_EXTS.has(ext)) return 'media';
  return 'generic';
}

export interface PathSegment {
  label: string;
  path: string;
}

/** Split either Windows or POSIX paths into clickable breadcrumb segments. */
export function splitPathSegments(fullPath: string): PathSegment[] {
  const trimmed = fullPath.trim();
  if (!trimmed) {
    return [];
  }

  const isWindows = /^[a-zA-Z]:[\\/]/.test(trimmed) || /^[a-zA-Z]:$/.test(trimmed);
  if (isWindows) {
    const drive = `${trimmed.slice(0, 2)}\\`;
    const rest = trimmed.slice(2).replace(/^[/\\]+/, '');
    const segments: PathSegment[] = [{ label: trimmed.slice(0, 2), path: drive }];
    if (!rest) {
      return segments;
    }
    let acc = drive.replace(/\\$/, '');
    for (const part of rest.split(/[/\\]+/).filter(Boolean)) {
      acc = `${acc}\\${part}`;
      segments.push({ label: part, path: acc });
    }
    return segments;
  }

  const isAbsoluteUnix = trimmed.startsWith('/');
  const parts = trimmed.split('/').filter(Boolean);
  const segments: PathSegment[] = isAbsoluteUnix ? [{ label: '/', path: '/' }] : [];
  let acc = isAbsoluteUnix ? '' : '';
  for (const part of parts) {
    acc = isAbsoluteUnix ? `${acc}/${part}` : acc ? `${acc}/${part}` : part;
    segments.push({ label: part, path: acc });
  }
  return segments;
}

/** Normalize path keys for comparison (case-insensitive on Windows-style paths). */
export function pathKey(path: string): string {
  const normalized = path.replace(/[\\/]+$/, '').replaceAll('/', '\\');
  if (/^[a-zA-Z]:$/.test(normalized)) {
    return `${normalized}\\`.toLowerCase();
  }
  if (/^[a-zA-Z]:\\/.test(normalized)) {
    return normalized.toLowerCase();
  }
  return path.replace(/\/+$/, '') || '/';
}
