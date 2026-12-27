import { ExtractDialog } from './ExtractDialog';
import { ThumbnailRepair } from './ThumbnailRepair';
import { TaskPanel } from '@core/shell/TaskPanel';
import { loadProjects, getParentPath, normalizePathKey } from '@core/shell/projectStore';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { merge, type Scan } from '../logic/model';
import { archiveRequest, useArchive } from './ArchivePanel';
import { WorkflowProgressPanel } from './WorkflowProgressPanel';
import { useToolsManager } from './ToolsManagerDialog';
import { useEffect, useMemo, useState, useRef } from 'react';

import type { Context } from 'cordis';
import { IPC_COMMANDS } from '@shared/protocol';
import { isTextPreviewableExtension, mediaCategoryOf, mediaMimeOf } from '../logic/media-formats';
import {
  allTags,
  collator,
  join,
  leaf,
  matches,
  size,
  tags,
  total,
  webLibrary,
  type Entry,
  type Project,
} from '../logic/model';
import { tryParseQueryExpression } from '../logic/query';
import { useLibrary } from '../logic/store';
import { Host } from './host';
import { Thumb } from './Thumb';
import { Files } from './Files';
import './library.css';

export function LibraryWorkspace({ ctx: kernel }: { ctx: Context }) {
  const store = useLibrary(kernel.tasks);
  const { libs, patch, setStatus } = store;
  const tools = useToolsManager(kernel, setStatus);
  const archive = useArchive(kernel, store, tools.open);
  const busy = store.busy || archive.running;
  const [location] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('filelane.library.location') ?? 'null');
    } catch {
      return null;
    }
  });
  const [library, setLibrary] = useState<string>(location?.library ?? ''),
    [selected, setSelected] = useState<string>(location?.selected ?? ''),
    [detail, setDetail] = useState<boolean>(!!location?.detail),
    [file, setFile] = useState<Entry>(),
    [query, setQuery] = useState(''),
    [changed, setChanged] = useState(false),
    [sort, setSort] = useState('名称'),
    [zoom, setZoom] = useState(210),
    [descending, setDescending] = useState(false);
  const [projectQuery, setProjectQuery] = useState('');
  const [tagFilter, filterTags] = useState('');
  const [multi, setMulti] = useState(false),
    [batch, setBatch] = useState<string[]>([]),
    [input, setInput] = useState(''),
    [modal, setModal] = useState(''),
    [path, setPath] = useState(''),
    [name, setName] = useState(''),
    [left, setLeft] = useState(true),
    [right, setRight] = useState(true),
    [limit, setLimit] = useState(120);
  useEffect(() => {
    localStorage.setItem(
      'filelane.library.location',
      JSON.stringify({ library, selected, detail }),
    );
  }, [library, selected, detail]);
  const [activeProjects, setActiveProjects] = useState<ReturnType<typeof loadProjects>>([]);
  async function queueProject(root: string) {
    const parent = getParentPath(root);
    const lib = libs.find((l) => parent && normalizePathKey(l.path) === normalizePathKey(parent));
    if (!lib) {
      setPath(parent ?? '');
      setName('');
      setModal('添加项目库');
      setStatus('请先添加该项目的上级文件夹，然后选择进行中项目。');
      return;
    }
    const existing = lib.projects.find(
      (item) => normalizePathKey(item.path) === normalizePathKey(root),
    );
    const item = merge(
      root,
      await invoke<Scan>('library_scan', { path: root, root: false }),
      existing,
    );
    store.put({ ...lib, projects: [...lib.projects.filter((v) => v !== existing), item] });
    switchLibrary(lib.path);
    choose(item, true);
    setModal('');
    archive.fromCanvas(item);
  }
  const browser = useRef<HTMLInputElement>(null);
  const projects = useMemo(() => libs.flatMap((l) => l.projects), [libs]);
  const p = projects.find((item) => item.path === selected);
  const f = p?.files.find((item) => item.relPath === file?.relPath);
  const current = libs.find((l) => l.path === library);
  const { expression, error } = useMemo(() => tryParseQueryExpression(query), [query]);
  const visible = useMemo(
    () =>
      (current?.projects ?? projects)
        .filter(
          (item) =>
            (!changed || item.checked) &&
            (!tagFilter || allTags(item).includes(tagFilter)) &&
            (!expression || matches(item, expression)),
        )
        .map((item) => ({
          item,
          value: sort === '大小' ? total(item.files) : sort === '时间' ? item.scanned : 0,
        }))
        .sort(
          (a, b) =>
            (descending ? -1 : 1) *
              (sort === '名称' ? collator.compare(a.item.name, b.item.name) : a.value - b.value) ||
            collator.compare(a.item.name, b.item.name),
        )
        .map((v) => v.item),
    [current, projects, expression, changed, descending, sort, tagFilter],
  );
  const owner = libs.find((l) => l.projects.some((item) => item.path === selected));
  const listExpression = useMemo(
    () => tryParseQueryExpression(projectQuery).expression,
    [projectQuery],
  );
  const detailProjects = detail
    ? (owner?.projects ?? []).filter((item) => !listExpression || matches(item, listExpression))
    : [];
  const projectsByPath = new Map(projects.map((item) => [item.path, item]));
  const targets = [...new Set(batch)].flatMap((key) => projectsByPath.get(key) ?? []);
  const aiTargets = multi ? targets : detail && p ? [p] : visible.filter((item) => !item.ai);
  const fail = (e: unknown) => setStatus(String(e));
  function choose(project?: Project, open = false) {
    setSelected(project?.path ?? '');
    setDetail(open);
    setFile(undefined);
    if (open) {
      setMulti(false);
      setBatch([]);
    }
  }
  function switchLibrary(id: string) {
    setLibrary(id);
    setProjectQuery('');
    choose();
    setBatch([]);
    setMulti(false);
    setQuery('');
    setChanged(false);
    filterTags('');
  }
  function save(edit: Partial<Project>) {
    if (p) patch([p], () => edit);
  }
  function add() {
    setPath('');
    setName('');
    setModal('添加项目库');
  }
  async function scan(root: string, title: string) {
    setModal('');
    try {
      const id = await store.scan(root, title);
      switchLibrary(id);
    } catch (e) {
      fail(e);
    }
  }
  function editTags(remove: boolean) {
    const values = tags(input);
    patch(targets, (item) => ({
      ai:
        remove && item.ai
          ? { ...item.ai, tags: item.ai.tags.filter((t) => !values.includes(t)) }
          : item.ai,
      tags: remove
        ? item.tags.filter((t) => !values.includes(t))
        : [...new Set([...item.tags, ...values])],
    }));
    setInput('');
  }
  function os(source: string, open = false) {
    void kernel.bridge
      .invoke(open ? IPC_COMMANDS.FS_OPEN_ENTRY : IPC_COMMANDS.FS_REVEAL_ENTRY, { path: source })
      .catch(fail);
  }
  function copy(s: string) {
    void navigator.clipboard
      .writeText(s)
      .then(() => setStatus('已复制'))
      .catch(fail);
  }
  async function resolveFile(project: Project, entry: Entry) {
    if (!entry.offline) return join(project.path, entry.relPath);
    setStatus('正在从归档读取 ' + entry.relPath);
    const result = await archiveRequest('preview', project, entry);
    if (!result.path) throw Error('提取失败');
    setStatus('已提取到 FileLane 缓存');
    return result.path;
  }
  function preview(entry: Entry, menu = false) {
    void previewFile(entry, menu).catch(fail);
  }
  async function previewFile(entry: Entry, menu = false) {
    if (!p) return;
    setFile(entry);
    setRight(true);
    if (menu) {
      setModal('文件操作');
      return;
    }
    if (entry.blob) {
      const url = URL.createObjectURL(entry.blob);
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      return;
    }
    const sourcePath = await resolveFile(p, entry);
    const category = mediaCategoryOf(entry.relPath);
    const textPreview = isTextPreviewableExtension(entry.relPath)
      ? await invoke<string>('library_archive', {
          request: { action: 'snippet', path: getParentPath(sourcePath), rel: leaf(sourcePath) },
        }).catch(() => null)
      : null;
    const nativePreview =
      !textPreview &&
      (category === 'design' ||
        category === 'document' ||
        /\.(psd|psb|tiff?|heic|arw|cr2|nef)$/i.test(entry.relPath));
    void kernel.bridge
      .invoke(IPC_COMMANDS.HOST_OPEN_QUICKLOOK, {
        item: {
          id: 'library:' + sourcePath,
          title: leaf(entry.relPath),
          kind: mediaCategoryOf(entry.relPath) === 'image' ? 'image' : 'file',
          sourcePath,
          archiveSource: null,
          mimeType: mediaMimeOf(entry.relPath),
          position: { x: 0, y: 0 },
          size: { width: 400, height: 300 },
          rotation: 0,
          zIndex: 0,
          parentGroupId: null,
          displayUrl: null,
          loadedLod: 'lod0',
          metadata: {
            mtimeMs: entry.mtimeMs,
            size: entry.size,
            textPreview: textPreview || null,
            nativePreview,
          },
        },
      })
      .catch(fail);
  }
  function ai(items: Project[]) {
    setBatch(items.map((v) => v.path));
    setModal('AI 提取');
  }
  const info = p && (
    <>
      <h3>{p.name}</h3>
      <small>{p.path}</small>
      <div className="lib-row">
        <button onClick={() => copy(p.path)}>复制路径</button>
        {!p.path.startsWith('web://') && <button onClick={() => os(p.path)}>打开目录</button>}
      </div>
      <p>
        {p.files.length} 个文件 · {size(total(p.files))}
      </p>
      <small>{new Date(p.scanned).toLocaleString()} 更新</small>
      {isTauri() && archive.panel(p)}
      {p.checked && <p className="lib-warn">{p.checked}</p>}
      <div className="lib-row">
        <button disabled={busy} onClick={() => void store.update([p], true)}>
          检测变更
        </button>
        <button disabled={busy} onClick={() => void store.update([p], false)}>
          增量更新
        </button>
      </div>
      {isTauri() && (
        <button disabled={busy} onClick={() => setModal('查看缩略图并补图')}>
          查看缩略图并补图
        </button>
      )}
      <label>
        项目类型
        <input
          value={p.projectType}
          placeholder={p.ai?.projectType || '例如：品牌设计'}
          onChange={(e) => save({ projectType: e.target.value })}
        />
      </label>
      <label>
        简介
        <textarea
          value={p.summary}
          placeholder={p.ai?.summary || '填写项目简介、交付物说明…'}
          onChange={(e) => save({ summary: e.target.value })}
        />
      </label>
      <TagField key={p.path} label="项目标签" values={p.tags} save={(v) => save({ tags: v })} />
      {p.ai && (
        <section>
          <h4>AI · {p.ai.projectType}</h4>
          <p>{p.ai.summary}</p>
          <small>{p.ai.tags.join(' / ')}</small>
        </section>
      )}
      <div className="lib-row">
        <button disabled={busy} onClick={() => ai([p])}>
          AI 提取
        </button>
        {p.trace && <button onClick={() => setModal('提取记录')}>提取记录</button>}
        {(p.ai || p.trace) && (
          <button onClick={() => save({ ai: undefined, trace: undefined })}>清空 AI</button>
        )}
      </div>
    </>
  );
  const fileInfo = p && f && (
    <>
      <h3>{leaf(f.relPath)}</h3>
      <small>
        {f.relPath} · {size(f.size)}
      </small>
      <TagField
        key={p.path + f.relPath}
        label="文件标签"
        values={Object.hasOwn(p.fileTags, f.relPath) ? p.fileTags[f.relPath] : []}
        save={(v) => save({ fileTags: { ...p.fileTags, [f.relPath]: v } })}
      />
      <div className="lib-row">
        <button onClick={() => preview(f)}>Quick Look 预览</button>
        {!f.blob && (
          <>
            <button
              onClick={() =>
                void resolveFile(p, f)
                  .then((resolved) => os(resolved, true))
                  .catch(fail)
              }
            >
              默认程序打开
            </button>
            <button
              onClick={() => os(join(p.path, f.offline ? (archive.volume(p) ?? '') : f.relPath))}
            >
              定位文件
            </button>
          </>
        )}
        {f.offline && (
          <>
            {archive.button('extract', [p], f)}
            {archive.button('save', [p], f)}
            {archive.button('thumb', [p], f)}
          </>
        )}
        {p.archive && !f.offline && p.delta?.modified.some((m) => m.relPath === f.relPath) && (
          <button
            disabled={busy}
            onClick={() => archive.discardLocal(p, f)}
          >
            放弃本地修改并恢复归档版
          </button>
        )}
        {p.archive && !p.delta?.added.some((a) => a.relPath === f.relPath) && (
          <button
            disabled={busy}
            onClick={() => {
              const currentMarked = p.markedRemove ?? [];
              const nextMarked = currentMarked.includes(f.relPath)
                ? currentMarked.filter((r) => r !== f.relPath)
                : [...currentMarked, f.relPath];
              save({ markedRemove: nextMarked });
              setStatus(
                nextMarked.includes(f.relPath)
                  ? `已标记「${f.relPath}」在下次增量提交时从最新版移除（旧历史仍保留）`
                  : `已取消「${f.relPath}」的移除标记`,
              );
            }}
          >
            {p.markedRemove?.includes(f.relPath) ? '取消下版移除标记' : '标记下版移除'}
          </button>
        )}
        <button onClick={() => copy(f.relPath)}>复制相对路径</button>
        <button onClick={() => copy(join(p.path, f.relPath))}>复制完整路径</button>
        <button
          onClick={() => {
            save({ cover: f.relPath, manualCover: true });
            setStatus('已设置封面');
          }}
        >
          设为项目封面
        </button>
      </div>
      <hr />
    </>
  );
  return (
    <Host.Provider value={kernel}>
      <div
        className="fl-library"
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') {
            if (modal) setModal('');
            else if (f) setFile(undefined);
            else choose();
          }
        }}
      >
        <input
          hidden
          type="file"
          multiple
          ref={browser}
          {...{ webkitdirectory: '' }}
          onChange={(e) => {
            try {
              const lib = webLibrary(Array.from(e.target.files ?? []), name, libs);
              store.put(lib);
              switchLibrary(lib.path);
              setModal('');
            } catch (err) {
              fail(err);
            }
            e.target.value = '';
          }}
        />
        {left && (
          <aside>
            <div className="lib-row">
              <strong>{detail ? '项目列表' : '项目库'}</strong>
              <button aria-label="添加项目库" disabled={busy || !store.ready} onClick={add}>
                ＋
              </button>
            </div>
            {detail && p ? (
              <>
                <button
                  onClick={() => {
                    choose();
                    setFile(undefined);
                  }}
                >
                  ‹ 返回项目卡片
                </button>
                <input
                  type="search"
                  placeholder="筛选项目名 / 标签…"
                  value={projectQuery}
                  onChange={(e) => setProjectQuery(e.target.value)}
                />
                {detailProjects.map((item) => (
                  <button
                    className="lib-link"
                    key={item.path}
                    aria-pressed={item === p}
                    onClick={() => choose(item, true)}
                  >
                    {item.name} <small>{item.files.length}</small>
                  </button>
                ))}
              </>
            ) : (
              <>
                <button
                  className="lib-link"
                  aria-pressed={!library}
                  onClick={() => switchLibrary('')}
                >
                  全部项目 <small>{projects.length}</small>
                </button>
                {libs.map((l) => (
                  <div key={l.path} className="lib-row lib-root">
                    <button
                      className="lib-link"
                      title={l.path}
                      aria-pressed={library === l.path}
                      onClick={() => switchLibrary(l.path)}
                    >
                      {l.name} · {l.projects.length}
                    </button>
                    <button
                      title="扫描变更"
                      disabled={busy}
                      onClick={() => {
                        if (l.web) {
                          setName(l.name);
                          browser.current?.click();
                        } else void scan(l.path, l.name);
                      }}
                    >
                      ↻
                    </button>
                    <button
                      title="移除索引"
                      disabled={busy}
                      onClick={() => {
                        switchLibrary(l.path);
                        setModal('移除项目库');
                      }}
                    >
                      ×
                    </button>
                  </div>
                ))}
                <hr />
                <small>常用标签</small>
                <div className="lib-row">
                  {[...new Set((current?.projects ?? projects).flatMap(allTags))].map((t) => (
                    <button
                      key={t}
                      aria-pressed={tagFilter === t}
                      onClick={() => filterTags(tagFilter === t ? '' : t)}
                    >
                      {t}
                    </button>
                  ))}
                </div>
              </>
            )}
          </aside>
        )}
        <main>
          <div className="lib-row">
            <button title="切换侧栏" onClick={() => setLeft(!left)}>
              ☰
            </button>
            <strong>{detail ? '项目文件' : (current?.name ?? '全部项目')}</strong>
            <small>{visible.length} 个项目</small>
            {isTauri() && (
              <>
                <button
                  disabled={busy}
                  onClick={() => {
                    setActiveProjects(loadProjects());
                    setModal('进行中项目归档');
                  }}
                >
                  进行中项目归档
                </button>
                <button onClick={() => void archive.status()}>归档策略</button>
                <button
                  disabled={busy || !libs.some((l) => !l.web)}
                  onClick={() => setModal('防删锁与整库迁移')}
                >
                  防删锁与迁移
                </button>
                <button onClick={() => void tools.open()}>工具管理</button>
              </>
            )}
            <button onClick={() => setModal('任务记录')}>任务记录</button>
            <button onClick={() => setRight(!right)}>{right ? '收起信息' : '显示信息'}</button>
          </div>
          {detail && p ? (
            <Files
              key={p.path}
              p={p}
              selected={f}
              select={(v) => {
                setFile(v);
                setRight(true);
              }}
              save={save}
              action={preview}
              report={setStatus}
              onCheckoutFolder={(folderRel) => archive.checkoutFolder(p, folderRel)}
              back={() => {
                choose();
                setFile(undefined);
              }}
            />
          ) : (
            <>
              <div className="lib-row">
                <input
                  type="search"
                  placeholder="搜索项目名 / 文件名 / 类型 / 标签…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                {(tagFilter || query || changed) && (
                  <button
                    onClick={() => {
                      filterTags('');
                      setQuery('');
                      setChanged(false);
                    }}
                  >
                    清空筛选 {tagFilter}
                  </button>
                )}
                <button aria-pressed={changed} onClick={() => setChanged(!changed)}>
                  仅变更
                </button>
                <select
                  aria-label="项目排序"
                  value={sort}
                  onChange={(e) => {
                    setSort(e.target.value);
                    setDescending(e.target.value !== '名称');
                  }}
                >
                  {['名称', '大小', '时间'].map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
                <button onClick={() => setDescending(!descending)}>{descending ? '↓' : '↑'}</button>
                <input
                  aria-label="卡片大小"
                  type="range"
                  min="150"
                  max="330"
                  step="30"
                  value={zoom}
                  onChange={(e) => setZoom(+e.target.value)}
                />
                <button
                  aria-pressed={multi}
                  onClick={() => {
                    setMulti(!multi);
                    setBatch([]);
                  }}
                >
                  多选
                </button>
                <button disabled={busy || !aiTargets.length} onClick={() => ai(aiTargets)}>
                  {multi ? '批量 AI 提取' : 'AI 提取未整理项目'}
                </button>
              </div>
              {error && <p>{error.message}</p>}
              {multi && (
                <div className="lib-row">
                  <button onClick={() => setBatch(visible.map((v) => v.path))}>全选结果</button>
                  <button onClick={() => setBatch([])}>清空 {batch.length}</button>
                  <input
                    placeholder="标签，用逗号分隔"
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                  />
                  {isTauri() && (
                    <>
                      {archive.button(
                        'pack',
                        targets.filter((item) => !item.archive),
                      )}
                      {archive.button(
                        'append',
                        targets.filter(
                          (item) =>
                            item.archive &&
                            !item.delta?.missing &&
                            (item.delta?.added.length || item.delta?.modified.length),
                        ),
                      )}
                    </>
                  )}
                  <button
                    disabled={busy || !targets.length}
                    onClick={() => void store.update(targets, true)}
                  >
                    批量检测变更
                  </button>
                  <button onClick={() => editTags(false)}>添加标签</button>
                  <button onClick={() => editTags(true)}>移除标签</button>
                  <button
                    disabled={busy || !batch.length}
                    onClick={() => void store.update(targets, false)}
                  >
                    批量更新
                  </button>
                </div>
              )}
              <div
                className="lib-scroll"
                onScroll={(e) => {
                  const el = e.currentTarget;
                  if (el.scrollTop + el.clientHeight > el.scrollHeight - 400)
                    setLimit((v) => v + 120);
                }}
              >
                <div className="lib-grid" style={{ '--tile': zoom + 'px' } as React.CSSProperties}>
                  {visible.slice(0, limit).map((item) => (
                    <button
                      key={item.path}
                      className="lib-card"
                      title={item.path}
                      aria-pressed={multi ? batch.includes(item.path) : item === p}
                      onClick={() => {
                        if (multi)
                          setBatch(
                            batch.includes(item.path)
                              ? batch.filter((id) => id !== item.path)
                              : [...batch, item.path],
                          );
                        else choose(item, true);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        choose(item);
                        setModal('项目操作');
                      }}
                    >
                      <Thumb
                        path={item.path}
                        cover={item.cover === item.originalCover ? item.coverFile : undefined}
                        file={item.files.find((v) => v.relPath === item.cover)}
                      />
                      <b>
                        {multi ? (batch.includes(item.path) ? '☑ ' : '☐ ') : ''}
                        {item.name}
                      </b>
                      <small>
                        {item.files.length} 个文件 · {size(total(item.files))}{' '}
                        {item.ai ? ' · AI' : ''}{' '}
                        {item.archive
                          ? item.archiveInfo?.protectedLock
                            ? ' · 🔒 已归档锁定'
                            : ' · 已归档'
                          : ''}
                      </small>
                      {item.checked && <small className="lib-warn">{item.checked}</small>}
                      <small>
                        {[item.projectType || item.ai?.projectType, ...allTags(item)]
                          .filter(Boolean)
                          .join(' · ')}
                      </small>
                    </button>
                  ))}
                </div>
                {visible.length > limit && (
                  <button onClick={() => setLimit(limit + 120)}>加载更多</button>
                )}
                {!visible.length && (
                  <div className="lib-empty">
                    <h2>{libs.length ? '没有符合条件的项目' : '添加第一个项目库'}</h2>
                    <p>
                      {libs.length
                        ? '调整搜索或扫描库目录以检查变更。'
                        : '选择一个根目录，每个一级子文件夹会成为一个项目。'}
                    </p>
                    <button className="primary" disabled={busy || !store.ready} onClick={add}>
                      ＋ 添加项目库
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
        </main>
        {right && (
          <aside>
            <strong>项目信息</strong>
            {fileInfo}
            {info ?? (
              <>
                <h2>{current?.name ?? '全部项目'}</h2>
                <p>
                  {current ? 1 : libs.length} 个库 · {visible.length} 个项目
                </p>
                <p>
                  {visible.reduce((a, v) => a + v.files.length, 0)} 个文件 ·{' '}
                  {size(visible.reduce((a, v) => a + total(v.files), 0))}
                </p>
                <h4>文件有变更 · {visible.filter((v) => v.checked).length}</h4>
                {visible
                  .filter((v) => v.checked)
                  .slice(0, 6)
                  .map((v) => (
                    <button key={v.path} className="lib-link" onClick={() => choose(v, true)}>
                      {v.name}
                      <br />
                      <small>{v.checked}</small>
                    </button>
                  ))}
                <small>点击卡片浏览项目文件，右键编辑项目信息。</small>
              </>
            )}
          </aside>
        )}
        <WorkflowProgressPanel
          tasks={archive.workflowTasks}
          open={archive.progressOpen}
          onToggle={() => archive.setProgressOpen((prev) => !prev)}
          onClearHistory={archive.clearWorkflowHistory}
          onTriggerNextAction={archive.triggerNextAction}
          fallbackStatus={store.status}
          runningControls={
            <>
              {archive.queue}
              {store.busy && (
                <>
                  <button onClick={store.pause}>{store.paused ? '继续' : '暂停'}</button>
                  <button onClick={store.stop}>停止</button>
                </>
              )}
            </>
          }
        />
        {modal && (
          <div
            className="lib-overlay"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setModal('');
            }}
          >
            <div role="dialog" aria-label={modal}>
              <div className="lib-row">
                <strong>{modal}</strong>
                <button onClick={() => setModal('')}>关闭</button>
              </div>
              {modal === '添加项目库' && (
                <>
                  <label>
                    库名称（可选）
                    <input value={name} onChange={(e) => setName(e.target.value)} />
                  </label>
                  {isTauri() ? (
                    <>
                      <label>
                        根目录
                        <input
                          placeholder="输入目录路径或选择文件夹"
                          value={path}
                          onChange={(e) => setPath(e.target.value)}
                        />
                      </label>
                      <div className="lib-row">
                        <button
                          onClick={() =>
                            void kernel.bridge
                              .invoke(IPC_COMMANDS.HOST_PICK_DIRECTORY, {
                                title: '选择项目库根目录',
                              })
                              .then((res) => {
                                if (res.path) setPath(res.path);
                              })
                              .catch(fail)
                          }
                        >
                          选择文件夹
                        </button>
                        <button
                          className="primary"
                          disabled={!path.trim()}
                          onClick={() => void scan(path.trim(), name.trim())}
                        >
                          添加并扫描
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <p>浏览器将保存文件副本。重新选择同名目录会更新索引。</p>
                      <button onClick={() => browser.current?.click()}>选择文件夹</button>
                    </>
                  )}
                </>
              )}
              {modal === '移除项目库' && (
                <>
                  <p>仅移除「{current?.name}」的索引和本地标注，保留磁盘文件。</p>
                  <button
                    onClick={() => {
                      store.setLibs(libs.filter((l) => l !== current));
                      switchLibrary('');
                      setModal('');
                    }}
                  >
                    确认移除
                  </button>
                </>
              )}
              {modal === '任务记录' && <TaskPanel tasks={kernel.tasks} />}
              {modal === '进行中项目归档' && (
                <>
                  {!activeProjects.length && <p>尚无进行中的画布项目</p>}
                  {activeProjects.map((item) => (
                    <button
                      key={item.id}
                      onClick={() => void queueProject(item.rootPath).catch(fail)}
                    >
                      {item.name}
                      <br />
                      <small>{item.rootPath}</small>
                    </button>
                  ))}
                </>
              )}
              {modal === '查看缩略图并补图' && p && <ThumbnailRepair p={p} store={store} />}
              {modal === '文件操作' && fileInfo}
              {modal === '项目操作' && info}
              {modal === '提取记录' && <pre>{p?.trace}</pre>}
              {modal === 'AI 提取' && (
                <ExtractDialog targets={targets} store={store} close={() => setModal('')} />
              )}
              {modal === '防删锁与整库迁移' && (
                <>
                  <p>
                    通过 Windows NTFS 精细权限锁保护 `.zpaq` 归档分卷：
                    <b>允许同步软件与只读挂载正常读取上传</b>，禁止外部程序或同步软件误删、覆盖或重命名。
                    迁移整个项目库前，请先一键批量解锁。
                  </p>
                  {libs
                    .filter((l) => !l.web)
                    .map((l) => {
                      const archivedCount = l.projects.filter((pr) => pr.archive).length;
                      const lockedCount = l.projects.filter(
                        (pr) => pr.archive && pr.archiveInfo?.protectedLock,
                      ).length;
                      return (
                        <div key={l.path} className="lib-tool-card">
                          <div className="lib-row">
                            <b>{l.name}</b>
                            <small>
                              已归档 {archivedCount} · 已上锁 {lockedCount}
                            </small>
                          </div>
                          <small className="lib-tool-path">{l.path}</small>
                          <div className="lib-row">
                            <button
                              className="primary"
                              disabled={busy}
                              onClick={() => {
                                setModal('');
                                archive.lockLibrary(l.path, l.name);
                              }}
                            >
                              🔒 整库批量上锁
                            </button>
                            <button
                              disabled={busy}
                              onClick={() => {
                                setModal('');
                                archive.unlockLibrary(l.path, l.name);
                              }}
                            >
                              🔓 整库批量解锁（迁移用）
                            </button>
                            <button
                              disabled={busy}
                              onClick={() => {
                                setModal('');
                                archive.exportUnlockScript(l.path, l.name);
                              }}
                            >
                              导出独立解锁脚本 (.cmd)
                            </button>
                          </div>
                        </div>
                      );
                    })}
                </>
              )}
            </div>
          </div>
        )}
        {archive.controls}
        {tools.dialog}
      </div>
    </Host.Provider>
  );
}

function TagField({
  label,
  values,
  save,
}: {
  label: string;
  values: string[];
  save: (tags: string[]) => void;
}) {
  const [draft, set] = useState('');
  function commit() {
    save([...new Set([...values, ...tags(draft)])]);
    set('');
  }
  return (
    <div>
      <label>
        {label}
        <input
          placeholder="输入标签后回车"
          value={draft}
          onChange={(e) => set(e.target.value)}
          onBlur={() => {
            if (draft) commit();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) commit();
          }}
        />
      </label>
      <div className="lib-row">
        {values.map((t) => (
          <button key={t} onClick={() => save(values.filter((v) => v !== t))}>
            {t} ×
          </button>
        ))}
      </div>
    </div>
  );
}
