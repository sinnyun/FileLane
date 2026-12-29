import { useMemo, useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import { FloatingPanel } from '@core/floating-panel';
import {
  CheckIcon,
  CircleIcon,
  ClipboardIcon,
  CopyIcon,
  FileTextIcon,
  FolderInputIcon,
  FolderPlusIcon,
  ImageIcon,
  LayersIcon,
  PlayIcon,
  PlusIcon,
  TrashIcon,
  TriangleAlertIcon,
} from '@shared/icons';
import type { PublicArchiveEntry, TemplateSlotDescriptor } from '@shared/domain';
import type { PublicArchiveService } from '@shared/publicArchive';
import { IPC_COMMANDS, IPC_EVENTS } from '@shared/protocol';
import {
  DEFAULT_SCAFFOLD_DIRS,
  applyGlobalValuesToRows,
  buildPlannedMaterialNames,
  collectDynamicSlots,
  createEmptyScaffoldRow,
  parsePastedManifestRows,
} from '../logic/tableModel';
import type { ScaffoldRow } from '../types';
import './ProjectScaffoldPanel.css';

function getPublicArchive(ctx: Context): PublicArchiveService | undefined {
  return ctx.get('publicArchive') as PublicArchiveService | undefined;
}

export function ProjectScaffoldToolbarButton({ ctx }: { ctx: Context }) {
  const service = ctx.projectScaffold;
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
      title="打开建项脚手架与模板批量生成"
      onClick={() => service.togglePanel()}
    >
      <FolderPlusIcon size={14} />
      <span>模板建项</span>
    </button>
  );
}

function SlotCellInput({
  slot,
  value,
  assets,
  palettes,
  onChange,
}: {
  slot: TemplateSlotDescriptor;
  value: string | number | boolean | undefined;
  assets: readonly PublicArchiveEntry[];
  palettes: readonly PublicArchiveEntry[];
  onChange: (next: string | number | boolean) => void;
}) {
  if (slot.kind === 'toggle') {
    return (
      <input
        type="checkbox"
        aria-label={slot.label}
        checked={value === true || value === 'true'}
        onChange={(e) => onChange(e.target.checked)}
      />
    );
  }
  if (slot.kind === 'image') {
    return (
      <div className="fl-sc-cell-stack">
        <ImageIcon size={14} aria-hidden="true" />
        <select
          aria-label={`${slot.label} 素材选择`}
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">选择公共档案素材…</option>
          {assets.map((asset) => (
            <option key={asset.id} value={asset.sourcePath ?? ''}>
              {asset.title}
            </option>
          ))}
        </select>
      </div>
    );
  }
  if (slot.kind === 'color' || slot.kind === 'stroke') {
    const paletteOptions = palettes.flatMap((p) =>
      (p.paletteColors ?? []).map((c) => ({ label: `${p.title} · ${c}`, color: c })),
    );
    return (
      <div className="fl-sc-color-cell">
        <input
          type="color"
          aria-label={`${slot.label} 色值`}
          value={typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : '#1d4ed8'}
          onChange={(e) => onChange(e.target.value)}
        />
        {paletteOptions.length > 0 && (<>
          <CircleIcon size={14} aria-hidden="true" />
          <select
            aria-label={`${slot.label} 配色预设`}
            value=""
            onChange={(e) => {
              if (e.target.value) onChange(e.target.value);
            }}
          >
            <option value="">色板</option>
            {paletteOptions.map((opt, idx) => (
              <option key={`${opt.color}-${idx}`} value={opt.color}>
                {opt.label}
              </option>
            ))}
          </select>
        </>)}
      </div>
    );
  }
  return (
    <input
      type="text"
      aria-label={slot.label}
      placeholder={slot.defaultValue || slot.label}
      value={value == null ? '' : String(value)}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

export function ProjectScaffoldPanel({ ctx }: { ctx: Context }) {
  const service = ctx.projectScaffold;
  const pubArchive = getPublicArchive(ctx);

  useSyncExternalStore(
    (cb) => service?.subscribe(cb) ?? (() => {}),
    () => service?.isOpen() ?? false,
    () => false,
  );
  useSyncExternalStore(
    (cb) => pubArchive?.subscribe(cb) ?? (() => {}),
    () =>
      pubArchive
        ? pubArchive
            .getEntries()
            .map((e) => `${e.id}:${e.updatedAt}:${e.templateSlots?.length ?? 0}`)
            .join(',')
        : '',
    () => '',
  );

  const templates = pubArchive?.getTemplates() ?? [];
  const assets = pubArchive?.getAssets() ?? [];
  const palettes = pubArchive?.getPalettes() ?? [];

  const [selectedDirs, setSelectedDirs] = useState<string[]>([...DEFAULT_SCAFFOLD_DIRS]);
  const [rows, setRows] = useState<ScaffoldRow[]>([createEmptyScaffoldRow()]);
  const [globalValues, setGlobalValues] = useState<Record<string, string | number | boolean>>({});
  const [exportPreview, setExportPreview] = useState(false);
  const [showPaste, setShowPaste] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [running, setRunning] = useState(false);
  const [progressText, setProgressText] = useState('');
  const [summary, setSummary] = useState('');

  const dynamicSlots = useMemo(() => collectDynamicSlots(rows, templates), [rows, templates]);

  if (!service || !service.isOpen()) return null;

  const toggleDir = (dir: string) => {
    setSelectedDirs((prev) =>
      prev.includes(dir) ? prev.filter((d) => d !== dir) : [...prev, dir],
    );
  };

  const updateRow = (id: string, patch: Partial<ScaffoldRow>) => {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const updateRowValue = (id: string, key: string, value: string | number | boolean) => {
    setRows((prev) =>
      prev.map((r) => (r.id === id ? { ...r, values: { ...r.values, [key]: value } } : r)),
    );
  };

  const duplicateRow = (row: ScaffoldRow) => {
    setRows((prev) => [
      ...prev,
      { ...row, id: `row-${crypto.randomUUID()}`, values: { ...row.values }, lastResult: undefined },
    ]);
  };

  const handleImportPaste = () => {
    const parsed = parsePastedManifestRows(pasteText, templates[0]?.id ?? '');
    if (parsed.length === 0) return;
    setRows((prev) => [...prev, ...parsed]);
    setPasteText('');
    setShowPaste(false);
  };

  const handleApplyGlobals = () => {
    setRows((prev) => applyGlobalValuesToRows(prev, globalValues));
  };

  const handleGenerate = async () => {
    const state = ctx.canvasState.getState();
    if (!state.rootPath) {
      ctx.ui.pushToast('请先打开一个项目画布，再执行批量生成', 'warning');
      return;
    }
    if (running) return;
    setRunning(true);
    setSummary('');
    setProgressText('正在准备批量生成…');
    const taskId = ctx.tasks.startTask({ category: 'other', title: '模板批量建项', total: 1 });
    const dispose = ctx.on(IPC_EVENTS.TRACEDRAW_PROGRESS, (payload) => {
      if (payload?.message) {
        setProgressText(payload.message);
        ctx.tasks.updateTask(taskId, { detail: payload.message });
      }
    });

    try {
      const tplById = new Map(templates.map((t) => [t.id, t]));
      const response = await ctx.bridge.invoke(IPC_COMMANDS.TRACEDRAW_BATCH_GENERATE, {
        projectRoot: state.rootPath,
        createDirs: selectedDirs,
        rows: rows.map((row) => ({
          id: row.id,
          enabled: row.enabled,
          outputFormat: row.outputFormat,
          templatePath: tplById.get(row.templateId)?.sourcePath ?? null,
          outputName: row.outputName,
          targetSubdir: row.targetSubdir,
          values: row.values,
          widthMm: row.widthMm,
          heightMm: row.heightMm,
          dpi: row.dpi,
          fitToA3: row.fitToA3,
          groupName: row.groupName,
          paletteColors: row.paletteColors,
          exportPreview,
        })),
      });

      const byRowId = new Map(response.results.map((r) => [r.rowId, r]));
      setRows((prev) => prev.map((r) => ({ ...r, lastResult: byRowId.get(r.id) })));

      // Persist generated material names into project document's plannedMaterials.
      const doc = ctx.canvasState.toWorkspaceDocument();
      const existingPlanned = doc.intelligence?.plannedMaterials ?? [];
      const nextPlanned = buildPlannedMaterialNames(rows, existingPlanned);
      if (doc.intelligence) {
        doc.intelligence.plannedMaterials = nextPlanned;
      }

      const msg = `生成完成：成功 ${response.succeeded} 项，失败 ${response.failed} 项，创建目录 ${response.createdDirs.length} 个`;
      setSummary(msg);
      ctx.ui.pushToast(msg, response.failed > 0 ? 'warning' : 'success');
      ctx.tasks.completeTask(taskId);
    } catch (err) {
      const msg = `批量生成失败：${String(err)}`;
      setSummary(msg);
      ctx.ui.pushToast(msg, 'error');
      ctx.tasks.failTask(taskId, msg);
    } finally {
      dispose();
      setRunning(false);
      setProgressText('');
    }
  };

  return (
    <FloatingPanel
      ctx={ctx}
      panelId="project-scaffold"
      mode="modeless"
      scope="window"
      collapsible
      ariaLabel="模板建项"
      header={
        <div className="fl-sc-header">
          <FolderPlusIcon size={15} />
          <strong>建项脚手架与模板批量生成</strong>
        </div>
      }
      initialSize={{ width: 960, height: 600 }}
      minSize={{ width: 520, height: 340 }}
      onClose={() => service.closePanel()}
    >
      <div className="fl-sc-root">
        <div className="fl-sc-dirs">
          <span className="fl-sc-label">标准目录：</span>
          {DEFAULT_SCAFFOLD_DIRS.map((dir) => (
            <label key={dir} className="fl-sc-dir-chip">
              <input
                type="checkbox"
                checked={selectedDirs.includes(dir)}
                onChange={() => toggleDir(dir)}
              />
              <span>{dir}</span>
            </label>
          ))}
        </div>

        <div className="fl-sc-actions">
          <button
            type="button"
            onClick={() => setRows((prev) => [...prev, createEmptyScaffoldRow()])}
          >
            <PlusIcon size={13} />
            <span>新增行</span>
          </button>
          <button type="button" onClick={() => setShowPaste((v) => !v)}>
            <ClipboardIcon size={14} aria-hidden="true" /> <span>粘贴清单导入</span>
          </button>
          {pubArchive && (
            <button type="button" onClick={() => pubArchive.openPanel('template')}>
              <LayersIcon size={13} />
              <span>管理公共档案模板</span>
            </button>
          )}
        </div>

        {showPaste && (
          <div className="fl-sc-paste-box">
            <textarea
              rows={4}
              aria-label="粘贴物料清单"
              placeholder={'每行一条，制表符或逗号分隔：\n门头拱门\t3000x1200\t2026 新品发布\n签到墙\t4000x2400\t欢迎莅临'}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
            />
            <button type="button" className="primary" onClick={handleImportPaste}>
              <FolderInputIcon size={14} aria-hidden="true" /> 导入为表格行
            </button>
          </div>
        )}

        {dynamicSlots.length > 0 && (
          <div className="fl-sc-globals">
            <span className="fl-sc-label">公共字段：</span>
            {dynamicSlots.map((slot) => (
              <div key={`g:${slot.kind}:${slot.key}`} className="fl-sc-global-item">
                <span>{slot.label}</span>
                <SlotCellInput
                  slot={slot}
                  value={globalValues[slot.key]}
                  assets={assets}
                  palettes={palettes}
                  onChange={(next) => setGlobalValues((prev) => ({ ...prev, [slot.key]: next }))}
                />
              </div>
            ))}
            <button type="button" onClick={handleApplyGlobals}>
              <CopyIcon size={14} aria-hidden="true" /> 填充到全部行
            </button>
          </div>
        )}

        <div className="fl-sc-table-wrap">
          <table className="fl-sc-table">
            <thead>
              <tr>
                <th>启用</th>
                <th><FileTextIcon size={14} aria-hidden="true" /> 格式</th>
                <th><LayersIcon size={14} aria-hidden="true" /> CDR 模板（公共档案）</th>
                <th>输出文件名</th>
                <th>目标目录</th>
                <th>尺寸 (宽×高mm)</th>
                <th>A3内缩放</th>
                {dynamicSlots.map((slot) => (
                  <th key={`${slot.kind}:${slot.key}`}>
                    @{slot.kind}:{slot.key}
                  </th>
                ))}
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`启用 ${row.outputName}`}
                      checked={row.enabled}
                      onChange={(e) => updateRow(row.id, { enabled: e.target.checked })}
                    />
                  </td>
                  <td>
                    <select
                      aria-label="输出格式"
                      value={row.outputFormat}
                      onChange={(e) =>
                        updateRow(row.id, { outputFormat: e.target.value as 'cdr' | 'psd' })
                      }
                    >
                      <option value="cdr">CDR</option>
                      <option value="psd">PSD</option>
                    </select>
                  </td>
                  <td>
                    <select
                      aria-label="CDR 模板"
                      disabled={row.outputFormat !== 'cdr'}
                      value={row.templateId}
                      onChange={(e) => updateRow(row.id, { templateId: e.target.value })}
                    >
                      <option value="">无母版（生成基础框）</option>
                      {templates.map((tpl) => (
                        <option key={tpl.id} value={tpl.id}>
                          {tpl.title}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <input
                      type="text"
                      aria-label="输出文件名"
                      value={row.outputName}
                      onChange={(e) => updateRow(row.id, { outputName: e.target.value })}
                    />
                  </td>
                  <td>
                    <input
                      type="text"
                      aria-label="目标目录"
                      value={row.targetSubdir}
                      onChange={(e) => updateRow(row.id, { targetSubdir: e.target.value })}
                    />
                  </td>
                  <td>
                    <div className="fl-sc-size-cell">
                      <input
                        type="number"
                        aria-label="宽度mm"
                        value={row.widthMm}
                        onChange={(e) => updateRow(row.id, { widthMm: Number(e.target.value) })}
                      />
                      <span>x</span>
                      <input
                        type="number"
                        aria-label="高度mm"
                        value={row.heightMm}
                        onChange={(e) => updateRow(row.id, { heightMm: Number(e.target.value) })}
                      />
                    </div>
                  </td>
                  <td>
                    <input
                      type="checkbox"
                      aria-label="缩放到A3以内"
                      checked={row.fitToA3}
                      onChange={(e) => updateRow(row.id, { fitToA3: e.target.checked })}
                    />
                  </td>
                  {dynamicSlots.map((slot) => (
                    <td key={`${row.id}:${slot.kind}:${slot.key}`}>
                      <SlotCellInput
                        slot={slot}
                        value={row.values[slot.key]}
                        assets={assets}
                        palettes={palettes}
                        onChange={(val) => updateRowValue(row.id, slot.key, val)}
                      />
                    </td>
                  ))}
                  <td>
                    {row.lastResult ? (
                      row.lastResult.ok ? (
                        <span className="fl-sc-ok" title={row.lastResult.outputPath ?? ''}>
                          <CheckIcon size={13} /> 已生成
                        </span>
                      ) : (
                        <span className="fl-sc-err" title={row.lastResult.error ?? ''}>
                          <TriangleAlertIcon size={13} /> 失败
                        </span>
                      )
                    ) : (
                      <span className="fl-sc-muted">待生成</span>
                    )}
                  </td>
                  <td>
                    <div className="fl-sc-row-actions">
                      <button
                        type="button"
                        aria-label={`复制行 ${row.outputName}`}
                        onClick={() => duplicateRow(row)}
                      >
                        <CopyIcon size={12} />
                      </button>
                      <button
                        type="button"
                        aria-label={`删除行 ${row.outputName}`}
                        onClick={() => setRows((prev) => prev.filter((r) => r.id !== row.id))}
                      >
                        <TrashIcon size={12} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="fl-sc-footer">
          <label className="fl-sc-dir-chip">
            <input
              type="checkbox"
              checked={exportPreview}
              onChange={(e) => setExportPreview(e.target.checked)}
            />
            <span>生成 CDR 时同时导出预览 PNG</span>
          </label>
          <div className="fl-sc-footer-right">
            {progressText && <span role="status">{progressText}</span>}
            {!progressText && summary && <span role="status">{summary}</span>}
            <button
              type="button"
              className="primary"
              disabled={running || rows.filter((r) => r.enabled).length === 0}
              onClick={() => void handleGenerate()}
            >
              <PlayIcon size={13} />
              <span>{running ? '生成中…' : '一键批量生成'}</span>
            </button>
          </div>
        </div>
      </div>
    </FloatingPanel>
  );
}
