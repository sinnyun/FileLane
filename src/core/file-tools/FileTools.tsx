import { ArrowLeftIcon, ArrowRightIcon, ArrowUpIcon, CheckIcon, Columns2Icon, CopyIcon, EyeIcon, FolderKanbanIcon, FolderOpenIcon, HardDriveIcon, ImageIcon, InfoIcon, LayoutDashboardIcon, LockIcon, PencilIcon, PlayIcon, PlusIcon, RotateCwIcon, SearchIcon, SettingsIcon, TrashIcon, XIcon } from '@shared/icons';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IPC_COMMANDS, type FileToolRequest, type FileToolResult } from '@shared/protocol';
import type { StateService } from '../services/state.service';
import type { BridgeService } from '../services/bridge.service';
import type { UIService } from '../services/ui.service';
import type { FileBrowserItem } from '../file-browser';
import { ExtensionToolActions } from './ExtensionToolActions';
import { syncDisk } from './sync';
import './tools.css';

const tools = [
  ['details', '详细属性'],
  ['size', '目录大小'],
  ['locks', '文件占用'],
  ['hash', '文件校验'],
  ['preview', '文档预览'],
  ['ocr', '图片识字'],
  ['compare', '对比'],
  ['duplicates', '查重'],
  ['usage', '空间分布'],
  ['rename', '批量改名'],
  ['organize', '自动整理'],
  ['bin', '回收站'],
  ['interrupted', '中断传输'],
  ['everything', 'Everything'],
] as const;
type Tool = (typeof tools)[number][0];
const toolIcons = {
  details: InfoIcon, size: HardDriveIcon, locks: LockIcon, hash: CheckIcon,
  preview: EyeIcon, ocr: ImageIcon, compare: Columns2Icon, duplicates: CopyIcon,
  usage: LayoutDashboardIcon, rename: PencilIcon, organize: FolderKanbanIcon,
  bin: TrashIcon, interrupted: RotateCwIcon, everything: SearchIcon,
};
function ToolGlyph({ tool }: { tool: Tool }) {
  const Icon = toolIcons[tool];
  return <Icon size={15} aria-hidden="true" />;
}
type Selection = { paths: string[]; items: readonly FileBrowserItem[]; pair?: string[]; initialOp?: Tool };
type Props = {
  bridge: BridgeService;
  state: StateService;
  ui: UIService;
  paths: string[];
  /** Full workspace selection including directories/offline/virtual entries. */
  items: readonly FileBrowserItem[];
  pair?: string[];
  addNote?: (text: string) => void;
  refresh?: () => void;
  className: string;
  openRequest?: { op: Tool; paths: string[]; items: readonly FileBrowserItem[]; nonce: number } | null;
};
export function FileTools(props: Props) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const lastNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!props.openRequest || props.openRequest.nonce === lastNonceRef.current) return;
    lastNonceRef.current = props.openRequest.nonce;
    setSelection({ paths: props.openRequest.paths, items: props.openRequest.items, pair: props.pair, initialOp: props.openRequest.op });
  }, [props.openRequest, props.pair]);
  if (!props.bridge.isTauri?.() || !/Win/i.test(navigator.platform)) return null;
  return (
    <>
      <button
        type="button"
        className={props.className}
        onClick={() => setSelection({ paths: props.paths, items: props.items, pair: props.pair })}
      >
        <SettingsIcon size={14} aria-hidden="true" /> 文件工具
      </button>
      {selection &&
        createPortal(
          <ToolDialog {...props} {...selection} close={() => setSelection(null)} />,
          document.body,
        )}
    </>
  );
}
export function ToolDialog({
  bridge,
  state,
  ui,
  paths,
  items,
  pair,
  refresh,
  close,
  addNote,
  initialOp,
  onlyHash = false,
}: Props & { close: () => void; initialOp?: Tool; onlyHash?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [op, setOp] = useState<Tool>(initialOp ?? 'details');
  const [query, setQuery] = useState(initialOp === 'rename' ? '{name}_{n:03}' : '');
  const [mode, setMode] = useState(initialOp === 'organize' ? 'category' : 'pattern');
  const [replace, setReplace] = useState('');
  const [result, setResult] = useState<FileToolResult>({});
  const [progress, setProgress] = useState<FileToolResult>({});
  const [job, setJob] = useState('');
  const [message, setMessage] = useState('');
  const [plan, setPlan] = useState<FileToolRequest>();
  const [tab, setTab] = useState(0);
  const [livePaths, setLivePaths] = useState(paths);
  const [extensionSelectionValid, setExtensionSelectionValid] = useState(true);
  const [usageStack, setUsageStack] = useState<string[]>([]);
  const [dupSelected, setDupSelected] = useState<Set<string>>(() => new Set());
  const [curtainSplit, setCurtainSplit] = useState(50);
  const selected =
    op === 'compare' && livePaths.length !== 2 && pair?.length === 2 ? pair : livePaths;
  const isImageCompare =
    op === 'compare' &&
    selected.length === 2 &&
    selected.every((p) => /\.(png|jpe?g|webp|gif|bmp|svg|avif)$/i.test(p));
  const single = ['size', 'usage', 'preview', 'duplicates', 'ocr'].includes(op);
  const global = ['everything', 'bin', 'interrupted'].includes(op);
  const planning = op === 'rename' || op === 'organize';
  const valid =
    global ||
    (single
      ? selected.length === 1
      : op === 'compare'
        ? selected.length === 2
        : selected.length > 0);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    if (!job) return;
    let live = true;
    const timer = setInterval(() => {
      void bridge
        .invoke(IPC_COMMANDS.FS_TOOLS, { op: 'status', job })
        .then((s) => {
          if (live) setProgress(s);
        })
        .catch(() => {});
    }, 250);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [bridge, job]);
  function reset() {
    setPlan(undefined);
    setResult({});
    setMessage('');
    setTab(0);
    setDupSelected(new Set());
  }
  async function run(request: FileToolRequest) {
    if (job) return;
    const id = crypto.randomUUID();
    reset();
    setJob(id);
    setProgress({});
    try {
      const res = await bridge.invoke(IPC_COMMANDS.FS_TOOLS, { ...request, job: id });
      setResult(res);
      if (res.changed) {
        // The built-in disk tools can move/delete files or alter their size.
        // Do not execute an extension on stale path/type/size metadata.
        setExtensionSelectionValid(false);
        const changes = new Map(res.changes?.map(({ from, to }) => [from, to]));
        setLivePaths((previous) => previous.map((path) => changes.get(path) ?? path));
        syncDisk(
          state,
          res.changes ?? [],
          res.changes?.length
            ? []
            : Array.from(state.getState().items.values()).flatMap((i) =>
                i.kind === 'folder' && i.sourcePath ? [i.sourcePath] : [],
              ),
        );
        refresh?.();
      }
      if ((request.op === 'rename' || request.op === 'organize') && res.paths) {
        setPlan({
          ...request,
          op: request.op === 'rename' ? 'applyRename' : 'applyOrganize',
          expected: res.paths,
        });
      }
      if (!res.rows?.length && !res.text) setMessage('没有可显示的结果');
    } catch (e) {
      setMessage(String(e));
    } finally {
      setJob('');
    }
  }
  const output = result.rows ?? [];
  const page = output.slice(tab * 100, tab * 100 + 100);
  const submit = () => void run({ op, paths: global ? [] : selected, query, replace, mode });
  return (
    <dialog
      className="fl-tools nodrag nopan nowheel"
      ref={dialog}
      aria-label="文件工具"
      onCancel={(e) => {
        e.preventDefault();
        if (!job) close();
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <header>
        <strong>文件工具</strong>
        <span>{global ? 'Windows' : selected.length + ' 项'}</span>
        <button
          type="button"
          disabled={!!job}
          onClick={close}
          aria-label="关闭文件工具"
          title="关闭"
        >
          <XIcon size={15} aria-hidden="true" />
        </button>
      </header>
      <div className="fl-tools-body">
        <nav>
          {tools.filter(([key]) => !onlyHash || key === 'hash').map(([key, title]) => (
            <button
              key={key}
              aria-pressed={op === key}
              disabled={!!job}
              onClick={() => {
                reset();
                setOp(key);
                setMode(key === 'organize' ? 'category' : 'pattern');
                setQuery(key === 'rename' ? '{name}_{n:03}' : '');
                setReplace('');
              }}
            >
              <ToolGlyph tool={key} /> {title}
            </button>
          ))}
          {extensionSelectionValid ? (
            <ExtensionToolActions ui={ui} items={items} variant="panel" disabled={!!job} onClose={close} />
          ) : items.length > 0 && (
            <small className="fl-tools-extension-stale">文件已变更，重新打开可使用功能扩展。</small>
          )}
        </nav>
        <main>
          {!global && (
            <div className="fl-tools-selection">
              {selected.slice(0, 3).join('\n')}
              {selected.length > 3 && ' …'}
              {!valid && (
                <div>
                  {op === 'compare'
                    ? '请选择两个目录或两个文本文件，也可打开双栏目录。'
                    : single
                      ? '请选择单个条目。'
                      : '请先选择文件。'}
                </div>
              )}
            </div>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <fieldset disabled={!!job}>
              {op === 'rename' && (
                <select
                  aria-label="改名方式"
                  value={mode}
                  onChange={(e) => {
                    reset();
                    setMode(e.target.value);
                    setQuery(e.target.value === 'pattern' ? '{name}_{n:03}' : '');
                  }}
                >
                  <option value="pattern">模板编号</option>
                  <option value="replace">查找替换</option>
                  <option value="regex">正则替换</option>
                </select>
              )}
              {op === 'organize' && (
                <select
                  aria-label="整理规则"
                  value={mode}
                  onChange={(e) => {
                    reset();
                    setMode(e.target.value);
                  }}
                >
                  <option value="category">按素材类型分组</option>
                  <option value="extension">按扩展名分组</option>
                </select>
              )}
              {['everything', 'bin', 'rename'].includes(op) && (
                <input
                  aria-label="查询或模板"
                  placeholder={
                    op === 'rename'
                      ? mode === 'pattern'
                        ? '{name}、{n:03}、{date}'
                        : '查找内容'
                      : op === 'bin'
                        ? '筛选名称，最多 500 项'
                        : '搜索本机索引'
                  }
                  value={query}
                  onChange={(e) => {
                    reset();
                    setQuery(e.target.value);
                  }}
                />
              )}
              {op === 'rename' && mode !== 'pattern' && (
                <input
                  placeholder="替换为"
                  value={replace}
                  onChange={(e) => {
                    reset();
                    setReplace(e.target.value);
                  }}
                />
              )}
              <button
                className="primary"
                disabled={!valid || (op === 'everything' && !query.trim())}
              >
                <PlayIcon size={14} aria-hidden="true" /> {planning ? '预览变更' : tools.find((t) => t[0] === op)?.[1] + ' · 运行'}
              </button>
              {plan && (
                <button type="button" onClick={() => void run(plan)}>
                  <CheckIcon size={14} aria-hidden="true" /> 确认执行 {plan.paths?.length} 项
                </button>
              )}
            </fieldset>
          </form>
          {job && (
            <div className="fl-tools-status">
              <progress
                max={progress.total || 1}
                value={progress.total ? progress.done : undefined}
              />
              {progress.done} {progress.text}
              <button
                onClick={() => void bridge.invoke(IPC_COMMANDS.FS_TOOLS, { op: 'cancel', job })}
              >
                <XIcon size={14} aria-hidden="true" /> 取消任务
              </button>
            </div>
          )}
          <div role="status">{message}</div>
          {result.text && (
            <>
              <button
                onClick={() =>
                  void navigator.clipboard.writeText(result.text!).then(
                    () => setMessage('已复制'),
                    () => setMessage('请选中文字手动复制'),
                  )
                }
              >
                <CopyIcon size={14} aria-hidden="true" /> 复制结果
              </button>
              {op === 'ocr' && addNote && (
                <button
                  onClick={() => {
                    addNote(result.text!);
                    close();
                  }}
                >
                  <PlusIcon size={14} aria-hidden="true" /> 生成便签
                </button>
              )}
              <pre>{result.text}</pre>
            </>
          )}
          {isImageCompare && (
            <div style={{ margin: '10px 0' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 4 }}>
                <span className="truncate" title={selected[0]}>左：{selected[0]}</span>
                <span className="truncate" title={selected[1]}>右：{selected[1]}</span>
              </div>
              <div
                style={{
                  position: 'relative',
                  width: '100%',
                  height: 300,
                  overflow: 'hidden',
                  borderRadius: 6,
                  border: '1px solid var(--border, rgba(128,128,128,0.25))',
                  background: '#111',
                }}
              >
                <img
                  src={bridge.toAssetUrl(selected[1]!)}
                  alt="右侧图片"
                  style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain' }}
                />
                <img
                  src={bridge.toAssetUrl(selected[0]!)}
                  alt="左侧图片"
                  style={{
                    position: 'absolute',
                    inset: 0,
                    width: '100%',
                    height: '100%',
                    objectFit: 'contain',
                    clipPath: `inset(0 ${100 - curtainSplit}% 0 0)`,
                  }}
                />
                <div
                  style={{
                    position: 'absolute',
                    top: 0,
                    bottom: 0,
                    left: `${curtainSplit}%`,
                    width: 2,
                    background: '#fff',
                    boxShadow: '0 0 6px rgba(0,0,0,0.6)',
                    pointerEvents: 'none',
                  }}
                />
              </div>
              <input
                type="range"
                aria-label="卷帘对比位置"
                min={0}
                max={100}
                value={curtainSplit}
                onChange={(e) => setCurtainSplit(Number(e.target.value))}
                style={{ width: '100%', marginTop: 6 }}
              />
            </div>
          )}
          {op === 'usage' && usageStack.length > 0 && (
            <div style={{ margin: '6px 0', display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                onClick={() => {
                  const next = usageStack.slice(0, -1);
                  setUsageStack(next);
                  const target = next[next.length - 1] ?? selected[0]!;
                  void run({ op: 'usage', paths: [target] });
                }}
              >
                <ArrowUpIcon size={14} aria-hidden="true" /> 返回上一级
              </button>
              <small className="truncate">{usageStack[usageStack.length - 1]}</small>
            </div>
          )}
          {op === 'duplicates' && output.length > 0 && (
            <div style={{ margin: '6px 0', display: 'flex', gap: 8, alignItems: 'center' }}>
              <button
                type="button"
                onClick={() => {
                  const seenGroups = new Set<string>();
                  const extras = new Set<string>();
                  for (const row of output) {
                    if (!row.path) continue;
                    const groupKey = row.label.split(' · ')[0] ?? row.label;
                    if (seenGroups.has(groupKey)) extras.add(row.path);
                    else seenGroups.add(groupKey);
                  }
                  setDupSelected(extras);
                }}
              >
                <CheckIcon size={14} aria-hidden="true" /> 自动勾选多余副本（每组保留第 1 项）
              </button>
              <button
                type="button"
                disabled={dupSelected.size === 0}
                onClick={() => {
                  const targets = [...dupSelected];
                  if (!window.confirm(`确定将选中的 ${targets.length} 个重复文件移入回收站吗？`)) return;
                  void bridge
                    .invoke(IPC_COMMANDS.FS_DELETE_ENTRY, { paths: targets, permanent: false })
                    .then(() => {
                      setExtensionSelectionValid(false);
                      setMessage(`已将 ${targets.length} 个重复文件移入回收站`);
                      setDupSelected(new Set());
                      refresh?.();
                      submit();
                    })
                    .catch((e) => setMessage(String(e)));
                }}
              >
                <TrashIcon size={14} aria-hidden="true" /> 移入回收站 ({dupSelected.size})
              </button>
            </div>
          )}
          {output.some((row) => row.rect) && (
            <div className="fl-tools-map">
              {output.map(
                ({ label, value, rect }, i) =>
                  rect && (
                    <div
                      key={i}
                      title={label + ' ' + value + (label !== '其他条目' ? '（点击下钻）' : '')}
                      style={{
                        left: rect[0] + '%',
                        top: rect[1] + '%',
                        width: rect[2] + '%',
                        height: rect[3] + '%',
                        background: 'hsl(' + (184 + ((i * 29) % 88)) + ' 42% 38%)',
                        cursor: label !== '其他条目' ? 'pointer' : 'default',
                      }}
                      onClick={() => {
                        if (op !== 'usage' || label === '其他条目' || !selected[0]) return;
                        const base = (usageStack[usageStack.length - 1] ?? selected[0]).replace(/[\\/]+$/, '');
                        const sep = base.includes('\\') ? '\\' : '/';
                        const child = `${base}${sep}${label}`;
                        setUsageStack((prev) => [...prev, child]);
                        void run({ op: 'usage', paths: [child] });
                      }}
                    >
                      {label}
                    </div>
                  ),
              )}
            </div>
          )}
          {page.map(({ label, value, key, time, path }, i) => (
            <div className="fl-tools-row" key={i}>
              {op === 'duplicates' && path && (
                <input
                  type="checkbox"
                  aria-label={`选择 ${path}`}
                  checked={dupSelected.has(path)}
                  onChange={(e) => {
                    setDupSelected((prev) => {
                      const next = new Set(prev);
                      if (e.target.checked) next.add(path);
                      else next.delete(path);
                      return next;
                    });
                  }}
                />
              )}
              <strong>{label}</strong>
              <span>
                {value}
                {!!time && <small> · {new Date(time).toLocaleString()}</small>}
              </span>
              {path && (
                <button
                  onClick={() =>
                    void bridge
                      .invoke(IPC_COMMANDS.FS_REVEAL_ENTRY, { path })
                      .catch((e) => setMessage(String(e)))
                  }
                >
                  <FolderOpenIcon size={14} aria-hidden="true" /> 定位
                </button>
              )}
              {key && op === 'bin' && (
                <button
                  onClick={() => {
                    if (confirm('恢复到原目录？\n' + label + '\n' + value))
                      void run({ op: 'restore', key });
                  }}
                >
                  <RotateCwIcon size={14} aria-hidden="true" /> 恢复
                </button>
              )}
              {key && op === 'interrupted' && (
                <>
                  <button
                    onClick={() => {
                      if (confirm('按原计划恢复传输？\n' + value)) void run({ op: 'resume', key });
                    }}
                  >
                    <RotateCwIcon size={14} aria-hidden="true" /> 恢复
                  </button>
                  <button
                    onClick={() => {
                      if (confirm('仅丢弃此恢复记录？')) void run({ op: 'discard', key });
                    }}
                  >
                    <TrashIcon size={14} aria-hidden="true" /> 丢弃
                  </button>
                </>
              )}
            </div>
          ))}
          {output.length > 100 && (
            <footer>
              <button disabled={!tab} onClick={() => setTab(tab - 1)}>
                <ArrowLeftIcon size={14} aria-hidden="true" /> 上一页
              </button>{' '}
              {tab + 1} / {Math.ceil(output.length / 100)}{' '}
              <button disabled={(tab + 1) * 100 >= output.length} onClick={() => setTab(tab + 1)}>
                <ArrowRightIcon size={14} aria-hidden="true" /> 下一页
              </button>
            </footer>
          )}
        </main>
      </div>
    </dialog>
  );
}
