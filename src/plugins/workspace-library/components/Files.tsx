import { groupItemsByTime, groupItemsByCategory, groupItemsByNameInitial } from '../logic/grouping';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { useMemo, useState } from 'react';
import { mediaCategoryOf } from '../logic/media-formats';
import {
  categories,
  collator,
  directoryListing,
  folder,
  leaf,
  size,
  total,
  type Project,
  type Entry,
} from '../logic/model';
import { matchQuery, tryParseQueryExpression } from '../logic/query';
import { Thumb } from './Thumb';
const ext = (f: Entry) =>
  leaf(f.relPath)
    .match(/\.([^.]+)$/)?.[1]
    .toLowerCase() ?? '';
export function Files({
  p,
  select,
  selected,
  save,
  action,
  report,
  back,
  onCheckoutFolder,
}: {
  p: Project;
  selected?: Entry;
  select: (f?: Entry) => void;
  save: (patch: Partial<Project>) => void;
  action: (f: Entry, menu: boolean) => void;
  report: (message: string) => void;
  back: () => void;
  onCheckoutFolder?: (folderRel: string) => void;
}) {
  const [collection, setCollection] = useState<string | null>(null);
  const [query, setQuery] = useState(''),
    [category, setCategory] = useState(''),
    [tag, setTag] = useState(''),
    [group, setGroup] = useState('文件夹'),
    [sort, setSort] = useState('名称'),
    [dir, setDir] = useState(1),
    [view, setView] = useState('网格'),
    [zoom, setZoom] = useState(150),
    [closed, setClosed] = useState<string[]>([]),
    [limit, setLimit] = useState(180);
  const { expression, error } = useMemo(() => tryParseQueryExpression(query), [query]);
  const [directory, setDirectory] = useState('');
  function navigate(path: string) {
    setDirectory(path);
    setLimit(180);
    setClosed([]);
    select(undefined);
  }
  const matches = useMemo(
    () =>
      p.files
        .filter((f) => {
          const type = mediaCategoryOf(f.relPath),
            tags = Object.hasOwn(p.fileTags, f.relPath) ? p.fileTags[f.relPath] : [];
          return (
            (!category || category === type) &&
            (!tag || tags.includes(tag)) &&
            matchQuery(expression, {
              filename: leaf(f.relPath),
              folder_path: folder(f.relPath),
              tags,
              metadata_text: [ext(f), type, categories[type], ...tags].join(' '),
            })
          );
        })
        .sort((a, b) => {
          const name = collator.compare(leaf(a.relPath), leaf(b.relPath));
          const cmp =
            sort === '大小'
              ? a.size - b.size
              : sort === '时间'
                ? a.mtimeMs - b.mtimeMs
                : sort === '类型'
                  ? mediaCategoryOf(a.relPath).localeCompare(mediaCategoryOf(b.relPath)) ||
                    ext(a).localeCompare(ext(b))
                  : name;
          return dir * cmp || name;
        }),
    [p, category, tag, expression, dir, sort],
  );
  const listing = useMemo(
    () => (group === '逐级浏览' ? directoryListing(matches, directory) : null),
    [matches, group, directory],
  );
  const files = listing?.files ?? matches;
  const grouped = useMemo(() => {
    const groups = new Map<string, Entry[]>();
    const buckets =
      group === '时间'
        ? groupItemsByTime(files, (f) => f.mtimeMs)
        : group === '类型'
          ? groupItemsByCategory(files, (f) => mediaCategoryOf(f.relPath))
          : group === '名称'
            ? groupItemsByNameInitial(files, (f) => leaf(f.relPath))
            : null;
    if (buckets) return new Map(buckets.map((b) => [b.title, [...b.items]]));
    for (const f of files) {
      const key = group === '文件夹' ? folder(f.relPath) : '全部文件';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(f);
    }
    return groups;
  }, [files, group]);
  const active = p.searches.find(
    (s) => s.query === query && s.category === category && s.tag === tag,
  );
  let remaining = limit;
  return (
    <>
      <div className="lib-row">
        <button onClick={back}>‹ 项目卡片</button>
        <strong>{p.name}</strong>
        <small>
          {files.length} 个文件 · {size(total(files))}
        </small>
      </div>
      <div className="lib-row">
        <input
          type="search"
          placeholder="搜索文件、文件夹、标签…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          aria-label="文件类型"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
        >
          <option value="">全部类型</option>
          {Object.entries(categories).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <select aria-label="文件标签" value={tag} onChange={(e) => setTag(e.target.value)}>
          <option value="">全部标签</option>
          {[...new Set(Object.values(p.fileTags).flat())].map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
        <select
          aria-label="智能集合"
          value={active?.name ?? ''}
          onChange={(e) => {
            const s = p.searches.find((saved) => saved.name === e.target.value);
            setQuery(s?.query ?? '');
            setCategory(s?.category ?? '');
            setTag(s?.tag ?? '');
          }}
        >
          <option value="">智能集合</option>
          {p.searches.map((s) => (
            <option key={s.name}>{s.name}</option>
          ))}
        </select>
        {collection === null ? (
          <button disabled={!!error} onClick={() => setCollection('')}>
            保存集合
          </button>
        ) : (
          <form
            className="lib-row"
            onSubmit={(e) => {
              e.preventDefault();
              const name = collection.trim();
              if (name) {
                save({
                  searches: [
                    ...p.searches.filter((s) => s.name !== name),
                    { name, query, tag, category },
                  ],
                });
                setCollection(null);
              }
            }}
          >
            <input
              autoFocus
              maxLength={80}
              placeholder="集合名称"
              value={collection}
              onChange={(e) => setCollection(e.target.value)}
            />
            <button type="submit" disabled={!collection.trim() || !!error}>
              保存
            </button>
            <button type="button" onClick={() => setCollection(null)}>
              取消
            </button>
          </form>
        )}
        {active && (
          <button onClick={() => save({ searches: p.searches.filter((s) => s !== active) })}>
            删除集合
          </button>
        )}
      </div>
      {error && <small>{error.message}</small>}
      <div className="lib-row">
        <select
          aria-label="分组"
          value={group}
          onChange={(e) => {
            setGroup(e.target.value);
            navigate('');
            setClosed([]);
          }}
        >
          <option value="逐级浏览">逐级浏览</option>
          {['文件夹', '时间', '类型', '名称', '不分组'].map((s) => (
            <option key={s} value={s}>
              {s === '不分组' ? s : '按' + s + '分组'}
            </option>
          ))}
        </select>
        <button onClick={() => setClosed(closed.length ? [] : [...grouped.keys()])}>
          {closed.length ? '展开' : '折叠'}全部
        </button>
        <select aria-label="排序" value={sort} onChange={(e) => setSort(e.target.value)}>
          {['名称', '时间', '类型', '大小'].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <button onClick={() => setDir(-dir)}>{dir === 1 ? '↑' : '↓'}</button>
        {['网格', '瀑布流', '等高', '列表'].map((s) => (
          <button key={s} aria-pressed={s === view} onClick={() => setView(s)}>
            {s}
          </button>
        ))}
        <input
          aria-label="文件大小缩放"
          type="range"
          min="90"
          max="320"
          value={zoom}
          onChange={(e) => setZoom(+e.target.value)}
        />
      </div>
      <div
        key={group + ':' + directory}
        className="lib-scroll"
        onScroll={(e) => {
          const el = e.currentTarget;
          if (el.scrollTop + el.clientHeight > el.scrollHeight - 400) setLimit((n) => n + 180);
        }}
      >
        {listing && (
          <>
            <div className="lib-row">
              <button disabled={!directory} onClick={() => navigate('')}>
                根目录
              </button>
              {directory &&
                directory.split('/').map((part, index, parts) => (
                  <button
                    key={index}
                    disabled={index === parts.length - 1}
                    onClick={() => navigate(parts.slice(0, index + 1).join('/'))}
                  >
                    › {part}
                  </button>
                ))}
            </div>
            <div className="lib-row">
              {listing.folders.map(([name, info]) => {
                const targetRel = directory ? directory + '/' + name : name;
                return (
                  <span key={name} className="lib-folder-chip">
                    <button
                      onClick={() => navigate(targetRel)}
                      title={info.offline ? '仅在归档中' : '包含本地文件'}
                    >
                      ▸ {name} · {info.count} 项 · {size(info.bytes)}
                      {info.offline ? ' · 归档' : ''}
                    </button>
                    {p.archive && onCheckoutFolder && isTauri() && (
                      <button
                        title={`检出整个文件夹「${targetRel}」到工作区`}
                        onClick={() => onCheckoutFolder(targetRel)}
                      >
                        检出
                      </button>
                    )}
                  </span>
                );
              })}
            </div>
          </>
        )}
        {[...grouped].map(([name, list]) => {
          const folded = closed.includes(name);
          if (remaining <= 0) return null;
          const visible = folded ? [] : list.slice(0, remaining);
          remaining -= visible.length;
          return (
            <section key={name}>
              <button
                className="lib-heading"
                onClick={() =>
                  setClosed(folded ? closed.filter((x) => x !== name) : [...closed, name])
                }
              >
                {folded ? '▸' : '▾'} {name} · {list.length} · {size(total(list))}
              </button>
              <div
                className="lib-grid"
                data-view={view}
                style={{ '--tile': zoom + 'px' } as React.CSSProperties}
              >
                {visible.map((f) => (
                  <button
                    className="lib-card"
                    draggable
                    key={f.relPath}
                    title={f.relPath}
                    aria-pressed={selected?.relPath === f.relPath}
                    onDragStart={(e) => {
                      if (isTauri()) {
                        e.preventDefault();
                        if (f.offline) report('正在准备归档文件，请保持按住鼠标');
                        void invoke('library_drag', { root: p.path, rel: f.relPath })
                          .then(() => report('拖动结束'))
                          .catch((err) => report(String(err)));
                      } else if (f.blob) {
                        e.dataTransfer.effectAllowed = 'copy';
                        const url = URL.createObjectURL(f.blob);
                        e.dataTransfer.setData(
                          'DownloadURL',
                          (f.blob.type || 'application/octet-stream') +
                            ':' +
                            f.blob.name +
                            ':' +
                            url,
                        );
                        setTimeout(() => URL.revokeObjectURL(url), 60000);
                      }
                    }}
                    onClick={() => select(f)}
                    onDoubleClick={() => action(f, false)}
                    onKeyDown={(e) => {
                      if (e.key === ' ') {
                        e.preventDefault();
                        action(f, false);
                      }
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      action(f, true);
                    }}
                  >
                    <Thumb path={p.path} file={f} />
                    <b>{leaf(f.relPath)}</b>
                    {p.archive && (
                      <small className="lib-file-state">
                        {p.markedRemove?.includes(f.relPath)
                          ? '待下版移除'
                          : f.offline
                            ? '仅在归档中'
                            : p.delta?.added.some((x) => x.relPath === f.relPath)
                              ? '本地新增'
                              : p.delta?.modified.some((x) => x.relPath === f.relPath)
                                ? '本地已修改'
                                : '已同步副本'}
                      </small>
                    )}
                    {Object.hasOwn(p.fileTags, f.relPath) && p.fileTags[f.relPath].length > 0 && (
                      <small>{p.fileTags[f.relPath].join(' · ')}</small>
                    )}
                    <small>
                      {size(f.size)} · {new Date(f.mtimeMs).toLocaleDateString()}
                    </small>
                  </button>
                ))}
              </div>
            </section>
          );
        })}
        {!files.length && !listing?.folders.length && <p>没有符合条件的文件</p>}
        {remaining <= 0 && <button onClick={() => setLimit((n) => n + 180)}>加载更多</button>}
      </div>
    </>
  );
}
