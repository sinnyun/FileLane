import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { TemplateSlotDescriptor, PublicArchiveEntry } from '@shared/domain';
import { TemplateVariableGrid } from '../feature-project-scaffold/components/TemplateVariableGrid';
import type { ScaffoldRow } from '../feature-project-scaffold/types';

const slot = (key: string, kind: TemplateSlotDescriptor['kind']): TemplateSlotDescriptor =>
  ({ key, kind, label: key, pageIndex: 1, layerName: 'CUSTOM', defaultValue: '' });
const row = (id: string, values: ScaffoldRow['values'] = {}): ScaffoldRow => ({
  id, outputName: id, values, enabled: true, outputFormat: 'tracedraw', layout: 'archive',
  groupName: 'CUSTOM', templateId: 'custom', targetSubdir: '', widthMm: 100, heightMm: 50,
  dpi: 150, fitToA3: false, paletteColors: [],
});
const image = (id:string, sourcePath:string):PublicArchiveEntry => ({
  id, sourcePath, title:id, kind:'asset', category:'', tags:[],createdAt:'',updatedAt:'',
});
const slots = [slot('CUSTOM','frame'), slot('活动主题','text'), slot('动态图片','image'),
  slot('活动主题','text'), slot('强调色','color'), slot('显示副标题','toggle')];
const assets = [image('现有 Logo','D:/Logo.png'), image('非图片','D:/file.txt')];

afterEach(cleanup);

describe('template variable grid', () => {
  it('deduplicates variables by real key, keeps types and row-scoped labels, edits actual rows', () => {
    function Harness() {
      const [rows,setRows]=useState([row('one'),row('two',{'动态图片':'D:/Pasted.png'})]);
      const [selectedId,select]=useState('one');
      const update=(id:string,patch:Partial<ScaffoldRow>)=>setRows(prev=>prev.map(r=>r.id===id?{...r,...patch}:r));
      return <><TemplateVariableGrid {...{ rows, selectedId, slots, assets, palettes:[], select, update }}
        setValue={(id,key,value)=>setRows(prev=>prev.map(r=>r.id===id?{...r,values:{...r.values,[key]:value}}:r))}
        add={()=>setRows(prev=>[...prev,row('three')])} remove={id=>setRows(prev=>prev.filter(r=>r.id!==id))}/>
        <output aria-label="选中行">{selectedId}</output><output aria-label="实际数据">{JSON.stringify(rows)}</output></>;
    }
    render(<Harness/>);
    const table=screen.getByRole('table',{name:'模板变量表'});
    expect(within(table).getAllByRole('columnheader',{name:/活动主题/})).toHaveLength(1);
    expect(within(table).queryByRole('columnheader',{name:/CUSTOM/})).toBeNull();
    expect(within(table).getByLabelText('第 2 行 动态图片 素材选择')).toHaveValue('D:/Pasted.png');
    expect(within(table).queryByRole('option',{name:'非图片'})).toBeNull();
    const text=within(table).getByLabelText('第 2 行 活动主题');
    fireEvent.focus(text);
    expect(screen.getByLabelText('选中行')).toHaveTextContent('two');
    fireEvent.change(text,{target:{value:'大会'}});
    fireEvent.change(within(table).getByLabelText('第 2 行 动态图片 素材选择'),{target:{value:'D:/Logo.png'}});
    fireEvent.change(within(table).getByLabelText('第 2 行 强调色 色值'),{target:{value:'#aa00bb'}});
    fireEvent.click(within(table).getByLabelText('第 2 行 显示副标题'));
    fireEvent.click(within(table).getByLabelText('启用第 1 行'));
    const state=JSON.parse(screen.getByLabelText('实际数据').textContent!);
    expect(state[0].enabled).toBe(false);
    expect(state[1].values).toEqual({'活动主题':'大会','动态图片':'D:/Logo.png','强调色':'#aa00bb','显示副标题':true});
    expect(within(table).getByLabelText('第 1 行 活动主题')).toHaveValue('');
    fireEvent.click(screen.getByRole('button',{name:'添加一行'}));
    expect(within(table).getByLabelText('第 3 行 活动主题')).toBeVisible();
    fireEvent.click(within(table).getByRole('button',{name:'删除第 3 行'}));
    expect(within(table).queryByLabelText('第 3 行 活动主题')).toBeNull();
  });

  it('updates columns when the selected custom template changes without independent row data', () => {
    const selected=row('one');
    const props = { rows:[selected],selectedId:'one',assets:[],palettes:[],select:vi.fn(),update:vi.fn(),
      setValue:vi.fn(),add:vi.fn(),remove:vi.fn() };
    const {rerender}=render(<TemplateVariableGrid {...props} slots={[slot('活动主题','text')]}/>);
    expect(screen.getByLabelText('第 1 行 活动主题')).toBeVisible();
    rerender(<TemplateVariableGrid {...props} slots={[slot('任意新变量','text')]}/>);
    expect(screen.queryByLabelText('第 1 行 活动主题')).toBeNull();
    fireEvent.change(screen.getByLabelText('第 1 行 任意新变量'),{target:{value:'自定义'}});
    expect(props.setValue).toHaveBeenCalledWith('one','任意新变量','自定义');
  });
});

describe('template variable grid multi-selection and resizing', () => {
  it('keeps selected rows separate from generation-enabled rows and batch applies typed values in one call', () => {
    function Harness(){
      const [chosen,setChosen]=useState<string[]>([]);
      const [rows,setRows]=useState([row('one'),{...row('two'),enabled:false},row('three')]);
      const [active,setActive]=useState('one');
      const [result,setResult]=useState('');
      return <><TemplateVariableGrid rows={rows} slots={slots} selectedId={active}
        assets={assets} palettes={[]} select={setActive} selectedRows={chosen} onSelectRows={setChosen}
        update={(id,patch)=>setRows(list=>list.map(r=>r.id===id?{...r,...patch}:r))}
        setValue={vi.fn()} add={vi.fn()} remove={vi.fn()}
        batchSetValue={(ids,key,value)=>{
          setRows(list=>list.map(r=>ids.includes(r.id)?{...r,values:{...r.values,[key]:value}}:r));
          setResult(JSON.stringify([ids,key,value]));
        }}/>
        <output aria-label="批量回写">{result}</output></>;
    }
    render(<Harness/>);
    const table=screen.getByRole('table',{name:'模板变量表'});
    const all=within(table).getByLabelText('选择全部行') as HTMLInputElement;
    fireEvent.click(within(table).getByLabelText('选择第 1 行'));
    expect(all.indeterminate).toBe(true);
    fireEvent.click(within(table).getByLabelText('选择第 2 行'));
    expect(within(table).getByLabelText('启用第 2 行')).not.toBeChecked();
    const variable=screen.getByLabelText('批量修改变量');
    fireEvent.change(variable,{target:{value:'动态图片'}});
    fireEvent.change(screen.getByLabelText('批量 动态图片 素材选择'),{target:{value:'D:/Logo.png'}});
    fireEvent.click(screen.getByRole('button',{name:'应用到选中行'}));
    expect(JSON.parse(screen.getByLabelText('批量回写').textContent!)).toEqual([['one','two'],'动态图片','D:/Logo.png']);
    expect(within(table).getByLabelText('第 2 行 动态图片 素材选择')).toHaveValue('D:/Logo.png');
    expect(within(table).getByLabelText('第 3 行 动态图片 素材选择')).toHaveValue('');
    expect(within(table).getByLabelText('启用第 2 行')).not.toBeChecked();
    fireEvent.click(all);
    expect(all).toBeChecked();
    expect(within(table).getByLabelText('选择第 3 行')).toBeChecked();
    fireEvent.click(screen.getByRole('button',{name:'取消选择'}));
    expect(all).not.toBeChecked();
    expect(screen.queryByLabelText('批量修改变量')).toBeNull();
  });

  it('marks missing values but does not mistake false for missing; resizes columns with keyboard', () => {
    const props={rows:[row('one',{'显示副标题':false})],selectedId:'one',
      slots:[{...slot('缺省字段','text'),defaultValue:'母版值'},slot('显示副标题','toggle')],
      assets:[],palettes:[],select:vi.fn(),update:vi.fn(),setValue:vi.fn(),add:vi.fn(),remove:vi.fn()};
    render(<TemplateVariableGrid {...props}/>);
    expect(screen.getByRole('columnheader',{name:/缺省字段/})).toHaveTextContent('1 行未填写');
    expect(screen.getByRole('columnheader',{name:/显示副标题/})).toHaveTextContent('0 行未填写');
    expect(screen.getByText('默认值')).toHaveAttribute('title','母版值');
    const handle=screen.getByRole('separator',{name:'调整缺省字段列宽'});
    expect(handle).toHaveAttribute('aria-valuenow','155');
    fireEvent.keyDown(handle,{key:'ArrowRight'});
    expect(handle).toHaveAttribute('aria-valuenow','163');
    fireEvent.keyDown(handle,{key:'ArrowLeft',shiftKey:true});
    expect(handle).toHaveAttribute('aria-valuenow','131');
    fireEvent.keyDown(handle,{key:'Home'});
    expect(handle).toHaveAttribute('aria-valuenow','110');
    fireEvent.keyDown(handle,{key:'End'});
    expect(handle).toHaveAttribute('aria-valuenow','640');
  });
});
