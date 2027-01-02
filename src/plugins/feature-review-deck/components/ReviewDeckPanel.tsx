import { useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import { StudioPanel } from '@core/shell/StudioPanel';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckIcon,
  FileTextIcon,
  FolderOpenIcon,
  ImageIcon,
  LayersIcon,
  PlayIcon,
  PlusIcon,
  TrashIcon,
  TriangleAlertIcon,
} from '@shared/icons';
import {
  IPC_COMMANDS,
  IPC_EVENTS,
  type ReviewExportPdfResponse,
} from '@shared/protocol';
import {
  buildReviewSlotsFromPaths,
  fileBaseName,
  reorderSlots,
  replaceSlotCover,
  switchSlotVersion,
} from '../logic/deckModel';
import type { ReviewPageSlot } from '../types';
import './ReviewDeckPanel.css';

const REVIEWABLE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'cdr']);

function isReviewablePath(p: string | null | undefined): p is string {
  if (!p) return false;
  const dot = p.lastIndexOf('.');
  if (dot < 0) return false;
  return REVIEWABLE_EXTS.has(p.slice(dot + 1).toLowerCase());
}

export function ReviewDeckToolbarButton({ ctx }: { ctx: Context }) {
  const service = ctx.reviewDeck;
  const open = useSyncExternalStore(
    (cb) => service?.subscribe(cb) ?? (() => {}),
    () => service?.isOpen() ?? false,
    () => false,
  );
  if (!service) return null;
  return (
    <button
      type="button"
      className={open ? 'fl-btn is-active' : 'fl-btn'}
      aria-pressed={open}
      title="打开审阅编排台与合 PDF"
      onClick={() => service.togglePanel()}
    >
      <FileTextIcon size={14} />
      <span>审阅合PDF</span>
    </button>
  );
}

export function ReviewDeckPanel({ ctx, embedded = false }: { ctx: Context; embedded?: boolean }) {
  const service = ctx.reviewDeck;
  useSyncExternalStore(
    (cb) => service?.subscribe(cb) ?? (() => {}),
    () => service?.isOpen() ?? false,
    () => false,
  );

  const [slots, setSlots] = useState<ReviewPageSlot[]>([]);
  const [orientation, setOrientation] = useState<'landscape' | 'portrait'>('landscape');
  const [maxSizeMb, setMaxSizeMb] = useState(19);
  const [baseName, setBaseName] = useState('方案审阅');
  const [outputSubdir, setOutputSubdir] = useState('03_导图');
  const [busy, setBusy] = useState(false);
  const [progressText, setProgressText] = useState('');
  const [result, setResult] = useState<ReviewExportPdfResponse | null>(null);
  const [error, setError] = useState('');

  if (!service || (!embedded && !service.isOpen())) return null;

  const mergePaths = (paths: string[]) => {
    const valid = paths.filter(isReviewablePath);
    if (valid.length === 0) {
      ctx.ui.pushToast('未找到可加入审阅的图片或 .cdr 文件', 'warning');
      return;
    }
    const existingPaths = slots.flatMap((s) => s.versions);
    setSlots(buildReviewSlotsFromPaths([...existingPaths, ...valid]));
  };

  const handleLoadFromProposal = async () => {
    const rootPath = ctx.canvasState.getState().rootPath;
    if (!rootPath) {
      ctx.ui.pushToast('请先打开一个项目画布', 'warning');
      return;
    }
    try {
      const snap = await ctx.bridge.invoke(IPC_COMMANDS.INTEL_GET_SNAPSHOT, { rootPath });
      const candidates =
        snap?.files
          ?.filter((f) => f.stage === 'proposal' && !f.isNoise && !f.isBackup)
          .map((f) => {
            const sep = rootPath.includes('\\') ? '\\' : '/';
            const cleanRoot = rootPath.replace(/[\\/]+$/, '');
            return `${cleanRoot}${sep}${f.relPath.replace(/[\\/]+/g, sep)}`;
          }) ?? [];
      mergePaths(candidates);
    } catch (err) {
      ctx.ui.pushToast(`读取导图快照失败：${String(err)}`, 'warning');
    }
  };

  const handleLoadFromSelection = () => {
    const state = ctx.canvasState.getState();
    const paths = Array.from(state.selection)
      .map((id) => state.items.get(id)?.sourcePath)
      .filter(isReviewablePath);
    mergePaths(paths);
  };

  const handleReplaceCoverFromSelection = (slotId: string) => {
    const state = ctx.canvasState.getState();
    const firstPath = Array.from(state.selection)
      .map((id) => state.items.get(id)?.sourcePath)
      .find(isReviewablePath);
    if (!firstPath) {
      ctx.ui.pushToast('请先在画布中选中一张用于替换封面的图片或 .cdr', 'warning');
      return;
    }
    setSlots((prev) => replaceSlotCover(prev, slotId, firstPath));
  };

  const handleExportPdf = async () => {
    const rootPath = ctx.canvasState.getState().rootPath;
    if (!rootPath) {
      ctx.ui.pushToast('请先打开一个项目画布', 'warning');
      return;
    }
    const pages = slots
      .filter((s) => s.enabled)
      .map((s) => ({ path: s.activePath, title: s.title }));
    if (pages.length === 0) {
      ctx.ui.pushToast('请至少勾选一页导图', 'warning');
      return;
    }

    const sep = rootPath.includes('\\') ? '\\' : '/';
    const cleanRoot = rootPath.replace(/[\\/]+$/, '');
    const cleanSub = outputSubdir.trim().replace(/^[\\/]+|[\\/]+$/g, '');
    const outputDir = cleanSub ? `${cleanRoot}${sep}${cleanSub}` : cleanRoot;

    setBusy(true);
    setError('');
    setResult(null);
    setProgressText('正在合成 A3 审阅 PDF…');
    const taskId = ctx.tasks.startTask({ category: 'other', title: '合成审阅 A3 PDF', total: 1 });
    const dispose = ctx.on(IPC_EVENTS.REVIEW_PROGRESS, (payload) => {
      if (payload?.message) {
        setProgressText(payload.message);
        ctx.tasks.updateTask(taskId, { detail: payload.message });
      }
    });

    try {
      const res = await ctx.bridge.invoke(IPC_COMMANDS.REVIEW_EXPORT_PDF, {
        outputDir,
        baseName,
        pages,
        orientation,
        maxSizeMb,
        autoVersion: true,
      });
      setResult(res);
      ctx.ui.pushToast(`已生成 v${res.version}（${(res.sizeBytes / 1024 / 1024).toFixed(2)} MB）`, 'success');
      ctx.tasks.completeTask(taskId);
    } catch (err) {
      const msg = `合成 PDF 失败：${String(err)}`;
      setError(msg);
      ctx.ui.pushToast(msg, 'error');
      ctx.tasks.failTask(taskId, msg);
    } finally {
      dispose();
      setBusy(false);
      setProgressText('');
    }
  };

  return (
    <StudioPanel
      embedded={embedded}
      ctx={ctx}
      panelId="review-deck"
      mode="modeless"
      scope="window"
      collapsible
      ariaLabel="审阅合PDF"
      header={
        <div className="fl-rv-header">
          <FileTextIcon size={15} />
          <strong>审阅编排台（版本堆叠 · A3 合 PDF）</strong>
        </div>
      }
      initialSize={{ width: 880, height: 580 }}
      minSize={{ width: 460, height: 320 }}
      onClose={() => service.closePanel()}
    >
      <div className="fl-rv-root">
        <div className="fl-rv-toolbar">
          <button type="button" onClick={() => void handleLoadFromProposal()}>
            <LayersIcon size={13} />
            <span>从导图目录载入</span>
          </button>
          <button type="button" onClick={handleLoadFromSelection}>
            <PlusIcon size={14} aria-hidden="true" /> <span>从画布选中项加入</span>
          </button>

          <div className="fl-rv-options">
            <FileTextIcon size={14} aria-hidden="true" />
            <select
              aria-label="PDF 纸张方向"
              value={orientation}
              onChange={(e) => setOrientation(e.target.value as 'landscape' | 'portrait')}
            >
              <option value="landscape">A3 横版</option>
              <option value="portrait">A3 竖版</option>
            </select>
            <label className="fl-rv-inline-field">
              <span>上限</span>
              <input
                type="number"
                aria-label="PDF体积上限MB"
                min={1}
                max={200}
                value={maxSizeMb}
                onChange={(e) => setMaxSizeMb(Number(e.target.value) || 19)}
              />
              <span>MB</span>
            </label>
            <input
              type="text"
              aria-label="输出文件名"
              value={baseName}
              placeholder="方案审阅"
              onChange={(e) => setBaseName(e.target.value)}
            />
            <input
              type="text"
              aria-label="输出目录"
              value={outputSubdir}
              placeholder="03_导图"
              onChange={(e) => setOutputSubdir(e.target.value)}
            />
          </div>
        </div>

        <div className="fl-rv-grid">
          {slots.length === 0 ? (
            <div className="fl-rv-empty">
              <span>暂无审阅页面。请点击「从导图目录载入」或在画布选中图片 / .cdr 后加入。</span>
            </div>
          ) : (
            slots.map((slot, index) => (
              <article key={slot.id} className="fl-rv-card">
                <div className="fl-rv-card-head">
                  <label className="fl-rv-check">
                    <input
                      type="checkbox"
                      checked={slot.enabled}
                      onChange={(e) =>
                        setSlots((prev) =>
                          prev.map((s) =>
                            s.id === slot.id ? { ...s, enabled: e.target.checked } : s,
                          ),
                        )
                      }
                    />
                    <span className="fl-rv-page-num">P{index + 1}</span>
                    <strong>{slot.title}</strong>
                  </label>
                  <span className="fl-rv-ver-badge">共 {slot.versions.length} 版</span>
                </div>

                <div className="fl-rv-cover-info">
                  <small>当前封面：</small>
                  <code>{fileBaseName(slot.activePath)}</code>
                </div>

                {slot.versions.length > 1 && (<div className="inline-flex items-center gap-1 min-w-0">
                  <LayersIcon size={14} aria-hidden="true" />
                  <select
                    aria-label={`${slot.title} 版本切换`}
                    value={slot.activePath}
                    onChange={(e) =>
                      setSlots((prev) => switchSlotVersion(prev, slot.id, e.target.value))
                    }
                  >
                    {slot.versions.map((v) => (
                      <option key={v} value={v}>
                        {fileBaseName(v)}
                      </option>
                    ))}
                  </select>
                </div>)}

                <div className="fl-rv-card-actions">
                  <button
                    type="button"
                    aria-label={`前移 ${slot.title}`}
                    disabled={index === 0}
                    onClick={() => setSlots((prev) => reorderSlots(prev, index, index - 1))}
                  >
                    <ArrowLeftIcon size={12} />
                  </button>
                  <button
                    type="button"
                    aria-label={`后移 ${slot.title}`}
                    disabled={index === slots.length - 1}
                    onClick={() => setSlots((prev) => reorderSlots(prev, index, index + 1))}
                  >
                    <ArrowRightIcon size={12} />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleReplaceCoverFromSelection(slot.id)}
                  >
                    <ImageIcon size={14} aria-hidden="true" /> 用选中项换封面
                  </button>
                  <button
                    type="button"
                    aria-label={`移除 ${slot.title}`}
                    onClick={() => setSlots((prev) => prev.filter((s) => s.id !== slot.id))}
                  >
                    <TrashIcon size={12} />
                  </button>
                </div>
              </article>
            ))
          )}
        </div>

        <div className="fl-rv-footer">
          <div className="fl-rv-status">
            {progressText && <span role="status">{progressText}</span>}
            {error && <span className="fl-rv-err" role="alert">{error}</span>}
            {result && (
              <span className="fl-rv-ok" role="status">
                <CheckIcon size={13} />
                已生成 v{result.version}（{result.pageCount} 页 · {(result.sizeBytes / 1024 / 1024).toFixed(2)} MB · {result.usedDpi} DPI）
                <button
                  type="button"
                  onClick={() =>
                    void ctx.bridge.invoke(IPC_COMMANDS.FS_OPEN_ENTRY, { path: result.outputPath })
                  }
                >
                  <FolderOpenIcon size={12} />
                  <span>打开 PDF</span>
                </button>
              </span>
            )}
            {!!result?.warnings?.length && (
              <ul className="fl-rv-warnings" aria-label="PDF 输出提醒">
                {result.warnings.map((warning, index) => (
                  <li key={index}><TriangleAlertIcon size={13} /> <span>{warning}</span></li>
                ))}
              </ul>
            )}
          </div>
          <button
            type="button"
            className="primary fl-btn fl-btn-primary"
            disabled={busy || slots.filter((s) => s.enabled).length === 0}
            onClick={() => void handleExportPdf()}
          >
            <PlayIcon size={13} />
            <span>{busy ? '合成中…' : '一键合成 A3 PDF'}</span>
          </button>
        </div>
      </div>
    </StudioPanel>
  );
}
