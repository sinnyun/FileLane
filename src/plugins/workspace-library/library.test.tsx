import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { get, set } from 'idb-keyval';
import { FrontendKernel } from '@core/kernel';
import { IPC_COMMANDS, IPC_EVENTS } from '@shared/protocol';
import { useState } from 'react';
import { Files } from './components/Files';
import { Host } from './components/host';
import type { Entry } from './logic/model';
import { LibraryWorkspace } from './index';
import { buildReadableThumbRelPath } from './logic/archive';
import { directoryListing, merge, matches, changes, join, type Library } from './logic/model';
import { parseQueryExpression } from './logic/query';

vi.mock('idb-keyval', () => ({ get: vi.fn(), set: vi.fn(async () => {}) }));

function createDesktopKernel() {
  const kernel = new FrontendKernel();
  vi.spyOn(kernel.bridge, 'isTauri').mockReturnValue(true);
  return kernel;
}
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
});
const file = { relPath: '资料/样本.txt', size: 100, mtimeMs: 10 };
const project = merge('D:\\库\\项目甲', {
  files: [file],
  meta: { tags: ['设计'], summary: '人工内容', projectType: '品牌' },
});
it('drags a mixed local and archive selection without collapsing it to the inspector entry', () => {
  const kernel = createDesktopKernel();
  const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
  vi.spyOn(kernel.bridge, 'toAssetUrl').mockImplementation(path => path);
  const drag = vi.fn().mockResolvedValue(true);
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_DRAG, drag);
  const report = vi.fn();
  const p = { ...project, files: [file, { ...file, relPath: '资料/归档.txt', offline: true }] };
  function View() {
    const [selected, select] = useState<Entry>();
    return <Host.Provider value={kernel.ctx}>
      <Files p={p} selected={selected} select={select} save={vi.fn()} action={vi.fn()}
        back={vi.fn()} report={report} />
    </Host.Provider>;
  }
  try {
    render(<View />);
    const first = screen.getByText('样本.txt');
    fireEvent.click(first);
    fireEvent.click(screen.getByText('归档.txt'), { ctrlKey: true });
    expect(screen.getByTestId('fb-statusbar')).toHaveTextContent('已选 2 项');
    fireEvent.pointerDown(first, { button: 0, pointerId: 3, clientX: 50, clientY: 60 });
    fireEvent.pointerMove(window, { buttons: 1, pointerId: 3, clientX: 80, clientY: 60 });
    expect(drag).toHaveBeenCalledExactlyOnceWith({
      root: p.path, rels: expect.arrayContaining(['资料/样本.txt', '资料/归档.txt']), offline: true,
    });
    fireEvent.change(screen.getByLabelText('分组'), { target: { value: 'browse' } });
    fireEvent.change(screen.getByPlaceholderText('搜索文件、文件夹、标签…'), { target: { value: '样本' } });
    const folder = screen.getByText('资料');
    fireEvent.pointerDown(folder, { button: 0, pointerId: 4, clientX: 50, clientY: 60 });
    fireEvent.pointerMove(window, { buttons: 1, pointerId: 4, clientX: 76, clientY: 60 });
    expect(drag).toHaveBeenLastCalledWith({
      root: p.path, rels: ['资料'], offline: true, folderFiles: ['资料/样本.txt', '资料/归档.txt'],
    });
  } finally {
    platform.mockRestore();
    kernel.dispose();
  }
});

it('checks changes separately from applying the new index and retains annotations', () => {
  const files = [{ ...file, size: 150 }];
  const pending = merge(project.path, { files }, project, true);
  expect(pending.checked).toContain('修改 1');
  expect(pending.files).toEqual([file]);
  expect(changes([file], [{ ...file, relPath: 'new' }])).toBe('新增 1 · 修改 0 · 删除 1');
  const updated = merge(project.path, { files }, pending);
  expect(updated).toMatchObject({ files, summary: '人工内容', tags: ['设计'], checked: '' });
  expect(join(project.path, file.relPath)).toBe('D:\\库\\项目甲\\资料\\样本.txt');
  expect(matches(updated, parseQueryExpression('tag=设计 name:样本 -废弃')!)).toBe(true);
  expect(matches(updated, parseQueryExpression('tag=设')!)).toBe(false);
});
it('preserves archived file listings and rejects escaping paths', () => {
  const archived = merge(project.path, {
    files: [],
    meta: {
      ...project,
      archive: { mode: 'archived', archiveFileName: 'a.zpaq' },
      groups: [{ files: [file, { ...file, relPath: '../private' }] }],
    },
  });
  expect(archived.files).toEqual([{ ...file, offline: true }]);
});
it('scans the selected root, saves a collection and removes only the library index', async () => {
  vi.mocked(get).mockResolvedValue(undefined);
  const kernel = createDesktopKernel();
  const scanMock = vi
    .fn()
    .mockResolvedValueOnce({ path: 'D:\\库', projects: ['项目甲'] })
    .mockResolvedValueOnce({ files: [file] });
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_SCAN, scanMock);
  render(<LibraryWorkspace ctx={kernel.ctx} />);
  await screen.findByText('就绪');
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  click('添加项目库');
  fireEvent.change(screen.getByPlaceholderText('输入目录路径或选择文件夹'), {
    target: { value: 'D:\\库' },
  });
  click('添加并扫描');
  fireEvent.click(await screen.findByText('项目甲'));
  fireEvent.change(screen.getByPlaceholderText('搜索文件、文件夹、标签…'), {
    target: { value: '样本' },
  });
  click('保存集合');
  fireEvent.change(screen.getByPlaceholderText('集合名称'), { target: { value: '参考' } });
  click('保存');
  await waitFor(() =>
    expect(
      (vi.mocked(set).mock.lastCall?.[1] as { libs: Library[] })?.libs[0]?.projects[0].searches[0]
        ?.name,
    ).toBe('参考'),
  );
  click('‹ 返回项目卡片');
  fireEvent.click(screen.getByTitle('移除索引'));
  click('确认移除');
  expect(screen.getByText('添加第一个项目库')).toBeTruthy();
  expect(scanMock).toHaveBeenCalledTimes(2);
});
it('filters chunk artifacts, detects missing volumes and separates extracted files from new files', () => {
  const archive = {
    mode: 'archived',
    archiveFileName: '甲.zpaq',
    volumeCount: 2,
    extractedFiles: [{ relPath: file.relPath, fingerprint: '100:20' }],
  };
  const meta = { ...project, archive, groups: [{ files: [file, { ...file, relPath: '图.psd' }] }] };
  const volumes = [
    '甲_00000001.zpaq',
    '甲_00000002.zpaq',
    '甲_00000000_backup.index',
    '甲_00000000_backup.txt',
  ].map((relPath) => ({ ...file, relPath }));
  const clean = { ...file, mtimeMs: 20 },
    added = { ...file, relPath: '新增.txt' },
    modified = { ...file, relPath: '图.psd', size: 256 };
  const result = merge(project.path, { meta, files: [...volumes, clean, added, modified] });
  expect(result.files).toHaveLength(3);
  expect(result.delta).toEqual({
    added: [added],
    modified: [modified],
    clean: [clean],
    missing: false,
  });
  expect(merge(project.path, { meta, files: volumes.slice(1) }).delta?.missing).toBe(true);
});
it('requires confirmation before launching a pack job and keeps sources by default', async () => {
  vi.mocked(get).mockResolvedValue({
    libs: [{ name: '测试', path: 'D:/测试', projects: [project] }],
  });
  const kernel = createDesktopKernel();
  const archiveMock = vi.fn();
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_ARCHIVE, archiveMock);
  render(<LibraryWorkspace ctx={kernel.ctx} />);
  fireEvent.click(await screen.findByText('项目甲'));
  fireEvent.click(screen.getByRole('button', { name: '归档' }));
  expect(screen.getByText(/校验后保留原文件/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '取消' }));
  expect(archiveMock).not.toHaveBeenCalled();
});

it('restores portable organization and reuses unchanged file entries', () => {
  const notes = {
    summary: '自定义',
    tags: ['外带'],
    projectType: '项目',
    fileTags: { [file.relPath]: ['样本'] },
    searches: [{ name: '检索', query: '样本', category: '', tag: '' }],
  };
  const loaded = merge(project.path, { files: [file], meta: { ...notes, annotations: notes } });
  expect(loaded).toMatchObject(notes);
  expect(merge(project.path, { files: [{ ...file }] }, loaded).files).toBe(loaded.files);
});
it('reports deletions only when the archive keeps its originals', () => {
  const volume = { ...file, relPath: 'A.zpaq' };
  const scan = (sourceDisposal: string) =>
    merge(project.path, {
      files: [volume],
      meta: {
        ...project,
        archive: { mode: 'archived', archiveFileName: 'A.zpaq', sourceDisposal },
        groups: [{ files: [file] }],
      },
    });
  expect(scan('keep').checked).toContain('删除 1');
  expect(scan('recycle').checked).toBe('');
});
it('runs unarchived projects in list order and retries only failures', async () => {
  const projects = ['B', 'A', 'C'].map((name) => ({
    ...project,
    name,
    path: 'D:/test/' + name,
    archive: name === 'C' ? 'C.zpaq' : undefined,
  }));
  vi.mocked(get).mockResolvedValue({ libs: [{ name: '测试', path: 'D:/test', projects }] });
  const kernel = createDesktopKernel();
  const requests: string[] = [];
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_SCAN, async () => ({ files: [file] }));
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_ARCHIVE, async (req) => {
    requests.push(String(req.path));
    if (requests.length === 1) throw new Error('校验失败');
    return { message: '完成' };
  });
  render(<LibraryWorkspace ctx={kernel.ctx} />);
  await screen.findByText('A');
  for (const name of ['多选', '全选结果', '归档', '确认归档'])
    fireEvent.click(screen.getByRole('button', { name }));
  fireEvent.click(await screen.findByText('重试未完成项'));
  expect(requests).toEqual(['D:/test/A', 'D:/test/B']);
  fireEvent.click(screen.getByRole('button', { name: '确认归档' }));
  await waitFor(() => expect(requests).toEqual(['D:/test/A', 'D:/test/B', 'D:/test/A']));
});

it('lists archived and live directories with exact path boundaries', () => {
  const entries = [
    file,
    { ...file, relPath: '资料/图/01.jpg', offline: true },
    { ...file, relPath: '资料库/other.txt' },
  ];
  const listing = directoryListing(entries, '资料');
  expect(listing.files).toEqual([file]);
  expect(listing.folders).toEqual([['图', { count: 1, bytes: 100, offline: true }]]);
  expect(directoryListing(entries, '资料/图').files).toEqual([entries[1]]);
});

it('manages zpaqfranz, WinFsp, and mirror prefix lazily via 工具管理 dialog', async () => {
  const baseSnapshot = {
    zpaq: {
      installed: false,
      source: 'none',
      path: null,
      version: null,
      minimumVersion: '65.11',
      versionOk: false,
      supportsChunks: false,
      managedPath: 'C:\\Users\\test\\AppData\\Local\\FileLane\\tools\\zpaqfranz.exe',
      customPath: null,
      homepage: 'https://github.com/fcorbelli/zpaqfranz/releases',
    },
    winfsp: {
      installed: false,
      path: null,
      version: null,
      homepage: 'https://winfsp.dev/rel/',
    },
    settings: {
      mirrorPrefix: '',
      customZpaqPath: null,
    },
    activeMounts: [],
  };

  vi.mocked(get).mockResolvedValue(undefined);
  const kernel = createDesktopKernel();
  const toolsMock = vi.fn(async (req: Record<string, unknown>) => {
    if (req.action === 'status') return baseSnapshot;
    if (req.action === 'installZpaq') {
      kernel.ctx.emit(IPC_EVENTS.LIBRARY_PROGRESS, {
        message: '正在下载 zpaqfranz 50%',
        snapshot: null,
      });
      return {
        ...baseSnapshot,
        zpaq: {
          ...baseSnapshot.zpaq,
          installed: true,
          source: 'managed',
          path: baseSnapshot.zpaq.managedPath,
          version: '65.24z',
          versionOk: true,
          supportsChunks: true,
        },
        message: 'zpaqfranz 安装完成',
      };
    }
    if (req.action === 'installWinFsp') {
      return {
        ...baseSnapshot,
        winfsp: {
          ...baseSnapshot.winfsp,
          installed: true,
          path: 'C:\\Program Files (x86)\\WinFsp\\bin\\winfsp-x64.dll',
          version: '2.0.23075',
        },
        message: 'WinFsp 安装完成',
      };
    }
    if (req.action === 'saveSettings') {
      return {
        ...baseSnapshot,
        settings: {
          mirrorPrefix: String(req.mirrorPrefix ?? ''),
          customZpaqPath: null,
        },
        message: '已保存工具设置',
      };
    }
    return {};
  });
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_TOOLS, toolsMock);

  render(<LibraryWorkspace ctx={kernel.ctx} />);
  await screen.findByText('就绪');
  // Lazily loaded: no library:tools call on initial mount.
  expect(toolsMock).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: '工具管理' }));
  await screen.findByText('zpaqfranz（压缩与归档引擎）');
  expect(screen.getByText('WinFsp（只读虚拟盘挂载驱动）')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: '一键下载安装' }));
  await screen.findByText('已就绪');

  fireEvent.click(screen.getByRole('button', { name: '下载并启动安装器' }));
  await screen.findByText('已安装');

  fireEvent.change(screen.getByPlaceholderText('例如：https://ghfast.top/，留空直连 GitHub'), {
    target: { value: 'https://ghfast.top/' },
  });
  fireEvent.click(screen.getByRole('button', { name: '保存镜像设置' }));
  await waitFor(() => {
    expect(toolsMock).toHaveBeenCalledWith({
      action: 'saveSettings',
      mirrorPrefix: 'https://ghfast.top/',
    });
  });
});

it('requires itemized review and double confirmation for permanent delete and renders Progress Center steps', async () => {
  const archivedProject = merge('D:/库/项目乙', {
    files: [
      { relPath: '项目乙.zpaq', size: 512, mtimeMs: 10 },
      { relPath: '海报/定稿.psd', size: 2048, mtimeMs: 10 },
      { relPath: '海报/新草稿.psd', size: 1024, mtimeMs: 20 },
    ],
    meta: {
      tags: [],
      summary: '',
      projectType: '',
      archive: {
        mode: 'archived',
        archiveFileName: '项目乙.zpaq',
        versions: 2,
        volumeCount: 1,
      },
      groups: [{ files: [{ relPath: '海报/定稿.psd', size: 2048, mtimeMs: 10 }] }],
    },
  });

  vi.mocked(get).mockResolvedValue({
    libs: [{ name: '测试库', path: 'D:/库', projects: [archivedProject] }],
  });

  const kernel = createDesktopKernel();
  let reclaimPayload: Record<string, unknown> | undefined;
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_SCAN, async () => ({
    files: [
      { relPath: '项目乙.zpaq', size: 512, mtimeMs: 10 },
      { relPath: '海报/新草稿.psd', size: 1024, mtimeMs: 20 },
    ],
    meta: {
      archive: {
        mode: 'archived',
        archiveFileName: '项目乙.zpaq',
        versions: 2,
        volumeCount: 1,
      },
      groups: [{ files: [{ relPath: '海报/定稿.psd', size: 2048, mtimeMs: 10 }] }],
    },
  }));
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_ARCHIVE, async (req) => {
    if (req.action === 'plan') {
      return {
        action: 'reclaim',
        active: true,
        archiveFileName: '项目乙.zpaq',
        versions: 2,
        mounted: false,
        catalogOutOfSync: false,
        hasFolioMeta: false,
        folioMigrated: false,
        added: [{ relPath: '海报/新草稿.psd', size: 1024, mtimeMs: 20, state: 'added' }],
        modified: [],
        synced: [{ relPath: '海报/定稿.psd', size: 2048, mtimeMs: 10, state: 'synced' }],
        vaultOnlyCount: 0,
        removedCandidates: [],
        caseCollisions: [],
        deletable: [{ relPath: '海报/定稿.psd', size: 2048, mtimeMs: 10, state: 'synced' }],
        deletableBytes: 2048,
        protected: [{ relPath: '海报/新草稿.psd', size: 1024, mtimeMs: 20, state: 'added' }],
        protectedBytes: 1024,
      };
    }
    if (req.action === 'reclaim') {
      reclaimPayload = req;
      return {
        message: '已安全永久删除 1 个已同步副本，严格保护 1 个新增/已修改文件',
        reclaimedCount: 1,
        protectedCount: 1,
        skippedCount: 0,
        snapshot: {
          taskId: 'wf_reclaim_1',
          workflow: 'reclaim',
          title: '释放本地空间（永久删除）',
          projectName: '项目乙',
          projectPath: 'D:/库/项目乙',
          status: 'succeeded',
          message: '已安全永久删除 1 个已同步副本，严格保护 1 个新增/已修改文件',
          currentStep: 3,
          steps: [
            { id: 'verify', label: '校验归档包完整性与挂载状态', status: 'done', detail: '' },
            { id: 'hash', label: '逐文件核对 SHA-256 内容一致性', status: 'done', detail: '' },
            { id: 'delete', label: '删前复核并执行永久删除', status: 'done', detail: '' },
            { id: 'finalize', label: '核实磁盘状态、清理空目录并刷新索引', status: 'done', detail: '' },
          ],
          counts: {
            total: 1,
            processed: 1,
            protected: 1,
            reclaimed: 1,
            skipped: 0,
            conflicts: 0,
          },
          issues: [
            { kind: 'protected', path: '海报/新草稿.psd', message: '本地新增文件（未归档），已严格保护跳过' },
          ],
          nextAction: {
            message: '已严格保护 1 个本地新增/已修改文件；可点「提交增量版本」将其归档',
            action: 'append',
            label: '提交增量版本',
          },
          updatedAt: Date.now(),
        },
      };
    }
    return { message: '完成' };
  });

  render(<LibraryWorkspace ctx={kernel.ctx} />);
  fireEvent.click((await screen.findAllByText('项目乙'))[0]);
  fireEvent.click(await screen.findByRole('button', { name: '释放本地空间' }));

  // Switch to permanent delete -> must show itemized list & keep confirm disabled until checked!
  const modeSelect = await screen.findByLabelText('删除方式');
  fireEvent.change(modeSelect, { target: { value: 'permanent' } });
  expect(await screen.findByText(/极高危操作：永久删除清单核对/)).toBeTruthy();
  const dialog = screen.getByRole('dialog');
  expect(dialog.textContent).toContain('海报/定稿.psd');
  expect(dialog.textContent).toContain('海报/新草稿.psd');

  const dangerConfirm = screen.getByRole('button', { name: /确认永久删除/ });
  expect((dangerConfirm as HTMLButtonElement).disabled).toBe(true);

  fireEvent.click(
    screen.getByLabelText(/我已逐条核对以上永久删除清单/),
  );
  expect((dangerConfirm as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(dangerConfirm);

  await waitFor(() => expect(reclaimPayload?.permanent).toBe(true));
  expect(reclaimPayload?.confirmedPermanent).toBe(true);
  // Dedicated Progress Center opens and displays steps + protected count + next-step CTA!
  expect(await screen.findByText('项目库进度与操作中心')).toBeTruthy();
  expect(screen.getByText('严格保护未动 1')).toBeTruthy();
  expect(screen.getByText(/已严格保护 1 个本地新增\/已修改文件/)).toBeTruthy();
});

it('supports library-wide batch unlock for migration via 防删锁与迁移 dialog', async () => {
  const lockedProject = merge('D:/库/项目丙', {
    files: [{ relPath: '项目丙.zpaq', size: 512, mtimeMs: 10 }],
    meta: {
      tags: [],
      summary: '',
      projectType: '',
      archive: {
        mode: 'archived',
        archiveFileName: '项目丙.zpaq',
        versions: 1,
        volumeCount: 1,
        protectedLock: true,
      },
      groups: [{ files: [{ relPath: '海报.psd', size: 2048, mtimeMs: 10 }] }],
    },
  });
  vi.mocked(get).mockResolvedValue({
    libs: [{ name: '设计归档库', path: 'D:/库', projects: [lockedProject] }],
  });

  const kernel = createDesktopKernel();
  const calls: Record<string, unknown>[] = [];
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_ARCHIVE, async (req) => {
    calls.push(req);
    return {
      message: '已完成整库解锁：1 个归档项目共解锁 1 个分卷文件，现在可安全迁移整个项目库',
    };
  });

  render(<LibraryWorkspace ctx={kernel.ctx} />);
  expect(await screen.findByText(/🔒 已归档锁定/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '防删锁与迁移' }));
  fireEvent.click(await screen.findByRole('button', { name: /整库批量解锁/ }));
  fireEvent.click(await screen.findByRole('button', { name: '确认整库批量解锁' }));

  await waitFor(() =>
    expect(calls).toContainEqual(
      expect.objectContaining({ action: 'unlockLibrary', path: 'D:/库' }),
    ),
  );
  expect((await screen.findAllByText(/已完成整库解锁/)).length).toBeGreaterThan(0);
});

it('does not mark failed projects as locked when batch lockLibrary fails or partially succeeds', async () => {
  const projA = merge('D:/库/项目甲', {
    files: [{ relPath: '项目甲.zpaq', size: 512, mtimeMs: 10 }],
    meta: {
      tags: [],
      summary: '',
      projectType: '',
      archive: {
        mode: 'archived',
        archiveFileName: '项目甲.zpaq',
        versions: 1,
        volumeCount: 1,
        protectedLock: false,
      },
      groups: [{ files: [{ relPath: '图1.psd', size: 1024, mtimeMs: 10 }] }],
    },
  });
  const projB = merge('D:/库/项目乙', {
    files: [{ relPath: '项目乙.zpaq', size: 512, mtimeMs: 10 }],
    meta: {
      tags: [],
      summary: '',
      projectType: '',
      archive: {
        mode: 'archived',
        archiveFileName: '项目乙.zpaq',
        versions: 1,
        volumeCount: 1,
        protectedLock: false,
      },
      groups: [{ files: [{ relPath: '图2.psd', size: 1024, mtimeMs: 10 }] }],
    },
  });
  vi.mocked(get).mockResolvedValue({
    libs: [{ name: '同步归档库', path: 'D:/库', projects: [projA, projB] }],
  });

  const kernel = createDesktopKernel();
  kernel.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_ARCHIVE, async () => ({
    message: '整库上锁失败：2 个项目未能设置 NTFS 防删锁（请查看下方明细）',
    processedProjects: 0,
    processedFiles: 0,
    skippedProjects: 2,
    projectLockStates: {
      'D:/库/项目甲': false,
      'D:/库/项目乙': false,
    },
  }));

  render(<LibraryWorkspace ctx={kernel.ctx} />);
  expect(await screen.findByText('项目甲')).toBeTruthy();
  expect(screen.queryByText(/🔒 已归档锁定/)).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '防删锁与迁移' }));
  fireEvent.click(await screen.findByRole('button', { name: /整库批量上锁/ }));
  fireEvent.click(await screen.findByRole('button', { name: '确认整库批量上锁' }));

  expect((await screen.findAllByText(/整库上锁失败/)).length).toBeGreaterThan(0);
  // Cards MUST NOT falsely flip to locked when lockLibrary failed!
  expect(screen.queryByText(/🔒 已归档锁定/)).toBeNull();
});

it('aligns .filelane/thumbs long-path truncation budget with Rust backend', () => {
  const projectPath = 'D:/' + 'a'.repeat(150);
  const rel = '海报/主视觉/' + '设计定稿_'.repeat(10) + 'KV.psd';
  const key = '0123456789abcdef01234567';
  const fl = buildReadableThumbRelPath(rel, key, 'jpg', projectPath, '.filelane/thumbs');
  const folio = buildReadableThumbRelPath(rel, key, 'jpg', projectPath, '.folio-meta/thumbs');
  expect(fl.length).toBeLessThanOrEqual(235 - (projectPath.length + '/.filelane/thumbs/'.length));
  expect(folio.length).toBeLessThanOrEqual(
    235 - (projectPath.length + '/.folio-meta/thumbs/'.length),
  );
  expect(fl.endsWith('__01234567.jpg')).toBe(true);
});
