import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FrontendKernel } from '@core/kernel';
import { IPC_COMMANDS, type ManagedAppsSnapshot } from '@shared/protocol';
import { featureAppManagerPlugin } from '../feature-app-manager';
import { AppManagerPanel } from '../feature-app-manager/components/AppManagerPanel';

const kernels: FrontendKernel[] = [];

function createKernel(isTauri = true) {
  const kernel = new FrontendKernel();
  kernels.push(kernel);
  vi.spyOn(kernel.bridge, 'isTauri').mockReturnValue(isTauri);
  return kernel;
}

function makeSnapshot(overrides?: Partial<ManagedAppsSnapshot>): ManagedAppsSnapshot {
  return {
    apps: [
      {
        spec: {
          id: 'zpaqfranz',
          name: 'zpaqfranz',
          category: 'builtin',
          description: '项目库分卷归档引擎',
          homepageUrl: 'https://github.com/fcorbelli/zpaqfranz/releases',
          builtin: true,
          integrationKind: 'zpaq',
          source: {
            kind: 'directUrl',
            downloadUrl: 'https://github.com/fcorbelli/zpaqfranz/releases/latest/download/zpaqfranz-full.exe',
          },
        },
        installed: true,
        source: 'managed',
        path: 'C:/FileLane/tools/zpaqfranz.exe',
        managedDir: 'C:/FileLane/tools',
        customPath: null,
        installedVersion: '65.12',
        latestVersion: null,
        latestReleaseUrl: null,
        hasUpdate: false,
        launchable: true,
        minimumVersion: '65.11',
        versionOk: true,
        error: null,
      },
      {
        spec: {
          id: 'tracedraw',
          name: 'TraceDraw',
          category: 'builtin',
          description: '开源 .cdr 矢量引擎与 MCP 服务',
          homepageUrl: 'https://github.com/tracedraw/tracedraw/releases',
          builtin: true,
          integrationKind: 'tracedraw',
          source: {
            kind: 'githubRelease',
            owner: 'tracedraw',
            repo: 'tracedraw',
            assetPatterns: ['*win*x64*.zip'],
            includePrerelease: false,
          },
        },
        installed: true,
        source: 'managed',
        path: 'C:/FileLane/tools/tracedraw/tracedraw.exe',
        managedDir: 'C:/FileLane/tools/tracedraw',
        customPath: null,
        installedVersion: '0.57.0',
        latestVersion: '0.58.0',
        latestReleaseUrl: null,
        hasUpdate: true,
        launchable: true,
        minimumVersion: null,
        versionOk: true,
        error: null,
      },
      {
        spec: {
          id: 'argus',
          name: 'Argus',
          category: 'system',
          description: 'Rust + GPUI 任务管理器，30 天负载历史',
          homepageUrl: 'https://github.com/Ray-lea/Argus',
          builtin: true,
          integrationKind: 'none',
          source: {
            kind: 'githubRelease',
            owner: 'Ray-lea',
            repo: 'Argus',
            assetPatterns: ['*win*x64*.zip'],
            includePrerelease: false,
          },
        },
        installed: false,
        source: 'none',
        path: null,
        managedDir: 'D:/Apps/argus',
        customPath: null,
        installedVersion: null,
        latestVersion: null,
        latestReleaseUrl: null,
        hasUpdate: false,
        launchable: false,
        minimumVersion: null,
        versionOk: false,
        error: null,
      },
    ],
    settings: {
      storageDir: 'D:/Apps',
      defaultStorageDir: 'C:/FileLane/tools',
      mirrorPrefix: 'https://ghfast.top/',
    },
    ...overrides,
  };
}

afterEach(async () => {
  cleanup();
  while (kernels.length > 0) {
    await kernels.pop()!.dispose();
  }
  vi.restoreAllMocks();
});

describe('feature-app-manager plugin', () => {
  it('registers apps service, settings section, and title action on desktop and cleans up on dispose', async () => {
    const kernel = createKernel(true);
    kernel.registerPlugin(featureAppManagerPlugin);
    await kernel.enablePlugin(featureAppManagerPlugin.manifest.id);

    expect(kernel.ctx.get('apps')).toBeTruthy();
    expect(kernel.ui.getSnapshot().settings.some((s) => s.id === 'app-manager')).toBe(true);
    expect(kernel.ui.getSnapshot().titleActions.some((a) => a.id === 'app-manager')).toBe(true);

    await kernel.disablePlugin(featureAppManagerPlugin.manifest.id);

    expect(kernel.ctx.get('apps')).toBeUndefined();
    expect(kernel.ui.getSnapshot().settings.some((s) => s.id === 'app-manager')).toBe(false);
    expect(kernel.ui.getSnapshot().titleActions.some((a) => a.id === 'app-manager')).toBe(false);
  });

  it('renders consolidated catalog, filters by category/search, imports GitHub URL, saves settings, and pings TraceDraw MCP', async () => {
    const kernel = createKernel(true);
    kernel.registerPlugin(featureAppManagerPlugin);
    await kernel.enablePlugin(featureAppManagerPlugin.manifest.id);

    const invoke = vi.spyOn(kernel.bridge, 'invoke').mockImplementation(async (cmd, payload) => {
      if (cmd === IPC_COMMANDS.LIBRARY_TOOLS) {
        return { activeMounts: [] };
      }
      if (cmd === IPC_COMMANDS.TRACEDRAW_PING) {
        return {
          ok: true,
          path: 'C:/FileLane/tools/tracedraw/tracedraw.exe',
          version: '0.57.0',
          protocolVersion: '2024-11-05',
          tools: [{ name: 'inspect_cdr', description: 'Inspect CDR file' }],
        };
      }
      if (cmd === IPC_COMMANDS.APPS_MANAGE) {
        const req = payload as { action: string; githubUrl?: string; storageDir?: string };
        if (req.action === 'addFromGithubUrl') {
          return makeSnapshot({
            message: '已自动识别 Everything',
            apps: [
              ...makeSnapshot().apps,
              {
                spec: {
                  id: 'everything',
                  name: 'Everything',
                  category: 'dev',
                  description: 'Fast file search',
                  homepageUrl: req.githubUrl ?? 'https://github.com/example/everything',
                  builtin: false,
                  integrationKind: 'none',
                  source: {
                    kind: 'githubRelease',
                    owner: 'example',
                    repo: 'everything',
                    assetPatterns: ['*win*x64*.zip'],
                    includePrerelease: false,
                  },
                },
                installed: false,
                source: 'none',
                path: null,
                managedDir: 'D:/Apps/everything',
                customPath: null,
                installedVersion: null,
                latestVersion: '1.4.1',
                latestReleaseUrl: null,
                hasUpdate: false,
                launchable: false,
                minimumVersion: null,
                versionOk: false,
                error: null,
              },
            ],
          });
        }
        if (req.action === 'saveSettings') {
          return makeSnapshot({
            message: '已保存存放与镜像设置',
            settings: {
              storageDir: req.storageDir ?? 'D:/Apps',
              defaultStorageDir: 'C:/FileLane/tools',
              mirrorPrefix: 'https://ghfast.top/',
            },
          });
        }
        return makeSnapshot();
      }
      throw new Error(`Unexpected command: ${String(cmd)}`);
    });

    render(<AppManagerPanel ctx={kernel.ctx} />);
    for (const label of ['检查全部更新', '添加软件', '存放与镜像', '智能识别添加']) {
      expect(screen.getByRole('button', {name: label}).querySelector('svg')).not.toBeNull();
    }
    expect(screen.getByRole('tab', {name: '系统与清理'}).querySelector('svg[aria-hidden="true"]')).not.toBeNull();

    await waitFor(() => {
      expect(screen.getByText('zpaqfranz')).toBeTruthy();
    });
    expect(screen.getByText('TraceDraw')).toBeTruthy();
    expect(screen.getByText('Argus')).toBeTruthy();

    // Filter by system category
    fireEvent.click(screen.getByRole('tab', { name: '系统与清理' }));
    expect(screen.queryByText('zpaqfranz')).toBeNull();
    expect(screen.getByText('Argus')).toBeTruthy();

    // Switch back to all and import from GitHub URL
    fireEvent.click(screen.getByRole('tab', { name: '全部' }));
    fireEvent.change(screen.getByLabelText('GitHub 仓库链接'), {
      target: { value: 'https://github.com/example/everything' },
    });
    fireEvent.click(screen.getByRole('button', { name: '智能识别添加' }));

    await waitFor(() => {
      expect(screen.getByText('Everything')).toBeTruthy();
    });
    expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.APPS_MANAGE, {
      action: 'addFromGithubUrl',
      githubUrl: 'https://github.com/example/everything',
      mirrorPrefix: 'https://ghfast.top/',
    });

    // Save storage settings
    fireEvent.click(screen.getByRole('button', { name: '存放与镜像' }));
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }));
    await waitFor(() => {
      expect(screen.getByText('已保存存放与镜像设置')).toBeTruthy();
    });

    // Test TraceDraw MCP ping
    fireEvent.click(screen.getByRole('button', { name: '测试 MCP 连接' }));
    await waitFor(() => {
      expect(screen.getByText('inspect_cdr')).toBeTruthy();
    });
  });
});
