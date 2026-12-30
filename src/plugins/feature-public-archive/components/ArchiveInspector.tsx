import { useState } from 'react';
import type { Context } from 'cordis';
import {
  FileBrowserThumb,
  formatFileSize,
  formatFileDate,
  type FileBrowserItem,
} from '@core/file-browser';
import { useFileOperations } from '@core/file-tools/useFileOperations';
import {
  PencilIcon,
  FolderOpenIcon,
  EyeIcon,
  TrashIcon,
  CopyIcon,
  LayersIcon,
} from '@shared/icons';
import type { PublicArchiveEntry } from '@shared/domain';
import { ArchiveProjectActions } from './ArchiveProjectActions';
import { assetType, LIBRARY } from '../logic/archiveBrowser';

export function ArchiveInspector({
  ctx,
  selected,
  ids,
  run,
  edit,
  remove,
  navigate,
}: {
  ctx: Context;
  selected: FileBrowserItem[];
  ids: string[];
  run: (action: () => Promise<unknown>) => void;
  edit: (entry: PublicArchiveEntry) => void;
  remove: () => void;
  navigate: (path: string) => void;
}) {
  const service = ctx.publicArchive!;
  const store = service.getStore();
  const ops = useFileOperations();
  const item = selected.length === 1 ? selected[0] : undefined;
  const entry = item?.raw as PublicArchiveEntry | undefined;
  const [group, setGroup] = useState('');
  const [tags, setTags] = useState('');
  const [name, setName] = useState(item?.name ?? '');
  const disk = selected.filter((s) => s.path);
  const tagList = tags
    .split(/[,，、]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const collection = item?.isDir && item.relPath?.split('/').length === 2;
  if (!selected.length)
    return (
      <>
        <strong>档案文件夹</strong>
        <span className="fl-bw-preview-path">{store.storageDir || '尚未选择文件夹'}</span>
        {store.storageDir && (
          <button
            className="fl-bw-btn"
            onClick={() =>
              ops.handleOpenItem({
                id: 'archive',
                name: '全局档案',
                path: store.storageDir!,
                isDir: true,
                size: 0,
                mtimeMs: 0,
                ext: '',
                category: 'folder',
              })
            }
          >
            <FolderOpenIcon size={14} />
            打开档案文件夹
          </button>
        )}
        <p>拖入文件即可收录素材。拖入文件夹会在资料库中保留整套目录。</p>
        <p>双击打开，空格预览。多选后可以批量分组、添加标签，或按住 Alt 拖到其他程序。</p>
      </>
    );
  return (
    <>
      {item?.path && (
        <div className="fl-bw-preview-media">
          <FileBrowserThumb
            item={item}
            ctx={ctx}
            bridge={ctx.bridge}
            className="fl-bw-preview-thumb"
          />
        </div>
      )}
      <strong className="fl-bw-preview-name">{item?.name ?? `已选择 ${selected.length} 项`}</strong>
      {entry?.paletteColors && (
        <div className="fl-pa-swatches">
          {entry.paletteColors.map((c, i) => (
            <button
              type="button"
              key={i}
              style={{ backgroundColor: c }}
              className="fl-pa-swatch"
              title={c}
              aria-label={`复制 ${c}`}
              onClick={() => run(() => navigator.clipboard.writeText(c))}
            />
          ))}
        </div>
      )}
      <dl className="fl-bw-preview-meta">
        <dt>大小</dt>
        <dd>{formatFileSize(selected.reduce((sum, it) => sum + it.size, 0))}</dd>
        {item && (
          <>
            <dt>类型</dt>
            <dd>{item.isDir ? `文件夹 · ${item.itemCount} 项` : assetType(item)}</dd>
            <dt>时间</dt>
            <dd>{formatFileDate(item.mtimeMs)}</dd>
          </>
        )}
        {entry && (
          <>
            <dt>分组</dt>
            <dd>{entry.category || '未分组'}</dd>
            <dt>标签</dt>
            <dd>{entry.tags.join('、') || '无'}</dd>
            {entry.collection && (
              <>
                <dt>资料库</dt>
                <dd>
                  <button
                    className="fl-bw-btn"
                    onClick={() => navigate(LIBRARY + '/' + entry.collection)}
                  >
                    {entry.collection}
                  </button>
                </dd>
              </>
            )}
            {entry.note && (
              <>
                <dt>备注</dt>
                <dd>{entry.note}</dd>
              </>
            )}
            {entry.templateSlots && (
              <>
                <dt>模板槽位</dt>
                <dd>{entry.templateSlots.map((s) => s.key).join('、') || '无'}</dd>
              </>
            )}
          </>
        )}
      </dl>
      {item?.path && <code className="fl-bw-preview-path">{item.path}</code>}
      <div className="fl-bw-preview-actions">
        {item?.path && (
          <>
            <button
              onClick={() => (item.isDir ? navigate(item.relPath!) : ops.handleOpenItem(item))}
            >
              <FolderOpenIcon size={14} />
              打开
            </button>
            <button onClick={() => ops.handleRevealPath(item.path)}>定位文件</button>
            {!item.isDir && (
              <button onClick={() => ops.handleQuickLook(item)}>
                <EyeIcon size={14} />
                快速预览
              </button>
            )}
          </>
        )}
        {disk.length > 0 && (
          <button onClick={() => ops.handleCopyItems(disk)}>
            <CopyIcon size={14} />
            复制文件
          </button>
        )}
        {entry && (
          <>
            <button onClick={() => edit(entry)}>
              <PencilIcon size={14} />
              编辑档案
            </button>
            {(item?.ext === 'cdr' || item?.ext === 'tdraw') && (
              <button
                onClick={() =>
                  run(async () => {
                    if (entry.kind !== 'template')
                      await service.upsertEntry(
                        { ...entry, kind: 'template' },
                        {
                          storageDir: store.storageDir ?? null,
                          original: entry,
                        },
                      );
                    await service.scanTemplateSlots(entry.id);
                  })
                }
              >
                <LayersIcon size={14} />
                {entry.kind === 'template' ? '扫描槽位' : item.ext === 'tdraw' ? '设为 TraceDraw 模板' : '设为 CDR 模板'}
              </button>
            )}
          </>
        )}
        <button className="is-danger" onClick={remove}>
          <TrashIcon size={14} />
          移除档案
        </button>
      </div>
      {selected.some((selectedItem) => selectedItem.isDir) && (
        <small>复制资料夹会包含实际目录中的全部内容，不受档案筛选或条目移除影响。</small>
      )}
      <ArchiveProjectActions ctx={ctx} items={selected} run={run} />
      {collection && (
        <div className="fl-archive-row">
          <input aria-label="资料名称" value={name} onChange={(e) => setName(e.target.value)} />
          <button
            className="fl-bw-btn"
            disabled={!name.trim() || name === item.name}
            onClick={() => run(() => service.updateSelection(ids, { collection: name.trim() }))}
          >
            重命名
          </button>
        </div>
      )}
      {!entry && (
        <>
          <strong>批量整理 · {ids.length} 项</strong>
          <div className="fl-archive-row">
            <input
              aria-label="批量分组"
              list="archive-group-options"
              placeholder="输入或选取分组"
              value={group}
              onChange={(e) => setGroup(e.target.value)}
            />
            <datalist id="archive-group-options">
              {store.groups?.map((g) => (
                <option key={g}>{g}</option>
              ))}
            </datalist>
            <button
              className="fl-bw-btn"
              disabled={!group.trim()}
              onClick={() => run(() => service.updateSelection(ids, { group: group.trim() }))}
            >
              设定分组
            </button>
          </div>
          <input
            aria-label="批量标签"
            placeholder="标签用逗号分隔"
            value={tags}
            onChange={(e) => setTags(e.target.value)}
          />
          <div className="fl-archive-row">
            <button
              className="fl-bw-btn"
              disabled={!tagList.length}
              onClick={() => run(() => service.updateSelection(ids, { addTags: tagList }))}
            >
              添加标签
            </button>
            <button
              className="fl-bw-btn"
              disabled={!tagList.length}
              onClick={() => run(() => service.updateSelection(ids, { removeTags: tagList }))}
            >
              移除标签
            </button>
          </div>
        </>
      )}
    </>
  );
}
