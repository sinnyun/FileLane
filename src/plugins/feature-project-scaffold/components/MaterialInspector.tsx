import type { RefObject } from 'react';
import { FileTextIcon, LayersIcon, SettingsIcon } from '@shared/icons';
import type { PublicArchiveEntry } from '@shared/domain';
import type { ScaffoldRow } from '../types';
import { isNativeTemplate, rowSlots, usesArchive } from '../logic/tableModel';
import { SlotCellInput } from './SlotCellInput';

export function MaterialInspector({ row, templates, assets, palettes, standalone, saveToProject, setSaveToProject, exportPreview,
  setExportPreview, update, setValue, inputRoot, openTemplates }: {
  row: ScaffoldRow; templates: readonly PublicArchiveEntry[]; assets: readonly PublicArchiveEntry[];
  palettes: readonly PublicArchiveEntry[]; standalone: boolean; saveToProject: boolean; setSaveToProject: (v: boolean) => void;
  exportPreview: boolean; setExportPreview: (v: boolean) => void; update: (p: Partial<ScaffoldRow>) => void;
  setValue: (key: string, value: string | number | boolean) => void; inputRoot: RefObject<HTMLDivElement | null>;
  openTemplates?: () => void;
}) {
  const isTd = row.outputFormat === 'tracedraw', cdr = row.outputFormat === 'cdr';
  const archive = usesArchive(row);
  const template = templates.find(t => t.id === row.templateId);
  const slots = Array.from(new Map(rowSlots(row, template).map(s => [JSON.stringify([s.kind,s.key]), s])).values());
  const fieldAssets = isTd ? assets.filter(a => /\.(png|jpe?g|bmp|webp|gif)$/i.test(a.sourcePath ?? '')) : assets;
  return <div className="sc-inspector-body" ref={inputRoot}>
    <label className="sc-field"><span>物料名称</span>
      <input type="text" aria-label="输出文件名" value={row.outputName} onChange={e => update({ outputName: e.target.value })}/>
    </label>
    <label className="sc-field"><span>输出格式</span>
      <select aria-label="输出格式" value={row.outputFormat} onChange={e => update({
        outputFormat: e.target.value as ScaffoldRow['outputFormat'], templateId:'', layout:'blank', groupName:'平面物料',
      })}><option value="cdr">CorelDRAW · CDR</option><option value="psd">Photoshop · PSD</option>
        <option value="tracedraw">TraceDraw · TDRAW</option></select></label>
    {(archive || cdr) && <div className="sc-field"><div className="sc-label-line"><span>档案母版</span>
      {openTemplates && <button type="button" className="sc-link" onClick={openTemplates} aria-label="管理公共档案模板"><LayersIcon size={13}/>模板库</button>}</div>
      {archive ? <select aria-label="TraceDraw 母版" value={JSON.stringify([row.templateId,row.groupName])}
        onChange={e => {const [templateId, groupName] = JSON.parse(e.target.value); update({templateId,groupName});}}>
        <option value='["",""]'>选择 .tdraw 母版…</option>
        {templates.filter(isNativeTemplate).flatMap(t => {
          const groups = (t.templateSlots ?? []).filter(s => s.kind === 'frame').map(s => s.key);
          return (groups.length ? groups : ['']).map(group => <option key={JSON.stringify([t.id,group])} value={JSON.stringify([t.id,group])}>
            {[t.title,group].filter(Boolean).join(' / ')}</option>);})}
      </select> : <select aria-label="CDR 模板" value={row.templateId} onChange={e => update({ templateId:e.target.value })}>
        <option value="">无母版（生成基础框）</option>{templates.filter(t => !isNativeTemplate(t)).map(t => <option key={t.id} value={t.id}>{t.title}</option>)}</select>}
    </div>}
    {!archive && <div className="sc-field"><span>画稿尺寸 <small>mm</small></span><div className="sc-size-pair">
      {([['widthMm','宽度mm','宽'],['heightMm','高度mm','高']] as const).map(([key,aria,label]) =>
        <label key={key}><span>{label}</span><input type="number" min=".01" step="any" aria-label={aria}
          value={row[key] || ''} onChange={e => update({[key]:Number(e.target.value)})}/></label>)}</div></div>}
    {row.outputFormat === 'psd' && <label className="sc-field"><span>分辨率 · DPI</span>
      <input type="number" aria-label="PSD 分辨率" min="1" step="1" value={row.dpi || ''}
        onChange={e => update({dpi:Number(e.target.value)})}/></label>}
    {cdr && <label className="sc-check"><input type="checkbox" aria-label="缩放到A3以内" checked={row.fitToA3}
      onChange={e => update({fitToA3:e.target.checked})}/>缩放到 A3 以内</label>}
    {slots.length > 0 && <section className="sc-inspector-section" aria-label="版式字段"><h4><FileTextIcon size={14}/>版式字段</h4>
      {slots.map(s => <div className="sc-field" key={s.kind+':'+s.key} data-sc-slot={s.key}><span>{s.label}</span>
        <SlotCellInput slot={s} value={row.values[s.key]} assets={fieldAssets} palettes={palettes}
          onChange={v => setValue(s.key,v)}/></div>)}
    </section>}
    <details className="sc-details sc-output"><summary><SettingsIcon size={14}/>输出设置</summary>
      {standalone && <small>单页文件保存到工作台下方所选文件夹，不写入项目。</small>}
      {!standalone && isTd && <label className="sc-check"><input type="checkbox" checked={saveToProject}
        onChange={e => setSaveToProject(e.target.checked)}/>后台保存到项目（.tdraw）</label>}
      {!standalone && isTd && <small>{saveToProject ? '本批 TraceDraw 物料在后台保存，不打开窗口。' : '生成时将使用 TraceDraw 窗口。实际预览始终在后台运行。'}</small>}
      {!standalone && <label className="sc-field"><span>目标目录</span><input type="text" aria-label="目标目录" disabled={isTd && !archive && !saveToProject}
        value={isTd && !archive && !saveToProject ? '' : row.targetSubdir} placeholder="手动保存"
        onChange={e => update({targetSubdir:e.target.value})}/></label>}
      {cdr && <label className="sc-check"><input type="checkbox" checked={exportPreview}
        onChange={e => setExportPreview(e.target.checked)}/>同时导出 CDR 预览 PNG（本批）</label>}
    </details>
  </div>;
}
