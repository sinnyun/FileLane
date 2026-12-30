import { useEffect, useRef } from 'react';
import type { PublicArchiveEntry, TemplateSlotDescriptor, TemplateSlotKind } from '@shared/domain';
import { PlusIcon, TrashIcon } from '@shared/icons';
import type { ScaffoldRow } from '../types';
import { SlotCellInput } from './SlotCellInput';
import './TemplateVariableGrid.css';

interface TemplateVariableGridProps {
  rows: ScaffoldRow[];
  selectedId: string;
  slots: TemplateSlotDescriptor[];
  assets: readonly PublicArchiveEntry[];
  palettes: readonly PublicArchiveEntry[];
  select: (id: string) => void;
  update: (id: string, patch: Partial<ScaffoldRow>) => void;
  setValue: (id: string, key: string, value: string | number | boolean) => void;
  add: () => void;
  remove: (id: string) => void;
}

const kinds: Record<TemplateSlotKind, string> = {
  text: '文本', image: '图片', color: '填充色', stroke: '描边色',
  toggle: '显隐', size: '尺寸', frame: '样式组',
};

/** This table is a projection of the workbench's real rows, not another editable data store. */
export function TemplateVariableGrid({
  rows, selectedId, slots, assets, palettes, select, update, setValue, add, remove,
}: TemplateVariableGridProps) {
  const selectedRow = useRef<HTMLTableRowElement>(null);
  const columns = Array.from(new Map(slots.filter(s => s.kind !== 'frame').map(s => [s.key, s])).values());
  const imageAssets = assets.filter(asset => !asset.fileMeta?.isDirectory && /\.(png|jpe?g|bmp|webp|gif)$/i.test(asset.sourcePath ?? ''));
  useEffect(() => {
    selectedRow.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [selectedId]);

  const selectedCount = rows.filter(r => r.enabled).length;
  return <section className="sc-variable-grid" aria-label="模板变量编辑">
    <header className="sc-variable-grid-bar">
      <div><strong>模板变量</strong><small>{columns.length} 个变量 · {selectedCount}/{rows.length} 行启用</small></div>
      <button type="button" onClick={add} disabled={rows.length >= 200}><PlusIcon size={14}/>添加一行</button>
    </header>
    <div className="sc-variable-grid-scroll">
      <table aria-label="模板变量表">
        <thead><tr>
          <th scope="col" className="sc-var-number">行</th>
          <th scope="col" className="sc-var-output">输出文件名</th>
          {columns.map(slot => <th key={slot.key} scope="col">
            <span title={slot.key}>{slot.key}</span><small>{kinds[slot.kind]}</small>
          </th>)}
          <th scope="col" className="sc-var-action">操作</th>
        </tr></thead>
        <tbody>{rows.map((row, i) => {
          const label = '第 ' + (i + 1) + ' 行';
          const isSelected = row.id === selectedId;
          return <tr key={row.id} ref={isSelected ? selectedRow : undefined}
            className={isSelected ? 'is-selected' : undefined}
            onClick={() => { if (!isSelected) select(row.id); }}
            onFocus={() => { if (!isSelected) select(row.id); }}>
            <th scope="row" className="sc-var-number">
              <label title="启用或排除这一行">
                <input type="checkbox" aria-label={'启用' + label} checked={row.enabled}
                  onChange={e => update(row.id, { enabled: e.target.checked })}/>{i + 1}
              </label>
            </th>
            <td className="sc-var-output"><input type="text" aria-label={label + ' 输出文件名'}
              value={row.outputName} onChange={e => update(row.id, { outputName: e.target.value })}/></td>
            {columns.map(slot => {
              const value = row.values[slot.key];
              const assignedImage = slot.kind === 'image' && typeof value === 'string' && value && !imageAssets.some(a => a.sourcePath === value);
              const cellAssets = assignedImage ? [...imageAssets, {
                id: 'current-image', kind: 'asset' as const, title: String(value).split(/[\\/]/).pop() || String(value),
                category: '', tags: [], sourcePath: String(value), createdAt: '', updatedAt: '',
              }] : imageAssets;
              return <td key={slot.key} title={slot.key}>
                <SlotCellInput slot={{ ...slot, label: label + ' ' + slot.key }} value={value}
                  assets={cellAssets} palettes={palettes} onChange={v => setValue(row.id, slot.key, v)}/>
              </td>;
            })}
            <td className="sc-var-action"><button type="button" aria-label={'删除' + label} title={'删除' + label}
              onClick={e => {e.stopPropagation();remove(row.id);}}><TrashIcon size={14}/></button></td>
          </tr>;
        })}</tbody>
      </table>
      {!rows.length && <div className="sc-var-empty">添加一行或粘贴清单以填入模板变量。</div>}
    </div>
    <div className="sc-var-note"><small>同名变量只显示一列，生成时替换样式组内所有同名位置。选择一行可查看其物料；取消勾选可暂不生成。</small></div>
  </section>;
}
