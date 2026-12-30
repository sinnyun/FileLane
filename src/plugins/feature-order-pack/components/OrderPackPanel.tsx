import { useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import { StudioPanel } from '@core/shell/StudioPanel';
import {
  CheckIcon,
  CopyIcon,
  EyeIcon,
  FileIcon,
  FileTextIcon,
  FolderOpenIcon,
  ImageIcon,
  LayersIcon,
  LinkIcon,
  PlayIcon,
  PlusIcon,
  SparklesIcon,
  TrashIcon,
} from '@shared/icons';
import {
  IPC_COMMANDS,
  IPC_EVENTS,
  type OrderMcpConfigResponse,
  type OrderPackResponse,
} from '@shared/protocol';
import {
  appendUniquePaths,
  buildOrderRowsFromMaterials,
  createEmptyOrderRow,
  formatOrderFilenamePreview,
} from '../logic/orderModel';
import type { OrderItemRow } from '../types';
import './OrderPackPanel.css';

function fileLabel(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? path;
}

export function OrderPackToolbarButton({ ctx }: { ctx: Context }) {
  const service = ctx.orderPack;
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
      title="打开制作下单整理与打包"
      onClick={() => service.togglePanel()}
    >
      <CopyIcon size={14} />
      <span>下单整理</span>
    </button>
  );
}

export function OrderPackPanel({ ctx, embedded = false }: { ctx: Context; embedded?: boolean }) {
  const service = ctx.orderPack;
  useSyncExternalStore(
    (cb) => service?.subscribe(cb) ?? (() => {}),
    () => service?.isOpen() ?? false,
    () => false,
  );

  const [rows, setRows] = useState<OrderItemRow[]>([createEmptyOrderRow()]);
  const [outputSubdir, setOutputSubdir] = useState('05_下单文件');
  const [batchName, setBatchName] = useState('下单包');
  const [recipient, setRecipient] = useState('');
  const [createZip, setCreateZip] = useState(true);
  const [busy, setBusy] = useState(false);
  const [progressText, setProgressText] = useState('');
  const [result, setResult] = useState<OrderPackResponse | null>(null);
  const [error, setError] = useState('');
  const [mcpConfig, setMcpConfig] = useState<OrderMcpConfigResponse | null>(null);

  if (!service || (!embedded && !service.isOpen())) return null;

  const updateRow = (id: string, patch: Partial<OrderItemRow>) => {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const selectedPathsFromCanvas = (): string[] => {
    const state = ctx.canvasState.getState();
    return Array.from(state.selection)
      .map((id) => state.items.get(id)?.sourcePath)
      .filter((p): p is string => Boolean(p && p.trim()));
  };

  const handleImportMaterials = async () => {
    const rootPath = ctx.canvasState.getState().rootPath;
    if (!rootPath) {
      ctx.ui.pushToast('请先打开一个项目画布', 'warning');
      return;
    }
    try {
      const snap = await ctx.bridge.invoke(IPC_COMMANDS.INTEL_GET_SNAPSHOT, { rootPath });
      const imported = buildOrderRowsFromMaterials(snap?.materials ?? [], rootPath);
      if (imported.length === 0) {
        ctx.ui.pushToast('智能快照中暂无可导入的主物料', 'info');
        return;
      }
      setRows(imported);
      ctx.ui.pushToast(`已导入 ${imported.length} 项物料`, 'success');
    } catch (err) {
      ctx.ui.pushToast(`导入物料失败：${String(err)}`, 'warning');
    }
  };

  const handleAddFilesToRow = (rowId: string, field: 'productionFiles' | 'previewScreenshots') => {
    const paths = selectedPathsFromCanvas();
    if (paths.length === 0) {
      ctx.ui.pushToast('请先在画布中选中至少一个文件', 'warning');
      return;
    }
    setRows((prev) =>
      prev.map((r) =>
        r.id === rowId ? { ...r, [field]: appendUniquePaths(r[field], paths) } : r,
      ),
    );
  };

  const handleInspectSize = async (row: OrderItemRow) => {
    const target = row.productionFiles[0];
    if (!target) {
      ctx.ui.pushToast('请先为该行关联制作文件', 'warning');
      return;
    }
    try {
      const info = await ctx.bridge.invoke(IPC_COMMANDS.ORDER_INSPECT_FILE, { path: target });
      if (info.widthMm && info.heightMm) {
        updateRow(row.id, { widthMm: info.widthMm, heightMm: info.heightMm });
        ctx.ui.pushToast(`已读取尺寸：${info.widthMm}x${info.heightMm}mm`, 'success');
      } else if (info.warning) {
        ctx.ui.pushToast(info.warning, 'warning');
      }
    } catch (err) {
      ctx.ui.pushToast(`读取尺寸失败：${String(err)}`, 'error');
    }
  };

  const handleShowMcpConfig = async () => {
    try {
      const cfg = await ctx.bridge.invoke(IPC_COMMANDS.ORDER_MCP_CONFIG, {});
      setMcpConfig(cfg);
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(cfg.headlessConfigJson).catch(() => {});
      }
      ctx.ui.pushToast('已生成 MCP 自动标注配置', 'success');
    } catch (err) {
      ctx.ui.pushToast(`获取 MCP 配置失败：${String(err)}`, 'error');
    }
  };

  const handleExecutePack = async () => {
    const rootPath = ctx.canvasState.getState().rootPath;
    if (!rootPath) {
      ctx.ui.pushToast('请先打开一个项目画布', 'warning');
      return;
    }
    setBusy(true);
    setError('');
    setResult(null);
    setProgressText('正在整理下单文件…');
    const taskId = ctx.tasks.startTask({ category: 'other', title: '制作下单打包', total: 1 });
    const dispose = ctx.on(IPC_EVENTS.ORDER_PROGRESS, (payload) => {
      if (payload?.message) {
        setProgressText(payload.message);
        ctx.tasks.updateTask(taskId, { detail: payload.message });
      }
    });

    try {
      const res = await ctx.bridge.invoke(IPC_COMMANDS.ORDER_EXECUTE_PACK, {
        projectRoot: rootPath,
        outputSubdir,
        batchName,
        recipient,
        createZip,
        rows: rows.map((r) => ({
          id: r.id,
          enabled: r.enabled,
          name: r.name,
          widthMm: r.widthMm > 0 ? r.widthMm : null,
          heightMm: r.heightMm > 0 ? r.heightMm : null,
          quantity: r.quantity,
          unit: r.unit,
          material: r.material,
          note: r.note,
          productionFiles: r.productionFiles,
          previewScreenshots: r.previewScreenshots,
          convertToCurves: r.convertToCurves,
          autoAnnotate: r.autoAnnotate,
        })),
      });
      setResult(res);
      ctx.ui.pushToast(`下单整理完成：复制 ${res.copiedFiles} 个文件`, 'success');
      ctx.tasks.completeTask(taskId);
    } catch (err) {
      const msg = `下单整理失败：${String(err)}`;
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
      panelId="order-pack"
      mode="modeless"
      scope="window"
      collapsible
      ariaLabel="下单整理"
      header={
        <div className="fl-op-header">
          <CopyIcon size={15} />
          <strong>制作下单整理台（尺寸核对 · 副本转曲 · 改名打包）</strong>
        </div>
      }
      initialSize={{ width: 960, height: 600 }}
      minSize={{ width: 520, height: 340 }}
      onClose={() => service.closePanel()}
    >
      <div className="fl-op-root">
        <div className="fl-op-toolbar">
          <button type="button" onClick={() => void handleImportMaterials()}>
            <LayersIcon size={13} />
            <span>从智能物料导入</span>
          </button>
          <button
            type="button"
            onClick={() => setRows((prev) => [...prev, createEmptyOrderRow()])}
          >
            <PlusIcon size={13} />
            <span>新增物料行</span>
          </button>
          <button type="button" onClick={() => void handleShowMcpConfig()}>
            <SparklesIcon size={13} />
            <span>MCP 自动标注配置</span>
          </button>
        </div>

        {mcpConfig && (
          <div className="fl-op-mcp-box">
            <div className="fl-op-mcp-head">
              <strong><LinkIcon size={14} aria-hidden="true" /> TraceDraw MCP 客户端配置（可粘贴至 AI 客户端自动标注）</strong>
              <button type="button" onClick={() => setMcpConfig(null)}>
                <EyeIcon size={14} aria-hidden="true" /> 隐藏
              </button>
            </div>
            <pre>{mcpConfig.headlessConfigJson}</pre>
            <small>{mcpConfig.windowBridgeHint}</small>
          </div>
        )}

        <div className="fl-op-table-wrap">
          <table className="fl-op-table">
            <thead>
              <tr>
                <th>启用</th>
                <th>物料名称 / 命名预览</th>
                <th>尺寸 (宽x高mm)</th>
                <th>数量</th>
                <th>材质工艺</th>
                <th>制作文件</th>
                <th>核对截图</th>
                <th>CDR 副本处理</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, idx) => (
                <tr key={row.id}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`启用 ${row.name}`}
                      checked={row.enabled}
                      onChange={(e) => updateRow(row.id, { enabled: e.target.checked })}
                    />
                  </td>
                  <td>
                    <div className="fl-op-col">
                      <input
                        type="text"
                        aria-label="物料名称"
                        value={row.name}
                        onChange={(e) => updateRow(row.id, { name: e.target.value })}
                      />
                      <small className="fl-op-muted">{formatOrderFilenamePreview(idx, row)}</small>
                    </div>
                  </td>
                  <td>
                    <div className="fl-op-size">
                      <input
                        type="number"
                        aria-label="宽mm"
                        value={row.widthMm}
                        onChange={(e) => updateRow(row.id, { widthMm: Number(e.target.value) })}
                      />
                      <span>x</span>
                      <input
                        type="number"
                        aria-label="高mm"
                        value={row.heightMm}
                        onChange={(e) => updateRow(row.id, { heightMm: Number(e.target.value) })}
                      />
                      <button type="button" onClick={() => void handleInspectSize(row)}>
                        <FileTextIcon size={14} aria-hidden="true" /> 读尺寸
                      </button>
                    </div>
                  </td>
                  <td>
                    <div className="fl-op-qty">
                      <input
                        type="number"
                        min={1}
                        aria-label="数量"
                        value={row.quantity}
                        onChange={(e) => updateRow(row.id, { quantity: Number(e.target.value) || 1 })}
                      />
                      <input
                        type="text"
                        aria-label="单位"
                        value={row.unit}
                        onChange={(e) => updateRow(row.id, { unit: e.target.value })}
                      />
                    </div>
                  </td>
                  <td>
                    <input
                      type="text"
                      aria-label="材质工艺"
                      placeholder="如 户外黑底布/打扣"
                      value={row.material}
                      onChange={(e) => updateRow(row.id, { material: e.target.value })}
                    />
                  </td>
                  <td>
                    <div className="fl-op-col">
                      {row.productionFiles.map((f) => (
                        <code key={f}>{fileLabel(f)}</code>
                      ))}
                      <button
                        type="button"
                        onClick={() => handleAddFilesToRow(row.id, 'productionFiles')}
                      >
                        <FileIcon size={14} aria-hidden="true" /> + 制作文件(画布选中)
                      </button>
                    </div>
                  </td>
                  <td>
                    <div className="fl-op-col">
                      {row.previewScreenshots.map((f) => (
                        <code key={f}>{fileLabel(f)}</code>
                      ))}
                      <button
                        type="button"
                        onClick={() => handleAddFilesToRow(row.id, 'previewScreenshots')}
                      >
                        <ImageIcon size={14} aria-hidden="true" /> + 核对图(画布选中)
                      </button>
                    </div>
                  </td>
                  <td>
                    <div className="fl-op-col">
                      <label className="fl-op-check">
                        <input
                          type="checkbox"
                          checked={row.convertToCurves}
                          onChange={(e) =>
                            updateRow(row.id, { convertToCurves: e.target.checked })
                          }
                        />
                        <span>转曲</span>
                      </label>
                      <label className="fl-op-check">
                        <input
                          type="checkbox"
                          checked={row.autoAnnotate}
                          onChange={(e) =>
                            updateRow(row.id, { autoAnnotate: e.target.checked })
                          }
                        />
                        <span>标注</span>
                      </label>
                    </div>
                  </td>
                  <td>
                    <button
                      type="button"
                      aria-label={`删除 ${row.name}`}
                      onClick={() => setRows((prev) => prev.filter((r) => r.id !== row.id))}
                    >
                      <TrashIcon size={12} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="fl-op-footer">
          <div className="fl-op-meta">
            <input
              type="text"
              aria-label="下单子目录"
              value={outputSubdir}
              placeholder="05_下单文件"
              onChange={(e) => setOutputSubdir(e.target.value)}
            />
            <input
              type="text"
              aria-label="批次名称"
              value={batchName}
              placeholder="下单包"
              onChange={(e) => setBatchName(e.target.value)}
            />
            <input
              type="text"
              aria-label="收件方"
              value={recipient}
              placeholder="收件方/制作工厂"
              onChange={(e) => setRecipient(e.target.value)}
            />
            <label className="fl-op-check">
              <input
                type="checkbox"
                checked={createZip}
                onChange={(e) => setCreateZip(e.target.checked)}
              />
              <span>打包 ZIP</span>
            </label>
          </div>

          <div className="fl-op-submit">
            {progressText && <span role="status">{progressText}</span>}
            {error && <span className="fl-op-err" role="alert">{error}</span>}
            {result && (
              <span className="fl-op-ok" role="status">
                <CheckIcon size={13} />
                已整理 {result.copiedFiles} 个文件
                <button
                  type="button"
                  onClick={() =>
                    void ctx.bridge.invoke(IPC_COMMANDS.FS_REVEAL_ENTRY, { path: result.batchDir })
                  }
                >
                  <FolderOpenIcon size={12} />
                  <span>打开目录</span>
                </button>
              </span>
            )}
            <button
              type="button"
              className="primary"
              disabled={busy || rows.filter((r) => r.enabled).length === 0}
              onClick={() => void handleExecutePack()}
            >
              <PlayIcon size={13} />
              <span>{busy ? '整理中…' : '确认整理并下单'}</span>
            </button>
          </div>
        </div>
      </div>
    </StudioPanel>
  );
}
