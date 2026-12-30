import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { PublicArchiveEntry, TemplateSlotDescriptor, TemplateSlotKind } from '@shared/domain';
import { CopyIcon, PlusIcon, TrashIcon, XIcon } from '@shared/icons';
import type { ScaffoldRow } from '../types';
import { SlotCellInput } from './SlotCellInput';
import './TemplateVariableGrid.css';

type CellValue = string | number | boolean;
interface TemplateVariableGridProps {
  rows: ScaffoldRow[];
  selectedId: string;
  slots: TemplateSlotDescriptor[];
  assets: readonly PublicArchiveEntry[];
  palettes: readonly PublicArchiveEntry[];
  select: (id: string) => void;
  update: (id: string, patch: Partial<ScaffoldRow>) => void;
  setValue: (id: string, key: string, value: CellValue) => void;
  add: () => void;
  remove: (id: string) => void;
  selectedRows?: readonly string[];
  onSelectRows?: (ids: string[]) => void;
  batchSetValue?: (ids: string[], key: string, value: CellValue) => void;
  recordLabel?:string;
}

const kinds: Record<TemplateSlotKind, string> = {
  text: '文本', image: '图片', color: '填充色', stroke: '描边色',
  toggle: '显隐', size: '尺寸', frame: '样式组',
};
const MIN_WIDTH = 110;
const MAX_WIDTH = 640;
const OUTPUT = ':output';
const slotWidthKey = (key: string) => ':slot:' + key;
const clamp = (n: number) => Math.round(Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, n)));
const isMissing = (value: CellValue | undefined) => value == null || typeof value === 'string' && !value.trim();

function imageOptions(assets: PublicArchiveEntry[], slot: TemplateSlotDescriptor, value: CellValue | undefined) {
  return slot.kind === 'image' && typeof value === 'string' && value && !assets.some(a => a.sourcePath === value)
    ? [...assets, { id: 'current-image', kind: 'asset' as const, title: value.split(/[\\/]/).pop() || value,
        category: '', tags: [], sourcePath: value, createdAt: '', updatedAt: '' }]
    : assets;
}

/** Table values always project the workbench's real rows; selection is separate from generation inclusion. */
export function TemplateVariableGrid({
  rows, selectedId, slots, assets, palettes, select, update, setValue, add, remove, selectedRows, onSelectRows, batchSetValue, recordLabel='输出文件名',
}: TemplateVariableGridProps) {
  const selectedRow = useRef<HTMLTableRowElement>(null);
  const selectAll = useRef<HTMLInputElement>(null);
  const [localSelection, setLocalSelection] = useState<string[]>([]);
  const [widths, setWidths] = useState<Record<string, number>>({});
  const [batchKey, setBatchKey] = useState('');
  const [batchValue, setBatchValue] = useState<CellValue>();
  const [feedback, setFeedback] = useState('');
  const drag = useRef<{ key: string; x: number; width: number; pointer: number } | undefined>(undefined);
  const columns = Array.from(new Map(slots.filter(s => s.kind !== 'frame').map(s => [s.key, s])).values());
  const imageAssets = assets.filter(asset => !asset.fileMeta?.isDirectory && /\.(png|jpe?g|bmp|webp|gif)$/i.test(asset.sourcePath ?? ''));
  const selectedSet = new Set(selectedRows ?? localSelection);
  const selectedIds = rows.filter(row => selectedSet.has(row.id)).map(row => row.id);
  const all = rows.length > 0 && selectedIds.length === rows.length;
  const selectedCount = rows.filter(r => r.enabled).length;
  const batchSlot = columns.find(s => s.key === batchKey);
  const changeSelection = (next: string[]) => {
    if (selectedRows === undefined) setLocalSelection(next);
    onSelectRows?.(next);
    setFeedback('');
  };

  useEffect(() => {
    selectedRow.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [selectedId]);
  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = !!selectedIds.length && !all;
  }, [selectedIds.length, all]);

  const widthFor = (key: string) => widths[key] ?? (key === OUTPUT ? 170 : 155);
  const resize = (key: string, width: number) => setWidths(prev => ({ ...prev, [key]: clamp(width) }));
  const startResize = (e: PointerEvent<HTMLSpanElement>, key: string) => {
    if (e.button !== 0) return;
    e.preventDefault();
    drag.current = { key, x: e.clientX, width: widthFor(key), pointer: e.pointerId };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const moveResize = (e: PointerEvent<HTMLSpanElement>) => {
    const active = drag.current;
    if (active?.pointer === e.pointerId) resize(active.key, active.width + e.clientX - active.x);
  };
  const endResize = (e: PointerEvent<HTMLSpanElement>) => {
    if (drag.current?.pointer !== e.pointerId) return;
    drag.current = undefined;
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };
  const resizeHandle = (key: string, label: string) => <span role="separator" aria-label={'调整'+label+'列宽'}
    aria-orientation="vertical" aria-valuemin={MIN_WIDTH} aria-valuemax={MAX_WIDTH} aria-valuenow={widthFor(key)}
    title="拖动调整列宽；方向键微调，Home/End 最小/最大" tabIndex={0} className="sc-var-resizer"
    onPointerDown={e=>startResize(e,key)} onPointerMove={moveResize} onPointerUp={endResize}
    onPointerCancel={endResize} onLostPointerCapture={()=>{drag.current=undefined;}}
    onKeyDown={e=>{
      const delta=e.shiftKey?32:8;
      if (e.key==='ArrowLeft') resize(key,widthFor(key)-delta);
      else if(e.key==='ArrowRight') resize(key,widthFor(key)+delta);
      else if(e.key==='Home') resize(key,MIN_WIDTH);
      else if(e.key==='End') resize(key,MAX_WIDTH);
      else return;
      e.preventDefault();e.stopPropagation();
    }}/>;
  const applyBatch = () => {
    if (batchValue===undefined || !batchSlot || !selectedIds.length) return;
    if (batchSetValue) batchSetValue(selectedIds,batchSlot.key,batchValue);
    else selectedIds.forEach(id=>setValue(id,batchSlot.key,batchValue));
    setFeedback('已更新 '+selectedIds.length+' 行的「'+batchSlot.key+'」');
  };

  return <section className="sc-variable-grid" aria-label="模板变量编辑">
    <header className="sc-variable-grid-bar">
      <div><strong>模板变量</strong><small>{columns.length} 个变量 · {selectedCount}/{rows.length} 行启用</small></div>
      <button type="button" onClick={add} disabled={rows.length >= 200}><PlusIcon size={14}/>添加一行</button>
    </header>
    {selectedIds.length>0 && <div className="sc-var-batch" role="group" aria-label="选中行批量编辑">
      <strong>已选 {selectedIds.length} 行</strong>
      <select aria-label="批量修改变量" value={batchSlot?.key ?? ''} onChange={e=>{setBatchKey(e.target.value);setBatchValue(undefined);setFeedback('');}}>
        <option value="">选择要修改的变量…</option>
        {columns.map(s=><option key={s.key} value={s.key}>{s.key}</option>)}
      </select>
      {batchSlot && <div className="sc-var-batch-value">
        <SlotCellInput slot={{...batchSlot,label:'批量 '+batchSlot.key}} value={batchValue}
          assets={imageOptions(imageAssets,batchSlot,batchValue)} palettes={palettes} onChange={value=>{setBatchValue(value);setFeedback('');}}/>
      </div>}
      <button type="button" disabled={!batchSlot || batchValue===undefined} onClick={applyBatch}><CopyIcon size={14}/>应用到选中行</button>
      <button type="button" onClick={()=>changeSelection([])}><XIcon size={14}/>取消选择</button>
      {feedback && <small role="status">{feedback}</small>}
    </div>}
    <div className="sc-variable-grid-scroll">
      <table aria-label="模板变量表" style={{width:160+widthFor(OUTPUT)+columns.reduce((n,s)=>n+widthFor(slotWidthKey(s.key)),0)}}>
        <colgroup><col className="sc-var-checkcol"/><col className="sc-var-enablecol"/>
          <col style={{width:widthFor(OUTPUT)}}/>{columns.map(s=><col key={s.key} style={{width:widthFor(slotWidthKey(s.key))}}/>)}
          <col className="sc-var-actioncol"/></colgroup>
        <thead><tr>
          <th scope="col" className="sc-var-number"><label title="选择用于批量修改的行">
            <input ref={selectAll} type="checkbox" aria-label="选择全部行" checked={all} disabled={!rows.length}
             onChange={e=>changeSelection(e.target.checked?rows.map(r=>r.id):[])}/>选择</label></th>
          <th scope="col" className="sc-var-enable" title="勾选表示参与生成，与多选编辑无关">生成</th>
          <th scope="col" className="sc-var-output" title={recordLabel==='记录名称'?'仅用于识别该行；整页文件独立命名':recordLabel}>{recordLabel}{resizeHandle(OUTPUT,recordLabel)}</th>
          {columns.map(slot => <th key={slot.key} scope="col">
            <span title={slot.key}>{slot.key}</span>
            <small>{kinds[slot.kind]} · {rows.filter(r=>isMissing(r.values[slot.key])).length} 行未填写</small>
            {resizeHandle(slotWidthKey(slot.key),slot.key)}
          </th>)}
          <th scope="col" className="sc-var-action">操作</th>
        </tr></thead>
        <tbody>{rows.map((row, i) => {
          const label = '第 ' + (i + 1) + ' 行';
          const isSelected = row.id === selectedId, isChecked = selectedSet.has(row.id);
          return <tr key={row.id} ref={isSelected ? selectedRow : undefined}
            className={[isSelected?'is-selected':'',isChecked?'is-batch-selected':''].filter(Boolean).join(' ')}
            onClick={() => { if (!isSelected) select(row.id); }}
            onFocus={() => { if (!isSelected) select(row.id); }}>
            <th scope="row" className="sc-var-number"><label>
              <input type="checkbox" aria-label={'选择' + label} checked={isChecked}
                onChange={e=>changeSelection(e.target.checked?[...selectedIds,row.id]:selectedIds.filter(id=>id!==row.id))}/>{i + 1}
            </label></th>
            <td className="sc-var-enable" title="启用或排除这一行">
              <input type="checkbox" aria-label={'启用' + label} checked={row.enabled}
                onChange={e => update(row.id, { enabled: e.target.checked })}/>
            </td>
            <td className="sc-var-output"><input type="text" aria-label={label + ' '+recordLabel}
              value={row.outputName} onChange={e => update(row.id, { outputName: e.target.value })}/></td>
            {columns.map(slot => {
              const value = row.values[slot.key], missing = isMissing(value);
              return <td key={slot.key} title={slot.key} className={missing?'sc-var-missing':undefined}>
                <SlotCellInput slot={{ ...slot, label: label + ' ' + slot.key }} value={value}
                  assets={imageOptions(imageAssets,slot,value)} palettes={palettes} onChange={v => setValue(row.id, slot.key, v)}/>
                {missing && <small className="sc-var-missing-note" title={slot.defaultValue || '此字段未输入，将沿用母版配置'}>{slot.defaultValue?'默认值':'未填写 · 母版'}</small>}
              </td>;
            })}
            <td className="sc-var-action"><button type="button" aria-label={'删除' + label} title={'删除' + label}
              onClick={e => {e.stopPropagation();if(isChecked) changeSelection(selectedIds.filter(id=>id!==row.id));remove(row.id);}}><TrashIcon size={14}/></button></td>
          </tr>;
        })}</tbody>
      </table>
      {!rows.length && <div className="sc-var-empty">添加一行或粘贴清单以填入模板变量。</div>}
    </div>
    <div className="sc-var-note"><small>「选择」用于一起修改变量，「生成」决定实际输出；未填写变量沿用母版，同名变量会同时替换。</small></div>
  </section>;
}
