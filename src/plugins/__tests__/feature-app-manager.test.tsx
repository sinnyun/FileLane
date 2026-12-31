import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FrontendKernel } from '@core/kernel';
import { IPC_COMMANDS, type ManagedAppsSnapshot, type ManagedAppsRequest } from '@shared/protocol';
import { featureAppManagerPlugin } from '../feature-app-manager';
import { AppLauncherButton } from '../feature-app-manager/components/AppLauncherButton';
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
        closeOnExit: false,
        closeOnExitSupported: false,
        lifecycleKind: 'internal',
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
        closeOnExit: false,
        closeOnExitSupported: true,
        lifecycleKind: 'collaborative',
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
        closeOnExit: false,
        closeOnExitSupported: false,
        lifecycleKind: 'independent',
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

  it('opens the app manager through the shared modeless collapsible floating panel', async () => {
    const kernel = createKernel(true);
    kernel.registerPlugin(featureAppManagerPlugin);
    await kernel.enablePlugin(featureAppManagerPlugin.manifest.id);
    vi.spyOn(kernel.bridge, 'invoke').mockImplementation(async (cmd) => {
      if (cmd === IPC_COMMANDS.LIBRARY_TOOLS) return { activeMounts: [] };
      if (cmd === IPC_COMMANDS.APPS_MANAGE) return makeSnapshot();
      throw new Error(`Unexpected command: ${String(cmd)}`);
    });

    render(<AppLauncherButton ctx={kernel.ctx} />);
    const trigger = screen.getByRole('button', { name: '应用与工具管理' });
    fireEvent.click(trigger);

    const panel = document.querySelector<HTMLElement>('[data-floating-panel-id="app-manager"]')!;
    expect(panel).toBeTruthy();
    expect(panel.closest('[data-floating-panel-mode]')).toHaveAttribute('data-floating-panel-mode', 'modeless');
    expect(panel.querySelector('[data-floating-panel-collapse]')).toBeTruthy();
    expect(panel.querySelectorAll('[data-floating-panel-resize]')).toHaveLength(8);
    expect(panel.querySelector('.fl-floating-panel-body > .fl-am')).toBeTruthy();
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(screen.getByText('zpaqfranz')).toBeTruthy());

    fireEvent.click(panel.querySelector('[data-floating-panel-collapse]')!);
    expect(panel).toHaveAttribute('data-floating-panel-collapsed', 'true');
    expect(screen.queryByText('zpaqfranz')).toBeNull();

    fireEvent.click(trigger);
    expect(document.querySelector('[data-floating-panel-id="app-manager"]')).toBeNull();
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
                closeOnExit: false,
                closeOnExitSupported: false,
                lifecycleKind: 'independent',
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
    expect(screen.getByRole('button', { name: '检查全部更新' }).querySelector('svg')).not.toBeNull();
    expect(screen.queryByRole('button', { name: '添加软件' })).toBeNull();
    expect(screen.queryByRole('button', { name: '存放与镜像' })).toBeNull();
    expect(screen.getByRole('tab', { name: '添加软件' }).querySelector('svg')).not.toBeNull();
    expect(screen.getByRole('tab', { name: '存放与镜像' }).querySelector('svg')).not.toBeNull();
    expect(screen.getByRole('tab', {name: '应用目录'})).toHaveAttribute('aria-selected', 'true');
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

    // Switch back to all, open the add page and import from GitHub URL
    fireEvent.click(screen.getByRole('tab', { name: '全部' }));
    fireEvent.click(screen.getByRole('tab', { name: '添加软件' }));
    expect(screen.getByRole('button', { name: '智能识别添加' }).querySelector('svg')).not.toBeNull();
    fireEvent.change(screen.getByLabelText('GitHub 仓库链接'), {
      target: { value: 'https://github.com/example/everything' },
    });
    fireEvent.click(screen.getByRole('button', { name: '智能识别添加' }));

    await waitFor(() => {
      expect(screen.getByText('Everything')).toBeTruthy();
    });
    expect(screen.getByRole('tab', { name: '应用目录' })).toHaveAttribute('aria-selected', 'true');
    expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.APPS_MANAGE, {
      action: 'addFromGithubUrl',
      githubUrl: 'https://github.com/example/everything',
      mirrorPrefix: 'https://ghfast.top/',
    });

    // Save storage settings
    fireEvent.click(screen.getByRole('tab', { name: '存放与镜像' }));
    expect(screen.getByRole('tab', { name: '存放与镜像' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }));
    await waitFor(() => {
      expect(screen.getByText('已保存存放与镜像设置')).toBeTruthy();
    });

    // Test TraceDraw MCP ping
    fireEvent.click(screen.getByRole('tab', { name: '应用目录' }));
    fireEvent.click(screen.getByRole('button', { name: '测试 MCP 连接' }));
    await waitFor(() => {
      expect(screen.getByText('inspect_cdr')).toBeTruthy();
    });
  });
  it('queries exact release assets, downloads without executing, and requires explicit install', async () => {
    const kernel = createKernel(true);
    kernel.registerPlugin(featureAppManagerPlugin);
    await kernel.enablePlugin(featureAppManagerPlugin.manifest.id);
    const calls: ManagedAppsRequest[] = [];
    const base = makeSnapshot();
    const downloaded = {
      name: 'Argus-win-x64-setup.exe', tag: 'v2.1.0',
      size: 2048, kind: 'installerExe' as const,
      path: 'D:/Apps/_installers/argus/Argus-win-x64-setup.exe',
      digest: 'sha256:' + 'a'.repeat(64),
    };
    const invoke = vi.spyOn(kernel.bridge, 'invoke').mockImplementation(async (cmd, payload) => {
      if (cmd === IPC_COMMANDS.LIBRARY_TOOLS) return { activeMounts: [] };
      if (cmd !== IPC_COMMANDS.APPS_MANAGE) throw new Error('Unexpected command');
      const request = payload as ManagedAppsRequest;
      calls.push(request);
      if (request.action === 'listReleaseAssets') {
        return makeSnapshot({
          releaseSelection: {
            appId: 'argus', tag: request.releaseTag ?? 'v2.0.0',
            assets: [
              { id: 99, name: 'Argus-win-x64.zip', size: 1024, recommended: true },
              { id: 100, name: downloaded.name, size: 2048, digest: downloaded.digest, recommended: false },
            ],
          },
        });
      }
      if (['downloadReleaseAsset', 'installDownloaded', 'revealDownload'].includes(request.action)) {
        return makeSnapshot({
          apps: base.apps.map((app) => app.spec.id === 'argus' ? { ...app, downloaded } : app),
          message: request.action === 'installDownloaded' ? '安装程序已启动，请完成安装后刷新' : '下载完成',
        });
      }
      return base;
    });
    render(<AppManagerPanel ctx={kernel.ctx} />);
    const card = (await screen.findByText('Argus')).closest('article')!;
    fireEvent.click(within(card).getByRole('button', { name: '选择发布安装包' }));
    const picker = await within(card).findByRole('region', { name: '发布安装包' });
    await within(picker).findByText('发布版本：v2.0.0');
    expect((within(picker).getByRole('button', { name: '下载所选安装包' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(picker).getByRole('radio', { name: /Argus-win-x64.zip/ }));
    fireEvent.change(within(picker).getByLabelText('发布标签（可选）'), { target: { value: 'v2.1.0' } });
    expect(within(picker).queryByRole('button', { name: '下载所选安装包' })).toBeNull();
    fireEvent.click(within(picker).getByRole('button', { name: '查询版本' }));
    await within(picker).findByText('发布版本：v2.1.0');
    fireEvent.click(within(picker).getByRole('radio', { name: /Argus-win-x64-setup.exe/ }));
    fireEvent.click(within(picker).getByRole('button', { name: '下载所选安装包' }));
    await within(card).findByText('已下载 · 未检测到程序');
    expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.APPS_MANAGE, {
      action: 'downloadReleaseAsset', appId: 'argus', assetId: 100,
      releaseTag: 'v2.1.0', mirrorPrefix: 'https://ghfast.top/',
    });
    expect(calls.some((c) => ['install', 'installDownloaded', 'launch'].includes(c.action))).toBe(false);
    expect(within(card).queryByRole('button', { name: '启动' })).toBeNull();

    fireEvent.click(within(card).getByRole('button', { name: '打开下载位置' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.APPS_MANAGE, { action: 'revealDownload', appId: 'argus' }));
    await waitFor(() => expect((within(card).getByRole('button', { name: '运行安装程序' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(card).getByRole('button', { name: '运行安装程序' }));
    await screen.findByText('安装程序已启动，请完成安装后刷新');
    expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.APPS_MANAGE, { action: 'installDownloaded', appId: 'argus' });
    expect(within(card).getByText('已下载 · 未检测到程序')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: '已下载' }));
    expect(screen.getByText('Argus')).toBeTruthy();
    expect(screen.queryByText('TraceDraw')).toBeNull();
    Object.assign(base.apps[2], {
      installed: true, launchable: true, source: 'system', versionOk: true,
      path: 'C:/Programs/Argus/Argus.exe', downloaded,
    });
    fireEvent.focus(window);
    fireEvent.click(await within(card).findByRole('button', { name: '启动' }));
    await waitFor(() => expect(calls).toContainEqual({ action: 'launch', appId: 'argus' }));
    fireEvent.click(within(card).getByRole('button', { name: '清理下载数据' }));
    expect(calls.some(r => r.action === 'clearAppData')).toBe(false);
    fireEvent.click(within(card).getByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(calls).toContainEqual({ action: 'clearAppData', appId: 'argus' }));
  });

  it('retains the selected asset after download failure without exposing installation actions', async () => {
    const kernel = createKernel(true);
    kernel.registerPlugin(featureAppManagerPlugin);
    await kernel.enablePlugin(featureAppManagerPlugin.manifest.id);
    const requestSpy = vi.spyOn(kernel.bridge, 'invoke').mockImplementation(async (cmd, payload) => {
      if (cmd === IPC_COMMANDS.LIBRARY_TOOLS) return { activeMounts: [] };
      if (cmd !== IPC_COMMANDS.APPS_MANAGE) throw new Error('Unexpected command');
      const request = payload as ManagedAppsRequest;
      if (request.action === 'listReleaseAssets') return makeSnapshot({
        releaseSelection: {
          appId: 'argus', tag: 'v2.0.0',
          assets: [{ id: 99, name: 'Argus-win-x64.zip', size: 0, recommended: true }],
        },
      });
      if (request.action === 'downloadReleaseAsset') throw new Error('发布摘要校验失败');
      return makeSnapshot();
    });
    render(<AppManagerPanel ctx={kernel.ctx} />);
    const card = (await screen.findByText('Argus')).closest('article')!;
    fireEvent.click(within(card).getByRole('button', { name: '选择发布安装包' }));
    const picker = await within(card).findByRole('region', { name: '发布安装包' });
    const radio = await within(picker).findByRole('radio', { name: /Argus-win-x64.zip/ });
    expect(within(picker).getByText('下载时确认大小 · 未提供摘要')).toBeTruthy();
    expect(within(picker).queryByText(/0 B ·/)).toBeNull();
    fireEvent.click(radio);
    fireEvent.click(within(picker).getByRole('button', { name: '下载所选安装包' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('发布摘要校验失败');
    expect((radio as HTMLInputElement).checked).toBe(true);
    expect(within(card).queryByRole('button', { name: '运行安装程序' })).toBeNull();
    expect(within(card).queryByRole('button', { name: '安装已下载软件' })).toBeNull();
    expect(requestSpy).toHaveBeenCalledWith(IPC_COMMANDS.APPS_MANAGE, {
      action: 'downloadReleaseAsset', appId: 'argus', releaseTag: 'v2.0.0', assetId: 99, mirrorPrefix: 'https://ghfast.top/',
    });
  });

  it('saves only a collaboration tool exit policy, hides independent switches, and reflects authoritative readback', async () => {
    const kernel = createKernel(true);
    kernel.registerPlugin(featureAppManagerPlugin);
    await kernel.enablePlugin(featureAppManagerPlugin.manifest.id);
    let base = makeSnapshot();
    let reject = false;
    let staleResponse = false;
    const calls: ManagedAppsRequest[] = [];
    const invoke = vi.spyOn(kernel.bridge, 'invoke').mockImplementation(async (cmd, payload) => {
      if (cmd === IPC_COMMANDS.LIBRARY_TOOLS) return { activeMounts: [] };
      if (cmd !== IPC_COMMANDS.APPS_MANAGE) throw new Error('Unexpected command');
      const req = payload as ManagedAppsRequest;
      calls.push(req);
      if (req.action === 'setCloseOnExit') {
        if (reject) throw new Error('退出策略写入失败');
        if (!staleResponse) {
          base = { ...base, apps: base.apps.map(app => app.spec.id === req.appId
            ? { ...app, closeOnExit: !!req.closeOnExit } : app) };
        }
      }
      return base;
    });
    const view = render(<AppManagerPanel ctx={kernel.ctx} />);
    const trace = await screen.findByRole('switch', { name: 'TraceDraw 随 FileLane 退出' });
    const argus = screen.getByText('Argus').closest('article')!;
    expect(trace).not.toBeChecked();
    expect(within(argus).queryByRole('switch')).toBeNull();
    expect(within(argus).getByText('独立软件 · 独立启动，关闭 FileLane 不影响')).toBeVisible();
    // The CLI remains launchable for legacy workflows but must not claim a close strategy.
    const cli = screen.getByText('zpaqfranz').closest('article')!;
    expect(within(cli).queryByRole('switch')).toBeNull();
    expect(within(cli).getByText('内部工具 · 按 FileLane 内部生命周期管理')).toBeVisible();
    expect(screen.getByText(/不会强制结束/)).toBeVisible();
    expect(screen.getByText(/含自定义软件/)).toBeVisible();
    expect(screen.getByText(/已受管实例可随时关闭此项取消本次退出联动/)).toBeVisible();
    expect(trace).toHaveAccessibleDescription('独立启动 · 不联动退出');
    fireEvent.click(trace);
    expect(await screen.findByText('TraceDraw 已保存退出策略：请求正常关闭')).toBeVisible();
    expect(trace).toBeChecked();
    expect(trace).toHaveAccessibleDescription('下次受管启动 · 正常退出时请求关闭窗口');
    expect(within(argus).queryByRole('switch')).toBeNull();
    expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.APPS_MANAGE, { action: 'setCloseOnExit', appId: 'tracedraw', closeOnExit: true });
    // Reopen the settings panel: the new snapshot is the authority, not local UI state.
    view.unmount();
    render(<AppManagerPanel ctx={kernel.ctx} />);
    const traceReadback = await screen.findByRole('switch', { name: 'TraceDraw 随 FileLane 退出' });
    expect(traceReadback).toBeChecked();
    expect(screen.queryByRole('switch', { name: 'Argus 随 FileLane 退出' })).toBeNull();
    reject = true;
    fireEvent.click(traceReadback);
    expect(await screen.findByRole('alert')).toHaveTextContent('退出策略写入失败');
    expect(traceReadback).toBeChecked();
    expect(screen.queryByRole('switch', { name: 'Argus 随 FileLane 退出' })).toBeNull();
    reject = false;
    staleResponse = true;
    fireEvent.click(traceReadback);
    expect(await screen.findByRole('alert')).toHaveTextContent('TraceDraw 的退出策略未保存');
    expect(traceReadback).toBeChecked();
    staleResponse = false;
    fireEvent.click(traceReadback);
    expect(await screen.findByText('TraceDraw 已保存退出策略：继续独立运行')).toBeVisible();
    expect(traceReadback).not.toBeChecked();
    expect(calls.filter(req => req.action === 'setCloseOnExit').every(req => req.appId === 'tracedraw')).toBe(true);
    expect(base.apps.find(app => app.spec.id === 'argus')?.closeOnExit).toBe(false);
  });

  it('offers Windows uninstall settings only for detected system apps, never runs uninstall', async () => {
    const kernel = createKernel(true);
    kernel.registerPlugin(featureAppManagerPlugin);
    await kernel.enablePlugin(featureAppManagerPlugin.manifest.id);
    const base = makeSnapshot();
    base.apps.push({
      ...base.apps[2],
      spec: {
        ...base.apps[2].spec, id: 'winfsp', name: 'WinFsp', integrationKind: 'winfsp',
      },
      installed: true, source: 'system', path: 'C:/WinFsp/bin/winfsp-x64.dll', versionOk: true, closeOnExitSupported: false, lifecycleKind: 'internal',
    });
    const invoke = vi.spyOn(kernel.bridge, 'invoke').mockImplementation(async (cmd, payload) => {
      if (cmd === IPC_COMMANDS.LIBRARY_TOOLS) return { activeMounts: [] };
      if (cmd !== IPC_COMMANDS.APPS_MANAGE) throw new Error('Unexpected command');
      const request = payload as ManagedAppsRequest;
      if (request.action === 'openInstalledApps') return { ...base, message: '已打开 Windows 已安装的应用' };
      return base;
    });
    render(<AppManagerPanel ctx={kernel.ctx} />);
    const system = (await screen.findByText('WinFsp')).closest('article')!;
    const managed = screen.getByText('zpaqfranz').closest('article')!;
    const missing = screen.getByText('Argus').closest('article')!;
    expect(within(managed).queryByRole('button', { name: '卸载程序（Windows 设置）' })).toBeNull();
    expect(within(missing).queryByRole('button', { name: '卸载程序（Windows 设置）' })).toBeNull();
    expect(within(system).queryByRole('button', { name: '卸载托管程序' })).toBeNull();
    const action = within(system).getByRole('button', { name: '卸载程序（Windows 设置）' });
    expect(action.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    fireEvent.click(action);
    await screen.findByText('已打开 Windows 已安装的应用');
    expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.APPS_MANAGE, { action: 'openInstalledApps', appId: 'winfsp' });
    expect(invoke).not.toHaveBeenCalledWith(IPC_COMMANDS.APPS_MANAGE, expect.objectContaining({ action: 'uninstall' }));
  });

});
