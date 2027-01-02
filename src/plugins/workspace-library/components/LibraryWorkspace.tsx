import { ArchiveIcon, ArrowLeftIcon, CheckIcon, CopyIcon, DownloadIcon, ExternalLinkIcon, EyeIcon, FileIcon, FileTextIcon, FolderIcon, FolderKanbanIcon, FolderOpenIcon, FolderPlusIcon, HistoryIcon, ImageIcon, LayersIcon, LayoutDashboardIcon, ListChecksIcon, LockIcon, LockOpenIcon, MinusIcon, MoreHorizontalIcon, PauseIcon, PencilIcon, PlayIcon, PlusIcon, RotateCwIcon, SaveIcon, SearchIcon, SettingsIcon, ShieldIcon, SparklesIcon, SquareIcon, TagIcon, TrashIcon, TriangleAlertIcon, UndoIcon, XIcon } from '@shared/icons';
import { CommandMenu, RailToggle } from '@core/shell/WorkspaceControls';
import { FileInspectorOutlet } from '@core/file-tools/FileInspectorOutlet';
import { ExtensionToolActions } from '@core/file-tools/ExtensionToolActions';
import { WorkspaceOutlet } from '@core/shell/WorkspaceScope';
import { WorkspaceFrame } from '@core/shell/WorkspaceFrame';
import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import {
  FileBrowserThumb,
  FileBrowserView,
  type BreadcrumbSegment,
  type FileBrowserItem,
  type FileBrowserSortDir,
  type FileBrowserSortField,
} from '@core/file-browser';
import { view, zoomSize, sidebar, info as infoPanel } from '../settings';
import { projectLockView } from '../logic/lockEvidence';
import { applyArchiveHeaders, backups } from '../logic/automatic';
import { thumbnailPaths } from '../logic/archive';
import { ExtractDialog } from './ExtractDialog';
import { ThumbnailRepair } from './ThumbnailRepair';
import { TaskPanel } from '@core/shell/TaskPanel';
import { loadProjects, getParentPath, normalizePathKey } from '@core/shell/projectStore';
import { merge, type Scan } from '../logic/model';
import { archiveRequest, useArchive } from './ArchivePanel';
import { ArchiveSync, useArchiveModes } from './ArchiveSync';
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
import { Files } from './Files';
import { ProjectListCover, projectCoverUrls } from './ProjectListCover';
import './library.css';
import './library-header.css';
import './project-inspector.css';

function libraryModalGlyph(modal: string) {
  const icons = {
    '归档冲突与同步': ShieldIcon,
    '添加项目库': FolderPlusIcon, '移除项目库': TrashIcon, '任务记录': HistoryIcon,
    '进行中项目归档': ArchiveIcon, '查看缩略图并补图': ImageIcon, '文件操作': FileIcon,
    '项目操作': FolderKanbanIcon, '提取记录': HistoryIcon, 'AI 提取': SparklesIcon,
    '批量表格编辑': PencilIcon, '健康巡检': ShieldIcon, '防删锁与整库迁移': LockIcon,
  };
  const Icon = Object.hasOwn(icons, modal) ? icons[modal as keyof typeof icons] : SettingsIcon;
  return <Icon size={14} aria-hidden="true" className="lib-action-glyph" />;
}

export function LibraryWorkspace({ ctx: kernel, searchHost }: { ctx: Context; searchHost?: HTMLElement | null }) {
  const isDesktop = kernel.bridge.isTauri();
  const store = useLibrary(kernel);
  const { libs, patch, setStatus, setLibs, ready } = store;
  useEffect(() => {
    if (!ready || !isDesktop) return;
    return backups(kernel).subscribe((library, report) => {
      if (report?.archives && Object.keys(report.archives).length) {
        setLibs(current => applyArchiveHeaders(current, library, report.archives));
      }
    });
  }, [ready, isDesktop, kernel, setLibs]);
  const tools = useToolsManager(kernel, setStatus);
  const modes = useArchiveModes(kernel, libs);
  const [syncBusy, setSyncBusy] = useState(false);
  const archive = useArchive(kernel, store, tools.open, modes.forProject);
  const busy = store.busy || archive.running || syncBusy;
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
    [sortBy, setSortBy] = useState<FileBrowserSortField>('name'),
    [sortDir, setSortDir] = useState<FileBrowserSortDir>('asc'),
    [viewMode, setViewMode] = view.useValue(),
    [zoom, setZoom] = zoomSize.useValue();
  const [projectQuery, setProjectQuery] = useState('');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [searchScope, setSearchScope] = useState<'projects' | 'files'>('projects');
  const [multi, setMulti] = useState(false),
    [batch, setBatch] = useState<string[]>([]),
    [input, setInput] = useState(''),
    [modal, setModal] = useState(''),
    [path, setPath] = useState(''),
    [name, setName] = useState(''),
    [inspectorTab, setInspectorTab] = useState<'file' | 'project'>('project'),
    [left, setLeft] = sidebar.useValue(),
    [right, setRight] = infoPanel.useValue();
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
      (await kernel.bridge.invoke(IPC_COMMANDS.LIBRARY_SCAN, {
        path: root,
        root: false,
      })) as Scan,
      existing,
    );
    store.put({ ...lib, projects: [...lib.projects.filter((v) => v !== existing), item] });
    switchLibrary(lib.path);
    choose(item, true);
    setModal('');
    archive.fromCanvas(item);
  }
  const browser = useRef<HTMLInputElement>(null);
  const fileSelection = useRef<(() => string[]) | null>(null);
  const taskSelection = useRef<(() => readonly FileBrowserItem[] | null) | null>(null);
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
            (selectedTags.length === 0 || selectedTags.every((t) => allTags(item).includes(t))) &&
            (!expression || matches(item, expression)),
        )
        .sort((a, b) => collator.compare(a.name, b.name)),
    [current, projects, expression, changed, selectedTags],
  );
  const crossLibraryFileItems = useMemo<FileBrowserItem[]>(() => {
    if (searchScope !== 'files') return [];
    const q = query.trim().toLowerCase();
    const out: FileBrowserItem[] = [];
    for (const proj of current?.projects ?? projects) {
      if (selectedTags.length > 0 && !selectedTags.every((t) => allTags(proj).includes(t))) {
        continue;
      }
      for (const entry of proj.files) {
        if (q && !entry.relPath.toLowerCase().includes(q) && !proj.name.toLowerCase().includes(q)) {
          continue;
        }
        out.push({
          id: `${proj.path}::${entry.relPath}`,
          name: leaf(entry.relPath),
          path: join(proj.path, entry.relPath),
          relPath: entry.relPath,
          isDir: false,
          size: entry.size,
          mtimeMs: entry.mtimeMs,
          ext: leaf(entry.relPath).match(/\.([^.]+)$/)?.[1]?.toLowerCase() ?? '',
          category: mediaCategoryOf(entry.relPath),
          badge: entry.offline ? `${proj.name} · 归档` : proj.name,
          badgeTone: entry.offline ? 'muted' : 'accent',
          offline: entry.offline,
          cachedThumbUrls: thumbnailPaths(proj.path, entry).map((rel) =>
            kernel.bridge.toAssetUrl(join(proj.path, rel)),
          ),
          raw: { project: proj, entry },
        });
        if (out.length >= 400) return out;
      }
    }
    return out;
  }, [searchScope, query, current, projects, selectedTags, kernel.bridge]);
  const projectBrowserItems = useMemo<FileBrowserItem[]>(
    () =>
      visible.map((item) => {
        return {
          id: item.path,
          name: item.name,
          path: item.path,
          isDir: true,
          size: total(item.files),
          mtimeMs: item.scanned,
          ext: '',
          category: 'folder',
          itemCount: item.files.length,
          tags: allTags(item),
          cachedThumbUrls: projectCoverUrls(item, kernel.bridge),
          raw: item,
        };
      }),
    [kernel.bridge, visible],
  );
  const projectSelectedIds = multi ? new Set(batch) : p ? new Set([p.path]) : new Set<string>();
  const libraryBreadcrumbs = (() => {
    const segs: BreadcrumbSegment[] = [{ label: '全部项目', path: '' }];
    if (current) {
      segs.push({ label: current.name, path: current.path });
    }
    return segs;
  })();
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
    setInspectorTab('project');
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
    setSelectedTags([]);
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
  async function workingFile(project: Project, entry: Entry, action: 'autoPreview' | 'autoEdit') {
    const result = await kernel.bridge.invoke(IPC_COMMANDS.LIBRARY_ARCHIVE, {
      action, path: project.path, rel: entry.relPath,
    }) as {path:string} | null;
    return result?.path;
  }
  async function editLocal(project: Project, entry: Entry) {
    setStatus('正在准备本地编辑文件…');
    const file = await workingFile(project, entry, 'autoEdit');
    if (!file) throw Error('未找到本地编辑文件');
    setStatus('本地编辑 · 请保存回此工作文件，保存稳定后将自动更新原归档');
    os(file, true);
  }
  async function resolveFile(project: Project, entry: Entry) {
    if (modes.forProject(project) === 'auto') {
      const file = await workingFile(project, entry, 'autoPreview');
      if (file) return file;
    }
    if (!entry.offline) return join(project.path, entry.relPath);
    setStatus('正在从归档读取 ' + entry.relPath);
    const result = await archiveRequest(kernel, 'preview', project, entry);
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
      ? ((await kernel.bridge
          .invoke(IPC_COMMANDS.LIBRARY_ARCHIVE, {
            action: 'snippet',
            path: getParentPath(sourcePath),
            rel: leaf(sourcePath),
          })
          .catch(() => null)) as string | null)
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
    <div className="lib-project-inspector">
      <section className="lib-inspector-card lib-inspector-overview" aria-label="项目概览">
        <div className="lib-inspector-heading">
          <span><FolderKanbanIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 项目概览</span>
        </div>
        <h3>{p.name}</h3>
        <div className="lib-inspector-metrics">
          <div><small>{p.catalogIntegrity ? '当前可见文件' : '文件数量'}</small><b>{p.files.length} 项</b></div>
          <div><small>{p.catalogIntegrity ? '可见文件容量' : '文件总容量'}</small><b>{size(total(p.files))}</b></div>
        </div>
        <small>{new Date(p.scanned).toLocaleString()} 更新</small>
        <div className="lib-inspector-path">
          <small>项目路径</small>
          <small className="lib-project-path" title={p.path}><MiddleEllipsis text={p.path} /></small>
        </div>
        <div className="lib-inspector-actions">
        <button onClick={() => copy(p.path)}><CopyIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 复制路径</button>
        {!p.path.startsWith('web://') && (
          <>
            <button onClick={() => kernel.emit('nav:open-browse', { path: p.path, newTab: true })}>
              <FolderOpenIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 在浏览中打开
            </button>
            <button onClick={() => kernel.emit('nav:open-project', { path: p.path })}>
              <LayoutDashboardIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 在画布打开
            </button>
            <button onClick={() => os(p.path)}><ExternalLinkIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 资源管理器</button>
          </>
        )}
        </div>
      </section>
      {p.archive &&
        ((p.delta?.added.length ?? 0) > 0 ||
          (p.delta?.modified.length ?? 0) > 0 ||
          (p.markedRemove?.length ?? 0) > 0) && (
          <section className="lib-inspector-card" aria-label="待提交变更">
            <div className="lib-inspector-heading"><span><SaveIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 待提交变更</span></div>
            <small>
              暂存变更：+{p.delta?.added.length ?? 0} 新增 · ~{p.delta?.modified.length ?? 0} 修改 ·
              -{p.markedRemove?.length ?? 0} 待移除
            </small>
            <div className="lib-inspector-actions">{archive.button('append', [p])}</div>
          </section>
        )}
      {isDesktop && archive.panel(p)}
      <section className="lib-inspector-card" aria-label="索引与缩略图">
        <div className="lib-inspector-heading"><span><ImageIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 索引与缩略图</span></div>
        {p.checked && <p className="lib-warn">{p.checked}</p>}
        <div className="lib-inspector-actions">
        {(!isDesktop || !p.archive) && (
          <button
            disabled={busy}
            title="对比磁盘文件与本地索引，不改动磁盘"
            onClick={() => void store.update([p], true)}
          >
            <SearchIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 检测变更
          </button>
        )}
        <button
          disabled={busy}
          title="重新扫描目录并更新显示索引；不会重建磁盘上的归档清单"
          onClick={() => void store.update([p], false)}
        >
          <RotateCwIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 增量更新
        </button>
        {isDesktop && (
          <button disabled={busy} onClick={() => setModal('查看缩略图并补图')}>
            <ImageIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 查看缩略图并补图
          </button>
        )}
        </div>
      </section>
      <details className="lib-info-section lib-inspector-card">
        <summary><FileTextIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 项目资料与标签</summary>
        <div className="lib-info-content">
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
        </div>
      </details>
      <details className="lib-info-section lib-inspector-card">
        <summary><SparklesIcon size={14} aria-hidden="true" className="lib-action-glyph" /> AI 提取与记录</summary>
        <div className="lib-info-content">
          {p.ai && (
            <section>
              <h4>AI · {p.ai.projectType}</h4>
              <p>{p.ai.summary}</p>
              <small>{p.ai.tags.join(' / ')}</small>
            </section>
          )}
          <div className="lib-inspector-actions">
            <button disabled={busy} onClick={() => ai([p])}>
              <SparklesIcon size={14} aria-hidden="true" className="lib-action-glyph" /> AI 提取
            </button>
            {p.trace && <button onClick={() => setModal('提取记录')}><HistoryIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 提取记录</button>}
            {(p.ai || p.trace) && (
              <button onClick={() => save({ ai: undefined, trace: undefined })}><TrashIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 清空 AI</button>
            )}
          </div>
        </div>
      </details>
    </div>
  );
  const fileInfo = p && f && (
    <>
      <div className="lib-file-preview-box">
        <FileBrowserThumb
          ctx={kernel}
          bridge={kernel.bridge}
          item={{
            isDir: false,
            name: leaf(f.relPath),
            path: join(p.path, f.relPath),
            ext: leaf(f.relPath).match(/\.([^.]+)$/)?.[1]?.toLowerCase() ?? '',
            category: mediaCategoryOf(f.relPath),
            mtimeMs: f.mtimeMs,
            offline: f.offline,
            cachedThumbUrls: thumbnailPaths(p.path, f).map((rel) =>
              kernel.bridge.toAssetUrl(join(p.path, rel)),
            ),
            blob: f.blob,
          }}
          className="lib-file-preview-thumb"
        />
      </div>
      <h3>
        <MiddleEllipsis text={leaf(f.relPath)} title={f.relPath} />
      </h3>
      <small className="lib-project-path" title={f.relPath}>
        <MiddleEllipsis text={f.relPath} /> · {size(f.size)}
        {f.offline ? ' · 归档离线' : ''}
      </small>
      <div className="lib-file-primary-actions">
        <button type="button" className="primary" onClick={() => preview(f)}>
          <EyeIcon size={14} aria-hidden="true" className="lib-action-glyph" /> Quick Look 预览
        </button>
        {modes.forProject(p) === 'auto' ? (
          <button type="button" className="primary" disabled={busy || !!p.catalogIntegrity} onClick={() => void editLocal(p, f).catch(fail)}>
            <PencilIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 本地编辑
          </button>
        ) : f.offline ? (
          archive.button('extract', [p], f)
        ) : !f.blob ? (
          <button
            type="button"
            onClick={() =>
              void resolveFile(p, f)
                .then((resolved) => os(resolved, true))
                .catch(fail)
            }
          >
            <ExternalLinkIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 默认程序打开
          </button>
        ) : null}
        <CommandMenu label="更多操作" icon={<MoreHorizontalIcon size={14} aria-hidden="true" />} align="end">
          {!f.offline && !f.blob && kernel.bridge.isTauri() && <ExtensionToolActions ui={kernel.ui} variant="buttons" items={[{
            id: f.relPath, name: leaf(f.relPath), path: join(p.path, f.relPath),
            isDir: false, size: f.size, mtimeMs: f.mtimeMs, ext: leaf(f.relPath).split('.').pop() || '', category: mediaCategoryOf(f.relPath),
          }]} />}
          {f.offline && !f.blob && modes.forProject(p) !== 'auto' && (
            <button
              type="button"
              onClick={() =>
                void resolveFile(p, f)
                  .then((resolved) => os(resolved, true))
                  .catch(fail)
              }
            >
              <ExternalLinkIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 默认程序打开
            </button>
          )}
          {!f.blob && (
            <button
              type="button"
              onClick={() => os(join(p.path, f.offline ? (archive.volume(p) ?? '') : f.relPath))}
            >
              <FolderOpenIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 定位文件
            </button>
          )}
          {f.offline && archive.button('save', [p], f)}
          {f.offline && archive.button('thumb', [p], f)}
          <button type="button" onClick={() => copy(f.relPath)}>
            <CopyIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 复制相对路径
          </button>
          <button type="button" onClick={() => copy(join(p.path, f.relPath))}>
            <CopyIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 复制完整路径
          </button>
          <button
            type="button"
            onClick={() => {
              save({ cover: f.relPath, manualCover: true });
              setStatus('已设置封面');
            }}
          >
            <ImageIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 设为项目封面
          </button>
          {p.archive && !f.offline && p.delta?.modified.some((m) => m.relPath === f.relPath) && (
            <button
              type="button"
              className="danger"
              disabled={busy || !!archive.actionBlockReason(p, 'discardLocal')}
              title={archive.actionBlockReason(p, 'discardLocal')}
              onClick={() => archive.discardLocal(p, f)}
            >
              <UndoIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 放弃本地修改并恢复归档版
            </button>
          )}
          {p.archive && !p.delta?.added.some((a) => a.relPath === f.relPath) && (
            <button
              type="button"
              className="danger"
              disabled={busy || !!p.catalogIntegrity}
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
              {p.markedRemove?.includes(f.relPath) ? <UndoIcon size={14} aria-hidden="true" className="lib-action-glyph" /> : <MinusIcon size={14} aria-hidden="true" className="lib-action-glyph" />} {p.markedRemove?.includes(f.relPath) ? '取消下版移除标记' : '标记下版移除'}
            </button>
          )}
        </CommandMenu>
      </div>
      {!f.offline && !f.blob && <FileInspectorOutlet ctx={kernel} path={join(p.path, f.relPath)} revision={f.mtimeMs} />}
      <TagField
        key={p.path + f.relPath}
        label="文件标签"
        values={Object.hasOwn(p.fileTags, f.relPath) ? p.fileTags[f.relPath] : []}
        save={(v) => save({ fileTags: { ...p.fileTags, [f.relPath]: v } })}
      />
    </>
  );
  return (
    <Host.Provider value={kernel}>
      <div
        className="fl-library"
        onKeyDownCapture={(e) => {
          if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'f' ||
            e.defaultPrevented || (e.target as HTMLElement).closest('[role="dialog"], dialog')) return;
          const input = searchHost?.querySelector<HTMLInputElement>('input[data-testid="library-title-search"]')
            ?? e.currentTarget.querySelector<HTMLInputElement>('main input[type="search"]');
          if (input) { e.preventDefault(); e.stopPropagation(); input.focus(); input.select(); }
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.defaultPrevented) return;
          if (e.key === 'Escape') {
            if (syncBusy) return;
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
        <WorkspaceFrame
          layout="catalog"
          getSelectedPaths={() => {
            // A selected project card is not a file selection. Never recursively import its root.
            return detail ? fileSelection.current?.() ?? [] : [];
          }}

          toolbar={
            <>
              <div className="fl-lib-cmd-group">
                <RailToggle
                  className="fl-btn"
                  side="left"
                  label="项目库导航"
                  open={left}
                  onToggle={() => setLeft(!left)}
                />
                {detail && p ? (
                  <>
                    <button type="button" className="fl-btn" onClick={() => choose()}>
                      <ArrowLeftIcon size={14} /> 返回项目卡片
                    </button>
                    <small className="lib-file-count">
                      {p.catalogIntegrity ? '当前可见 ' : ''}{p.files.length} 个文件
                      {p.archive ? (
                        <span className="lib-archive-pill">
                          <ArchiveIcon size={11} /> 已归档
                        </span>
                      ) : null}
                    </small>
                  </>
                ) : (
                  <>
                    <strong>{current?.name ?? '全部项目'}</strong>
                    <small>{visible.length} 个项目</small>
                  </>
                )}
                <span className="fl-lib-toolbar-separator" aria-hidden="true" />
                {isDesktop && (
                  <CommandMenu label="库管理" icon={<ArchiveIcon size={14} aria-hidden="true" />} align="start">
                    <button
                      disabled={busy}
                      onClick={() => {
                        setActiveProjects(loadProjects());
                        setModal('进行中项目归档');
                      }}
                    >
                      <ArchiveIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 进行中项目归档
                    </button>
                    <button onClick={() => void archive.status()}><SettingsIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 归档策略</button>
                    <button disabled={busy || !libs.some(l => !l.web)} onClick={() => setModal('归档冲突与同步')}>
                      <ShieldIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 归档冲突与同步
                    </button>
                    <button
                      disabled={busy || !libs.some((l) => !l.web)}
                      onClick={() => setModal('防删锁与整库迁移')}
                    >
                      <ShieldIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 防删锁与迁移
                    </button>
                    <button onClick={() => void tools.open()}><SettingsIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 工具管理</button>
                  </CommandMenu>
                )}
                <button type="button" className="fl-btn" onClick={() => setModal('任务记录')}>
                  <HistoryIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 任务记录
                </button>
              </div>
            </>
          }
          toolbarEnd={
            <RailToggle
              className="fl-btn"
              side="right"
              label="项目信息"
              open={right}
              onToggle={() => setRight(!right)}
            />
          }
          left={
            left && {
              label: '调整项目库导航宽度',
              content: (
                <aside className="lib-left" aria-label="项目库导航">
                  <div className="lib-row">
                    <strong><FolderKanbanIcon size={14} aria-hidden="true" className="lib-action-glyph" /> {detail ? '项目列表' : '项目库'}</strong>
                    <button aria-label="添加项目库" disabled={busy || !store.ready} onClick={add}>
                      <PlusIcon size={14} />
                    </button>
                  </div>
                  {detail && p ? (
                    <>
                      <input
                        type="search"
                        placeholder="筛选项目名 / 标签…"
                        value={projectQuery}
                        onChange={(e) => setProjectQuery(e.target.value)}
                      />
                      {(() => {
                        const groups = new Map<string, Project[]>();
                        for (const item of detailProjects) {
                          const yearMatch = item.name.match(/^(20\d{2})\d{4}/);
                          const bucket = yearMatch ? yearMatch[1]! : '其他';
                          const list = groups.get(bucket) ?? [];
                          list.push(item);
                          groups.set(bucket, list);
                        }
                        const showYearHeaders = groups.size > 1 || (groups.size === 1 && !groups.has('其他'));
                        return [...groups.entries()].map(([year, list]) => (
                          <div key={year} className="lib-year-group">
                            {showYearHeaders && (
                              <div className="lib-year-group-label">
                                <span>{year}</span>
                                <small>{list.length}</small>
                              </div>
                            )}
                            {list.map((item) => {
                              const lockView = item.archive ? projectLockView(item.archiveInfo) : null;
                              const datePrefix = item.name.match(/^(20\d{2})(\d{2})(\d{2})\s*(.+)$/);
                              const displayTitle = datePrefix ? datePrefix[4]! : item.name;
                              const shortDate = datePrefix ? `${datePrefix[2]}/${datePrefix[3]}` : null;
                              return (
                                <button
                                  className="lib-link lib-project-list-row"
                                  key={item.path}
                                  title={item.name}
                                  aria-pressed={item === p}
                                  onClick={() => choose(item, true)}
                                >
                                  <ProjectListCover ctx={kernel} project={item} />
                                  <span className="lib-project-list-text">
                                    {shortDate && <span className="lib-proj-date">{shortDate}</span>}
                                    <MiddleEllipsis text={displayTitle} title={item.name} />
                                    <span className="lib-proj-meta-end">
                                      {item.checked ? (
                                        <span className="lib-proj-status-icon is-warn" title={item.checked}>
                                          <TriangleAlertIcon size={11} />
                                        </span>
                                      ) : lockView === 'locked' ? (
                                        <span className="lib-proj-status-icon is-locked" title="已归档锁定">
                                          <LockIcon size={11} />
                                        </span>
                                      ) : item.archive ? (
                                        <span className="lib-proj-status-icon" title="已归档">
                                          <ArchiveIcon size={11} />
                                        </span>
                                      ) : null}
                                      <small>{item.files.length}</small>
                                    </span>
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        ));
                      })()}
                    </>
                  ) : (
                    <>
                      <button
                        className="lib-link"
                        aria-pressed={!library}
                        onClick={() => switchLibrary('')}
                      >
                        <FolderKanbanIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 全部项目 <small>{projects.length}</small>
                      </button>
                      {libs.map((l) => (
                        <div key={l.path} className="lib-row lib-root">
                          <button
                            className="lib-link"
                            title={l.path}
                            aria-pressed={library === l.path}
                            onClick={() => switchLibrary(l.path)}
                          >
                            <FolderIcon size={14} aria-hidden="true" className="lib-action-glyph" /> {l.name} · {l.projects.length}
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
                            <RotateCwIcon size={14} />
                          </button>
                          <button
                            title="移除索引"
                            disabled={busy}
                            onClick={() => {
                              switchLibrary(l.path);
                              setModal('移除项目库');
                            }}
                          >
                            <XIcon size={14} />
                          </button>
                        </div>
                      ))}
                      <hr />
                      <small>常用标签</small>
                      <div className="lib-row">
                        {[...new Set((current?.projects ?? projects).flatMap(allTags))].map((t) => {
                          const active = selectedTags.includes(t);
                          return (
                            <button
                              key={t}
                              aria-pressed={active}
                              onClick={() =>
                                setSelectedTags((prev) =>
                                  active ? prev.filter((item) => item !== t) : [...prev, t],
                                )
                              }
                            >
                              <TagIcon size={14} aria-hidden="true" className="lib-action-glyph" /> {t}
                            </button>
                          );
                        })}
                      </div>
                    </>
                  )}
                  <WorkspaceOutlet region="left" />
                </aside>
              ),
            }
          }
          center={
            <>
              {detail && p ? (
                <Files
                  key={p.path}
                  fileSelection={fileSelection}
                  taskSelection={taskSelection}
                  p={p}
                  searchHost={searchHost}
                  selected={f}
                  select={(v) => {
                    setFile(v);
                    setInspectorTab(v ? 'file' : 'project');
                  }}
                  save={save}
                  action={preview}
                  report={setStatus}
                  checkoutBlockReason={archive.actionBlockReason(p, 'extractFolder')}
                  onCheckoutFolder={(folderRel) => archive.checkoutFolder(p, folderRel)}
                  back={() => choose()}
                />
              ) : (
                <FileBrowserView
                  items={searchScope === 'files' ? crossLibraryFileItems : projectBrowserItems}
                  middleFileNames={false}
                  ctx={kernel}
                  bridge={kernel.bridge}
                  toolbarInAddressBar
                  searchHost={searchHost}
                  searchTestId="library-title-search"
                  searchScopeLabel={searchScope === 'files' ? '全库文件' : '项目'}
                  navigation={{
                    currentPath: current?.path ?? '',
                    breadcrumbs: libraryBreadcrumbs,
                    canGoBack: Boolean(current),
                    canGoForward: false,
                    canGoUp: Boolean(current),
                    editable: false,
                    placeholder: '全部项目',
                    onGoBack: () => switchLibrary(''),
                    onGoForward: () => {},
                    onGoUp: () => switchLibrary(''),
                    onRefresh: current ? () => {
                      if (current.web) {
                        setName(current.name);
                        browser.current?.click();
                      } else {
                        void scan(current.path, current.name);
                        }
                    } : undefined,
                    onNavigate: (target) => switchLibrary(target),
                    onCopyPath: copy,
                  }}
                  viewMode={viewMode}
                  onViewModeChange={setViewMode}
                  availableViews={['details', 'grid', 'masonry', 'justified', 'list']}
                  sortBy={sortBy}
                  onSortByChange={setSortBy}
                  sortDir={sortDir}
                  onSortDirChange={setSortDir}
                  availableGroups={['none']}
                  disableInternalQueryFilter={true}
                  query={query}
                  onQueryChange={setQuery}
                  searchPlaceholder="筛选项目或文件…"
                  zoom={zoom}
                  onZoomChange={setZoom}
                  selectedIds={projectSelectedIds}
                  onItemClick={(browserItem) => {
                    if (searchScope === 'files') {
                      const pair = browserItem.raw as { project: Project; entry: Entry } | undefined;
                      if (pair) {
                        choose(pair.project, true);
                        setFile(pair.entry);
                        setInspectorTab('file');
                      }
                      return;
                    }
                    const item = browserItem.raw as Project | undefined;
                    if (!item) return;
                    if (multi) {
                      setBatch((prev) =>
                        prev.includes(item.path)
                          ? prev.filter((id) => id !== item.path)
                          : [...prev, item.path],
                      );
                    } else {
                      choose(item, true);
                    }
                  }}
                  onOpenFolder={(browserItem) => {
                    const item = browserItem.raw as Project | undefined;
                    if (item && !multi) choose(item, true);
                  }}
                  onItemContextMenu={(browserItem) => {
                    if (searchScope === 'files') {
                      const pair = browserItem.raw as { project: Project; entry: Entry } | undefined;
                      if (pair) { choose(pair.project, true); setFile(pair.entry); setInspectorTab('file'); }
                      return;
                    }
                    const item = browserItem.raw as Project | undefined;
                    if (!item) return;
                    choose(item);
                    setModal('项目操作');
                  }}
                  toolbarTrailingSlot={
                    <>
                      <button
                        type="button"
                        className="fl-lib-address-action"
                        aria-label={searchScope === 'files' ? '搜全库文件' : '搜项目'}
                        title={searchScope === 'files' ? '搜索范围：全库文件，点击切换至项目' : '搜索范围：项目，点击切换至全库文件'}
                        aria-pressed={searchScope === 'files'}
                        onClick={() =>
                          setSearchScope((prev) => (prev === 'projects' ? 'files' : 'projects'))
                        }
                      >
                        {searchScope === 'files' ? <FileTextIcon size={15} /> : <FolderKanbanIcon size={15} />}
                      </button>
                      <CommandMenu popover name={['筛选项目', changed ? '仅变更' : '', ...selectedTags].filter(Boolean).join('，')}
                        label={<span className="fl-lib-toolbar-icon"><LayersIcon size={15} />{(changed || selectedTags.length > 0) && <i aria-hidden="true" />}</span>}>
                        <button type="button" aria-pressed={changed} onClick={() => setChanged(!changed)}><SearchIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 仅变更</button>
                        {(selectedTags.length > 0 || query || changed) && (
                          <button type="button" onClick={() => { setSelectedTags([]); setQuery(''); setChanged(false); }}>
                            <XIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 清空筛选 {selectedTags.join('·')}
                          </button>
                        )}
                      </CommandMenu>
                      <button type="button" className="fl-lib-address-action" aria-label="多选" title="多选项目"
                        aria-pressed={multi} onClick={() => { setMulti(!multi); setBatch([]); }}>
                        <CheckIcon size={15} />
                      </button>
                      <CommandMenu popover name="整理与维护" label={<SettingsIcon size={15} />} align="end">
                        <button type="button" disabled={busy || !aiTargets.length} onClick={() => ai(aiTargets)}>
                          <SparklesIcon size={14} aria-hidden="true" className="lib-action-glyph" /> {multi ? '批量 AI 提取' : 'AI 提取未整理项目'}
                        </button>
                        <button type="button" disabled={visible.length === 0} onClick={() => setModal('批量表格编辑')}>
                          <PencilIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 批量表格编辑
                        </button>
                        <button type="button" disabled={projects.length === 0} onClick={() => setModal('健康巡检')}>
                          <ShieldIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 健康巡检
                        </button>
                      </CommandMenu>
                    </>
                  }
                  subHeaderSlot={
                    multi ? (
                      <div className="lib-row">
                        <button type="button" onClick={() => setBatch(visible.map((v) => v.path))}>
                          <ListChecksIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 全选结果
                        </button>
                        <button type="button" onClick={() => setBatch([])}>
                          <XIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 清空 {batch.length}
                        </button>
                        <input
                          placeholder="标签，用逗号分隔"
                          value={input}
                          onChange={(e) => setInput(e.target.value)}
                        />
                        {isDesktop && (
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
                          type="button"
                          disabled={busy || !targets.length}
                          onClick={() => void store.update(targets, true)}
                        >
                          <SearchIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 批量检测变更
                        </button>
                        <button type="button" onClick={() => editTags(false)}>
                          <PlusIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 添加标签
                        </button>
                        <button type="button" onClick={() => editTags(true)}>
                          <MinusIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 移除标签
                        </button>
                        <button
                          type="button"
                          disabled={busy || !batch.length}
                          onClick={() => void store.update(targets, false)}
                        >
                          <RotateCwIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 批量更新
                        </button>
                      </div>
                    ) : error ? (
                      <small className="fl-fb-query-error">{error.message}</small>
                    ) : undefined
                  }
                  renderItemMeta={(browserItem) => {
                    if (searchScope === 'files') {
                      const pair = browserItem.raw as { project: Project; entry: Entry } | undefined;
                      return pair ? <span className="fl-fb-card-sub">{pair.project.name} · {size(pair.entry.size)}</span> : null;
                    }
                    const item = browserItem.raw as Project | undefined;
                    if (!item) return null;
                    return (
                      <>
                        <span className="fl-fb-card-sub">
                          {item.catalogIntegrity ? '当前可见 ' : ''}{item.files.length} 个文件 · {size(total(item.files))}
                          {item.ai ? ' · AI' : ''}
                          {item.archive
                            ? {
                                locked: <> · <LockIcon size={12} /> 已归档锁定</>,
                                unlocked: ' · 已归档',
                                partial: ' · 已归档 · 部分锁定',
                                unknown: ' · 已归档 · 锁状态待核验',
                                unsupported: ' · 已归档 · 不支持防删锁',
                              }[projectLockView(item.archiveInfo)]
                            : ''}
                        </span>
                        {item.checked ? (
                          <span className="fl-fb-card-sub lib-warn">{item.checked}</span>
                        ) : null}
                        {[item.projectType || item.ai?.projectType, ...allTags(item)].filter(
                          Boolean,
                        ).length > 0 ? (
                          <span className="fl-fb-card-sub">
                            {[item.projectType || item.ai?.projectType, ...allTags(item)]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        ) : null}
                      </>
                    );
                  }}
                  emptyTitle={libs.length ? '没有符合条件的项目' : '添加第一个项目库'}
                  emptyDescription={
                    libs.length
                      ? '调整搜索或扫描库目录以检查变更。'
                      : '选择一个根目录，每个一级子文件夹会成为一个项目。'
                  }
                  emptyActionSlot={
                    <button
                      type="button"
                      className="primary"
                      disabled={busy || !store.ready}
                      onClick={add}
                    >
                      <PlusIcon size={14} /> 添加项目库并扫描
                    </button>
                  }
                  resetKey={current?.path ?? '__all__'}
                  showStatusBar={true}
                />
              )}
            </>
          }
          right={
            right && {
              label: '调整项目信息宽度',
              content: (
                <aside className="lib-right" aria-label="项目信息">
                  {fileInfo ? (
                    <div className="lib-right-tabs" role="tablist" aria-label="检查器分页">
                      <button
                        type="button"
                        role="tab"
                        aria-selected={inspectorTab === 'file'}
                        className={inspectorTab === 'file' ? 'lib-right-tab is-active' : 'lib-right-tab'}
                        onClick={() => setInspectorTab('file')}
                      >
                        <FileIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 当前文件
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={inspectorTab === 'project'}
                        className={inspectorTab === 'project' ? 'lib-right-tab is-active' : 'lib-right-tab'}
                        onClick={() => setInspectorTab('project')}
                      >
                        <ArchiveIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 项目与归档
                      </button>
                    </div>
                  ) : (
                    <strong className="lib-right-heading">项目信息</strong>
                  )}
                  {fileInfo && inspectorTab === 'file' ? (
                    fileInfo
                  ) : (
                    info ?? (
                      <>
                        <h2 className="lib-right-summary-title">{current?.name ?? '全部项目'}</h2>
                        <p>
                          {current ? 1 : libs.length} 个项目库 · {visible.length} 个项目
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
                              <TriangleAlertIcon size={14} aria-hidden="true" className="lib-action-glyph" /> {v.name}
                              <br />
                              <small>{v.checked}</small>
                            </button>
                          ))}
                        <small>
                          {visible.length === 0
                            ? '点击左侧「+」或中央按钮添加第一个项目库。'
                            : '点击卡片浏览项目文件，右键编辑项目信息。'}
                        </small>
                      </>
                    )
                  )}
                  <WorkspaceOutlet region="right" />
                </aside>
              ),
            }
          }
          status={
            <>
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
                        <button onClick={store.pause}>{store.paused ? <PlayIcon size={14} aria-hidden="true" className="lib-action-glyph" /> : <PauseIcon size={14} aria-hidden="true" className="lib-action-glyph" />} {store.paused ? '继续' : '暂停'}</button>
                        <button onClick={store.stop}><SquareIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 停止</button>
                      </>
                    )}
                  </>
                }
              />
            </>
          }
          dialogs={
            <>
              {modal && (
                <div
                  className="lib-overlay"
                  onMouseDown={(e) => {
                    if (!syncBusy && e.target === e.currentTarget) setModal('');
                  }}
                >
                  <div role="dialog" aria-label={modal}>
                    <div className="lib-row">
                      <strong>{libraryModalGlyph(modal)} {modal}</strong>
                      <button disabled={syncBusy} onClick={() => setModal('')}><XIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 关闭</button>
                    </div>
                    {modal === '归档冲突与同步' && (
                      <ArchiveSync ctx={kernel} store={store} modes={modes} busy={syncBusy} setBusy={setSyncBusy}
                        initial={current && !current.web ? current.path : libs.find(l => !l.web && p && l.projects.includes(p))?.path} />
                    )}
                    {modal === '添加项目库' && (
                      <>
                        <label>
                          库名称（可选）
                          <input value={name} onChange={(e) => setName(e.target.value)} />
                        </label>
                        {isDesktop ? (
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
                                <FolderOpenIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 选择文件夹
                              </button>
                              <button
                                className="primary"
                                disabled={!path.trim()}
                                onClick={() => void scan(path.trim(), name.trim())}
                              >
                                <FolderPlusIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 添加并扫描
                              </button>
                            </div>
                          </>
                        ) : (
                          <>
                            <p>浏览器将保存文件副本。重新选择同名目录会更新索引。</p>
                            <button onClick={() => browser.current?.click()}><FolderOpenIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 选择文件夹</button>
                          </>
                        )}
                      </>
                    )}
                    {modal === '移除项目库' && (
                      <>
                        <p>仅移除「{current?.name}」的索引和本地标注，保留磁盘文件。</p>
                        {current && modes.modes[current.path] === 'auto' && <p>移除后停止自动更新，保留本地工作文件和原归档。</p>}
                        <button
                          onClick={() => {
                            if (current) backups(kernel).configure(current.path);
                            store.setLibs(libs.filter((l) => l !== current));
                            switchLibrary('');
                            setModal('');
                          }}
                        >
                          <TrashIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 确认移除
                        </button>
                      </>
                    )}
                    {modal === '任务记录' && <TaskPanel tasks={kernel.tasks} getSelectedItems={() => detail ? taskSelection.current?.() ?? null : null} />}
                    {modal === '进行中项目归档' && (
                      <>
                        {!activeProjects.length && <p>尚无进行中的画布项目</p>}
                        {activeProjects.map((item) => (
                          <button
                            key={item.id}
                            onClick={() => void queueProject(item.rootPath).catch(fail)}
                          >
                            <FolderKanbanIcon size={14} aria-hidden="true" className="lib-action-glyph" /> {item.name}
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
                    {modal === '批量表格编辑' && (
                      <div className="lib-batch-table-wrap">
                        <table className="lib-batch-table">
                          <thead>
                            <tr>
                              <th>项目名</th>
                              <th>项目类型</th>
                              <th>简介</th>
                              <th>标签（逗号分隔）</th>
                            </tr>
                          </thead>
                          <tbody>
                            {visible.map((item) => (
                              <tr key={item.path}>
                                <td>{item.name}</td>
                                <td>
                                  <input
                                    aria-label={`${item.name} 项目类型`}
                                    value={item.projectType}
                                    onChange={(e) => patch([item], () => ({ projectType: e.target.value }))}
                                  />
                                </td>
                                <td>
                                  <input
                                    aria-label={`${item.name} 简介`}
                                    value={item.summary}
                                    onChange={(e) => patch([item], () => ({ summary: e.target.value }))}
                                  />
                                </td>
                                <td>
                                  <input
                                    aria-label={`${item.name} 标签`}
                                    value={item.tags.join(', ')}
                                    onChange={(e) => patch([item], () => ({ tags: tags(e.target.value) }))}
                                  />
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    {modal === '健康巡检' && (() => {
                      const archived = projects.filter((item) => item.archive);
                      const unarchived = projects.length - archived.length;
                      const changedCount = projects.filter((item) => item.checked).length;
                      const lockedCount = archived.filter((item) => projectLockView(item.archiveInfo) === 'locked').length;
                      const warnLockCount = archived.filter((item) =>
                        ['partial', 'unknown', 'unsupported'].includes(projectLockView(item.archiveInfo)),
                      ).length;
                      const staleMs = 90 * 24 * 60 * 60 * 1000;
                      const staleCount = archived.filter(
                        (item) => !item.archiveInfo?.verifiedAt || Date.now() - item.archiveInfo.verifiedAt > staleMs,
                      ).length;
                      return (
                        <div>
                          <dl className="fl-bw-preview-meta" style={{ marginBottom: 12 }}>
                            <dt>总项目数</dt>
                            <dd>{projects.length}</dd>
                            <dt>已归档 / 未归档</dt>
                            <dd>{archived.length} / {unarchived}</dd>
                            <dt>本地有变更</dt>
                            <dd>{changedCount}</dd>
                            <dt>已上锁</dt>
                            <dd>{lockedCount}</dd>
                            <dt>锁异常 / 待核验</dt>
                            <dd>{warnLockCount}</dd>
                            <dt>超 90 天未校验</dt>
                            <dd>{staleCount}</dd>
                          </dl>
                          <div className="lib-row">
                            <button
                              type="button"
                              className="primary"
                              disabled={busy || projects.length === 0}
                              onClick={() => {
                                setModal('');
                                void store.update(projects, true);
                              }}
                            >
                              <SearchIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 批量检测全部变更
                            </button>
                          </div>
                        </div>
                      );
                    })()}
                    {modal === '防删锁与整库迁移' && (
                      <>
                        <p>
                          通过 Windows NTFS 精细权限锁保护 `.zpaq` 归档分卷：
                          <b>允许同步软件与只读挂载正常读取上传</b>
                          ，禁止外部程序或同步软件误删、覆盖或重命名。
                          迁移整个项目库前，请先批量解除 FileLane 防删锁并核验结果；其他 Windows
                          或同步软件权限及限制仍然适用。
                        </p>
                        {libs
                          .filter((l) => !l.web)
                          .map((l) => {
                            const states = l.projects
                              .filter((project) => project.archive)
                              .map((project) => projectLockView(project.archiveInfo));
                            const lockedCount = states.filter((v) => v === 'locked').length;
                            const partialCount = states.filter((v) => v === 'partial').length;
                            const pendingCount = states.filter(
                              (v) => v === 'unknown' || v === 'unsupported',
                            ).length;
                            return (
                              <div key={l.path} className="lib-tool-card">
                                <div className="lib-row">
                                  <b>{l.name}</b>
                                  <small>
                                    已归档 {states.length} · 已上锁 {lockedCount}
                                    {partialCount > 0 && ' · 部分锁定 ' + partialCount}
                                    {pendingCount > 0 && ' · 待核验/不支持 ' + pendingCount}
                                  </small>
                                </div>
                                <small className="lib-tool-path">{l.path}</small>
                                <div className="lib-row">
                                  <button
                                    className="primary"
                                    disabled={busy || (!!modes.modes[l.path] && modes.modes[l.path] !== 'local')}
                                    onClick={() => {
                                      setModal('');
                                      archive.lockLibrary(l.path, l.name);
                                    }}
                                  >
                                    <LockIcon size={14} /> 整库批量上锁
                                  </button>
                                  <button
                                    disabled={busy}
                                    onClick={() => {
                                      setModal('');
                                      archive.unlockLibrary(l.path, l.name);
                                    }}
                                  >
                                    <LockOpenIcon size={14} /> 整库批量解锁（迁移用）
                                  </button>
                                  <button
                                    disabled={busy}
                                    onClick={() => {
                                      setModal('');
                                      archive.exportUnlockScript(l.path, l.name);
                                    }}
                                  >
                                    <DownloadIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 导出独立解锁脚本 (.cmd)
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
            </>
          }
        />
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
            {t} <XIcon size={14} />
          </button>
        ))}
      </div>
    </div>
  );
}
