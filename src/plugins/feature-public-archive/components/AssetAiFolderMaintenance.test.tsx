import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { AssetAiFolderMaintenanceRequest, AssetVaultFacets } from '@shared/protocol';
import { DEFAULT_AI_CONFIG, type AssetAiController } from '../logic/aiClient';
import { AssetAiFolderMaintenance } from './AssetAiFolderMaintenance';

const preview = { matched: 4, affected: 3, suggestions: 2, automatic: 3, folderLinks: 1, outsideFolders: 1, token: 'bound-preview' };
const facets = {
  vaultId: 'v',
  sources: [
    { id: 'src', name: '索引素材', rootPath: 'F:/素材', mode: 'indexed', count: 6 },
    { id: 'managed', name: '托管资产', rootPath: 'D:/库', mode: 'managed', count: 1 },
  ],
  virtualFolders: [
    { id: 'child', name: '海报', parentId: 'parent', order: 0, count: 2 },
    { id: 'parent', name: '项目', parentId: null, order: 1, count: 3 },
    { id: 'other', name: '海报', parentId: null, order: 3, count: 1 },
  ],
} as unknown as AssetVaultFacets;

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function makeAi(overrides: Partial<AssetAiController> = {}) {
  return {
    vaultId: 'v',
    isDesktop: true,
    status: { vaultId: 'v', running: false, paused: false },
    config: { ...DEFAULT_AI_CONFIG, embeddingModel: 'text' },
    maintainFolders: vi.fn<(req: AssetAiFolderMaintenanceRequest) => Promise<typeof preview>>().mockResolvedValue(preview),
    ...overrides,
  } as unknown as AssetAiController;
}

const button = (name: string) => screen.getByRole('button', { name: new RegExp('^' + name + '$') });
const checkbox = (name: string | RegExp) => screen.getByRole('checkbox', { name });
const selectParent = () => fireEvent.click(checkbox('虚拟文件夹：项目'));
const showPreview = async () => {
  fireEvent.click(button('预览影响范围'));
  await screen.findByRole('heading', { name: '预览影响范围' });
};

it('starts with no selection and previews explicit source/folder IDs with full folder paths', async () => {
  const ai = makeAi();
  render(<AssetAiFolderMaintenance ai={ai} facets={facets} />);
  expect(button('预览影响范围')).toBeDisabled();
  expect(screen.queryByText('托管资产')).not.toBeInTheDocument();
  expect(checkbox(/包含虚拟子文件夹/)).toBeChecked();
  expect(checkbox(/同时撤销 AI/)).not.toBeChecked();
  selectParent();
  expect(screen.getByText('包含于已选上级')).toBeInTheDocument();
  fireEvent.click(checkbox('虚拟文件夹：项目 / 海报'));
  fireEvent.click(checkbox(/索引目录：索引素材/));
  expect(checkbox('虚拟文件夹：海报')).not.toBeChecked();
  await showPreview();
  expect(ai.maintainFolders).toHaveBeenLastCalledWith({
    vaultId: 'v', action: 'preview', folderIds: ['child', 'parent'],
    sourceIds: ['src'], includeSubfolders: true, removeAutomatic: false,
  });
  expect(screen.getByText(/1 项素材同时属于其他虚拟文件夹/)).toBeInTheDocument();
  expect(screen.getByText('匹配素材（去重）')).toBeInTheDocument();
  expect(screen.queryByText('将撤销 AI 自动整理关系')).not.toBeInTheDocument();
});

it('cancels a commit, requires a fresh preview for option changes, and sends its exact token on confirmed clear', async () => {
  const ai = makeAi();
  render(<AssetAiFolderMaintenance ai={ai} facets={facets} />);
  selectParent();
  await showPreview();
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  fireEvent.click(button('仅清除'));
  expect(ai.maintainFolders).toHaveBeenCalledTimes(1);
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('原始文件及人工整理内容不会被删除'));
  fireEvent.click(checkbox(/同时撤销 AI/));
  expect(screen.queryByRole('button', { name: '仅清除' })).not.toBeInTheDocument();
  fireEvent.click(checkbox(/包含虚拟子文件夹/));
  await showPreview();
  expect(screen.getByText('将撤销 AI 自动整理关系')).toBeInTheDocument();
  confirm.mockReturnValue(true);
  fireEvent.click(button('仅清除'));
  await screen.findByText(/已清除所选范围的 AI 数据/);
  expect(ai.maintainFolders).toHaveBeenLastCalledWith({
    vaultId: 'v', action: 'clear', token: 'bound-preview', folderIds: ['parent'],
    sourceIds: [], includeSubfolders: false, removeAutomatic: true,
  });
  expect(screen.queryByRole('button', { name: '仅清除' })).not.toBeInTheDocument();
});

it('clears only with no model but can still preview during a job without executing', async () => {
  const ai = makeAi({ config: DEFAULT_AI_CONFIG });
  const { rerender } = render(<AssetAiFolderMaintenance ai={ai} facets={facets} />);
  selectParent();
  await showPreview();
  expect(button('仅清除')).toBeEnabled();
  expect(button('清除并重新生成')).toBeDisabled();
  rerender(<AssetAiFolderMaintenance ai={{ ...ai, status: { ...ai.status!, running: true, paused: true } }} facets={facets} />);
  expect(button('仅清除')).toBeDisabled();
  expect(button('清除并重新生成')).toBeDisabled();
  expect(button('预览影响范围')).toBeEnabled();
});

it('rejects stale executions, requires repeating preview, and never falls back to whole-vault rebuild', async () => {
  const ai = makeAi();
  const maintain = vi.mocked(ai.maintainFolders);
  maintain.mockResolvedValueOnce(preview).mockRejectedValueOnce(new Error('索引已变化')).mockResolvedValueOnce({ ...preview, token: 'new' }).mockResolvedValueOnce(preview);
  render(<AssetAiFolderMaintenance ai={ai} facets={facets} />);
  selectParent();
  await showPreview();
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  fireEvent.click(button('清除并重新生成'));
  await screen.findByRole('alert');
  expect(screen.getByRole('alert')).toHaveTextContent('请重新预览');
  expect(screen.queryByRole('button', { name: '清除并重新生成' })).not.toBeInTheDocument();
  await showPreview();
  fireEvent.click(button('清除并重新生成'));
  await screen.findByText(/已按所选范围提交重新生成任务/);
  expect(maintain).toHaveBeenLastCalledWith({
    vaultId: 'v', action: 'rebuild', token: 'new', folderIds: ['parent'],
    sourceIds: [], includeSubfolders: true, removeAutomatic: false,
  });
});

it('allows selected files with zero previous AI data to be regenerated but blocks empty previews', async () => {
  const ai = makeAi();
  vi.mocked(ai.maintainFolders).mockResolvedValueOnce({ ...preview, matched: 0, affected: 0 }).mockResolvedValueOnce({ ...preview, affected: 0 });
  render(<AssetAiFolderMaintenance ai={ai} facets={facets} />);
  selectParent();
  await showPreview();
  expect(button('清除并重新生成')).toBeDisabled();
  expect(button('仅清除')).toBeDisabled();
  await showPreview();
  expect(button('清除并重新生成')).toBeEnabled();
});

it('applies only to the active vault, invalidates a preview when the selected folder no longer exists', async () => {
  const ai = makeAi();
  const { rerender } = render(<AssetAiFolderMaintenance ai={ai} facets={facets} />);
  selectParent();
  await showPreview();
  rerender(<AssetAiFolderMaintenance ai={ai} facets={{ ...facets, virtualFolders: [] }} />);
  expect(button('预览影响范围')).toBeDisabled();
  expect(screen.queryByRole('button', { name: '仅清除' })).not.toBeInTheDocument();
  rerender(<AssetAiFolderMaintenance ai={ai} facets={facets} />);
  expect(button('预览影响范围')).toBeDisabled();
  expect(screen.queryByRole('button', { name: '仅清除' })).not.toBeInTheDocument();
  rerender(<AssetAiFolderMaintenance ai={{ ...ai, vaultId: 'different' }} facets={facets} />);
  expect(button('预览影响范围')).toBeDisabled();
  expect(screen.queryByRole('checkbox', { name: /索引目录：索引素材/ })).not.toBeInTheDocument();
  expect(ai.maintainFolders).toHaveBeenCalledTimes(1);
});

it('filtering never silently deselects or selects hidden results', async () => {
  const ai = makeAi();
  render(<AssetAiFolderMaintenance ai={ai} facets={facets} />);
  selectParent();
  fireEvent.change(screen.getByLabelText('搜索维护文件夹'), { target: { value: 'F:/素材' } });
  expect(screen.queryByRole('checkbox', { name: '虚拟文件夹：项目' })).not.toBeInTheDocument();
  fireEvent.click(checkbox(/索引目录：索引素材/));
  await showPreview();
  expect(ai.maintainFolders).toHaveBeenLastCalledWith(expect.objectContaining({ folderIds: ['parent'], sourceIds: ['src'] }));
  fireEvent.click(button('取消全部选择'));
  await waitFor(() => expect(button('预览影响范围')).toBeDisabled());
});
