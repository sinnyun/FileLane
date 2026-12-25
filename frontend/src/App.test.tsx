import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import App from './App';
import { API_BASE_URL } from './api/client';
import type {
  FsListResponse,
  FsPreviewResponse,
  FsRootsResponse,
  HealthResponse,
  SystemInfoResponse,
} from './api/types';

const HEALTH: HealthResponse = {
  status: 'ok',
  service: 'filelane-backend',
  version: '0.1.0',
  apiVersion: 'v1',
  uptimeSeconds: 42,
};

const SYSTEM: SystemInfoResponse = {
  appName: 'FileLane',
  appVersion: '0.1.0',
  service: 'filelane-backend',
  apiVersion: 'v1',
  tauriVersion: '2.13.1',
  os: 'windows',
  osFamily: 'windows',
  arch: 'x86_64',
  pid: 4242,
  uptimeSeconds: 42,
};

const ROOTS: FsRootsResponse = {
  defaultRoot: 'F:\\Workspace',
  roots: [
    { id: 'workspace', label: '当前工作区', path: 'F:\\Workspace', kind: 'workspace' },
    { id: 'drive-f', label: '磁盘 F:', path: 'F:\\', kind: 'drive' },
  ],
};

const ROOT_LIST: FsListResponse = {
  path: 'F:\\Workspace',
  name: 'Workspace',
  parent: 'F:\\',
  entries: [
    {
      name: 'src',
      path: 'F:\\Workspace\\src',
      kind: 'dir',
      size: null,
      extension: null,
      modifiedAt: '2026-12-25T10:00:00.000Z',
      isHidden: false,
      isReadonly: false,
      hasChildren: true,
    },
    {
      name: 'README.md',
      path: 'F:\\Workspace\\README.md',
      kind: 'file',
      size: 128,
      extension: 'md',
      modifiedAt: '2026-12-25T10:00:00.000Z',
      isHidden: false,
      isReadonly: false,
      hasChildren: null,
    },
  ],
  totalCount: 2,
  hiddenCount: 0,
  truncated: false,
};

const SRC_LIST: FsListResponse = {
  path: 'F:\\Workspace\\src',
  name: 'src',
  parent: 'F:\\Workspace',
  entries: [
    {
      name: 'main.tsx',
      path: 'F:\\Workspace\\src\\main.tsx',
      kind: 'file',
      size: 256,
      extension: 'tsx',
      modifiedAt: '2026-12-25T10:05:00.000Z',
      isHidden: false,
      isReadonly: false,
      hasChildren: null,
    },
  ],
  totalCount: 1,
  hiddenCount: 0,
  truncated: false,
};

const README_PREVIEW: FsPreviewResponse = {
  path: 'F:\\Workspace\\README.md',
  name: 'README.md',
  size: 128,
  extension: 'md',
  mimeHint: 'text/markdown',
  modifiedAt: '2026-12-25T10:00:00.000Z',
  createdAt: '2026-12-25T09:00:00.000Z',
  isReadonly: false,
  isImage: false,
  isBinary: false,
  truncated: false,
  lineCount: 2,
  content: '# FileLane\nNode-based canvas explorer',
};

interface MockResponse {
  body: unknown;
  status?: number;
}

function jsonResponse({ body, status = 200 }: MockResponse): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

function createApiHandler() {
  return (url: string, init?: RequestInit): MockResponse => {
    const parsed = new URL(url);
    const full = `${parsed.origin}${parsed.pathname}`;

    if (full === `${API_BASE_URL}/health`) return { body: HEALTH };
    if (full === `${API_BASE_URL}/system`) return { body: SYSTEM };
    if (full === `${API_BASE_URL}/fs/roots`) return { body: ROOTS };
    if (full === `${API_BASE_URL}/fs/list`) {
      const path = parsed.searchParams.get('path');
      if (path === 'F:\\Workspace\\src') return { body: SRC_LIST };
      return { body: ROOT_LIST };
    }
    if (full === `${API_BASE_URL}/fs/preview`) {
      return { body: README_PREVIEW };
    }
    if (full === `${API_BASE_URL}/fs/search`) {
      return {
        body: {
          root: 'F:\\Workspace',
          query: parsed.searchParams.get('query') ?? '',
          results: [README_PREVIEW],
          visited: 3,
          truncated: false,
        },
      };
    }
    if (full === `${API_BASE_URL}/fs/mkdir` && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { parentPath: string; name: string };
      return {
        body: {
          name: body.name,
          path: `${body.parentPath}\\${body.name}`,
          kind: 'dir',
          size: null,
          extension: null,
          modifiedAt: '2026-12-25T10:10:00.000Z',
          isHidden: false,
          isReadonly: false,
          hasChildren: false,
        },
      };
    }
    return { body: { error: { code: 'not_found', message: 'Not found' } }, status: 404 };
  };
}

function stubApiFetch(handler = createApiHandler()) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    jsonResponse(handler(String(input), init)),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('FileLane canvas file explorer', () => {
  it('loads the root folder node and expands a child folder and file preview node', async () => {
    stubApiFetch();
    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByText('src')).toBeInTheDocument();
    expect(screen.getByText('README.md')).toBeInTheDocument();
    expect(screen.getByText('1 节点')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /src/ }));
    expect(await screen.findByText('main.tsx')).toBeInTheDocument();
    expect(screen.getByText('2 节点')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /README\.md/ }));
    expect(await screen.findByText(/Node-based canvas explorer/)).toBeInTheDocument();
    expect(screen.getByText('3 节点')).toBeInTheDocument();
  });

  it('opens the new folder modal and submits mkdir request', async () => {
    const fetchMock = stubApiFetch();
    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByText('src')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '新建文件夹' }));

    const input = screen.getByLabelText('文件夹名称');
    await user.type(input, 'assets');
    await user.click(screen.getByRole('button', { name: '创建' }));

    await waitFor(() => {
      const mkdirCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/fs/mkdir'));
      expect(mkdirCall).toBeDefined();
      expect(JSON.parse(String(mkdirCall?.[1]?.body))).toEqual({
        parentPath: 'F:\\Workspace',
        name: 'assets',
      });
    });
  });

  it('shows offline state and recovers when the backend reconnects', async () => {
    let online = false;
    const handler = createApiHandler();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (!online) {
          throw new TypeError('Failed to fetch');
        }
        return jsonResponse(handler(String(input), init));
      }),
    );

    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByText('暂时无法连接本机文件服务')).toBeInTheDocument();
    expect(screen.getAllByText('后端未连接').length).toBeGreaterThanOrEqual(1);

    online = true;
    await user.click(screen.getByRole('button', { name: '重新连接' }));

    expect(await screen.findByText('README.md')).toBeInTheDocument();
    expect(screen.getByText('后端已连接')).toBeInTheDocument();
  });
});
