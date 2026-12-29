import { ImageIcon, ListChecksIcon, PauseIcon, PlayIcon, SearchIcon, SquareIcon, TrashIcon, XIcon } from '@shared/icons';
import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import { useContext, useState, useEffect } from 'react';
import { IPC_COMMANDS } from '@shared/protocol';
import { isThumbEligibleExtension, normalizeMediaExtension } from '../logic/media-formats';
import { thumbnailPaths } from '../logic/archive';
import { merge, size, total, type Entry, type Project, type Scan } from '../logic/model';
import type { useLibrary } from '../logic/store';
import { archiveRequest } from './ArchivePanel';
import { Host } from './host';

export function ThumbnailRepair({
  p,
  store,
}: {
  p: Project;
  store: ReturnType<typeof useLibrary>;
}) {
  const kernel = useContext(Host)!;
  const [paths, setPaths] = useState<Set<string>>();
  const [selected, select] = useState<string[]>([]);
  const [ext, filter] = useState('');
  const [notice, setNotice] = useState('');
  const [failed, setFailed] = useState<string[]>([]);
  const [reset, askReset] = useState(false);
  const [eagle, showEagle] = useState(false);
  useEffect(() => {
    let live = true;
    void archiveRequest(kernel, 'inspectThumbs', p)
      .then((res) => {
        if (live) setPaths(new Set(res.paths));
      })
      .catch((e) => setNotice(String(e)));
    return () => {
      live = false;
    };
  }, [kernel, p]);
  const eligible = p.files.filter((f) => f.thumbSupported ?? isThumbEligibleExtension(f.relPath));
  const missing = paths
    ? eligible.filter((f) => !thumbnailPaths(p.path, f).some((path) => paths.has(path)))
    : [];
  const suffix = (item: Entry) => normalizeMediaExtension(item.relPath) || '无后缀';
  const groups = new Map<string, number>();
  for (const f of missing) groups.set(suffix(f), (groups.get(suffix(f)) ?? 0) + 1);
  const list = missing.filter((f) => !ext || suffix(f) === ext);
  const chosen = missing.filter((f) => selected.includes(f.relPath));
  const api = (action: string, rel = '') =>
    kernel.bridge.invoke(IPC_COMMANDS.LIBRARY_EAGLE, { action, root: p.path, rel });
  async function generate(useEagle: boolean) {
    const errors: string[] = [];
    await store.run(chosen, useEagle ? 'Eagle 补图' : '生成缩略图', async (f) => {
      try {
        if (useEagle) await api('generate', f.relPath);
        else await archiveRequest(kernel, 'thumb', p, f);
      } catch (err) {
        errors.push(f.relPath);
        throw err;
      }
    });
    setFailed(errors);
    select(errors);
    filter('');
    const result = (await kernel.bridge.invoke(IPC_COMMANDS.LIBRARY_SCAN, {
      path: p.path,
      root: false,
    })) as Scan;
    store.patch([p], (current) => merge(p.path, result, current));
  }
  return (
    <>
      <small>
        {paths
          ? '可生成 ' +
            eligible.length +
            ' · 缺失 ' +
            missing.length +
            ' · 其中归档 ' +
            missing.filter((v) => v.offline).length
          : '正在检查已有缓存…'}
      </small>
      <div className="lib-row">
        <span className="lib-select-control"><ImageIcon size={14} aria-hidden="true" className="lib-action-glyph" /><select value={ext} onChange={(e) => filter(e.target.value)}>
          <option value="">全部后缀</option>
          {[...groups].map(([k, n]) => (
            <option key={k} value={k}>
              {k} · {n}
            </option>
          ))}
        </select></span>
        <button onClick={() => select(list.map((f) => f.relPath))}><ListChecksIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 全选筛选结果</button>
        <button onClick={() => select([])}><XIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 清空</button>
      </div>
      <div style={{ overflow: 'auto', maxHeight: '32vh', minHeight: 50 }}>
        {list.map((f) => (
          <label style={{ display: 'flex', alignItems:'center',gap:6 }} key={f.relPath}>
            <input
              type="checkbox"
              checked={selected.includes(f.relPath)}
              onChange={(e) =>
                select(
                  e.target.checked
                    ? [...selected, f.relPath]
                    : selected.filter((v) => v !== f.relPath),
                )
              }
            />
            <MiddleEllipsis text={f.relPath} style={{flex:'1 1 0'}}/>
            <small style={{flexShrink:0,whiteSpace:'nowrap'}}>{size(f.size)} {failed.includes(f.relPath) ? '生成失败' : ''}</small>
          </label>
        ))}
      </div>
      <small>
        已选 {chosen.length} 项 · {size(total(chosen))}
        。缩略图将按原始目录层级与可读文件名保存在项目内的 `.filelane/thumbs/` 目录。
      </small>
      <button
        disabled={store.busy || !chosen.length}
        onClick={() => void generate(false).catch((e) => setNotice(String(e)))}
      >
        <ImageIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 批量补图
      </button>
      <button
        disabled={store.busy}
        onClick={() => {
          showEagle(true);
          void api('status')
            .then((data) =>
              setNotice('当前 Eagle 库 ' + data.current + ' · 专用缓存 ' + data.cache),
            )
            .catch((e) => setNotice(String(e)));
        }}
      >
        <SearchIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 检测 Eagle 备用服务
      </button>
      {eagle && (
        <>
          <small>
            支持本地与归档内文件：归档文件会先提取到隔离临时目录交由 Eagle
            生成，按原始目录结构保存至 `.filelane/thumbs/` 后自动清理临时副本，不污染项目工作区。
          </small>
          <div className="lib-row">
            <button
              disabled={store.busy || !chosen.length}
              onClick={() => void generate(true).catch((e) => setNotice(String(e)))}
            >
              <ImageIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 通过 Eagle 补图
            </button>
            <button
              disabled={store.busy}
              onClick={() => {
                if (!reset) {
                  askReset(true);
                  return;
                }
                void api('reset')
                  .then(() => {
                    askReset(false);
                    setNotice('已清空专用缓存');
                  })
                  .catch((e) => setNotice(String(e)));
              }}
            >
              <TrashIcon size={14} aria-hidden="true" className="lib-action-glyph" /> {reset ? '确认清空专用缓存' : '重置 Eagle 缓存'}
            </button>
          </div>
        </>
      )}
      <small>{notice}</small>
      {store.busy && (
        <div className="lib-row">
          {store.status}
          <button onClick={store.pause}>{store.paused ? <PlayIcon size={14} aria-hidden="true" className="lib-action-glyph" /> : <PauseIcon size={14} aria-hidden="true" className="lib-action-glyph" />} {store.paused ? '继续' : '暂停'}</button>
          <button onClick={store.stop}><SquareIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 停止</button>
        </div>
      )}
    </>
  );
}
