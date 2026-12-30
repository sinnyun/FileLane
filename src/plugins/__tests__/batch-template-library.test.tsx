import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Context } from 'cordis';
import type { PublicArchiveEntry } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { BatchTemplateLibrary } from '../feature-project-scaffold/components/BatchTemplateLibrary';

const archive: PublicArchiveEntry[] = [{
  id: 'library-A', kind: 'template', title: '三角桌卡', category: '会议物料', tags: ['常用'],
  sourcePath: 'D:/archive/item/template.tdraw', createdAt: '2026', updatedAt: '2026',
  fileMeta: { ext: 'tdraw', widthMm: 200, heightMm: 270, pageCount: 1 },
  templateSlots: [
    { key: 'TPL_FACE', kind: 'frame', label: 'TPL_FACE', pageIndex: 1, layerName: 'TPL_FACE', defaultValue: '' },
    { key: 'TPL_OTHER', kind: 'frame', label: 'TPL_OTHER', pageIndex: 1, layerName: 'TPL_OTHER', defaultValue: '' },
    { key: '人物姓名', kind: 'text', label: '人物姓名', pageIndex: 1, layerName: 'TPL_FACE', defaultValue: '成员' },
    { key: '人物姓名', kind: 'text', label: '人物姓名', pageIndex: 1, layerName: 'TPL_FACE', defaultValue: '成员' },
  ],
}, {
  id: 'library-B', kind: 'template', title: '无分组海报', category: '印刷', tags: [], sourcePath: 'D:/archive/item/poster.tdraw',
  createdAt: '2026', updatedAt: '2026',
}, {
  id:'library-C', kind: 'template', title: '旧模板', category:'CDR', tags:[], sourcePath:'C:/old.cdr',
  createdAt:'2026', updatedAt:'2026',
}];
function setup(native = true) {
  const invoke = vi.fn(async()=> 'data:image/png;base64,cHJldmlldw==');
  const ctx = { bridge: { isTauri: () => native, invoke } } as unknown as Context;
  function Harness() {
    const [selected, setSelected] = useState<{id:string;group:string}|null>(null);
    const [collapsed, setCollapsed] = useState(false);
    return <BatchTemplateLibrary ctx={ctx} templates={archive} chosen={selected} collapsed={collapsed}
      onToggle={()=>setCollapsed(old=>!old)} onChoose={(id,group)=>setSelected({id,group})}/>;
  }
  return {invoke, Harness};
}
afterEach(()=>{cleanup();localStorage.removeItem('filelane.studio.batchTemplateFavorites.v1');});
describe('BatchTemplateLibrary',()=>{
  it('only lists native templates and groups, supports search and persisted group favorites',()=>{
    const {Harness,invoke}=setup();
    const view=render(<Harness/>);
    const area=screen.getByRole('region',{name:'自定义模板库'});
    expect(within(area).getAllByRole('button',{name:/^选择模板 /})).toHaveLength(3);
    expect(screen.queryByRole('button',{name:/旧模板/})).toBeNull();
    const text=screen.getByRole('searchbox',{name:'搜索模板'});
    fireEvent.change(text,{target:{value:'人物姓名'}});
    expect(within(area).getAllByRole('button',{name:/^选择模板 /})).toHaveLength(1);
    fireEvent.click(screen.getByRole('button',{name:'选择模板 三角桌卡 / TPL_FACE'}));
    expect(screen.getByText(/200 × 270 mm.*1 个变量/)).toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'收藏模板 三角桌卡 / TPL_FACE'}));
    fireEvent.change(text,{target:{value:''}});
    fireEvent.click(screen.getByRole('button',{name:/^收藏 \d/}));
    expect(within(area).getAllByRole('button',{name:/^选择模板 /})).toHaveLength(1);
    view.unmount();
    render(<Harness/>);
    expect(screen.getByRole('button',{name:'取消收藏模板 三角桌卡 / TPL_FACE'})).toBeInTheDocument();
  });
  it('supports immediate explicit rendering; exact selected group, image, and collapse',async()=>{
    const {Harness,invoke}=setup();
    render(<Harness/>);
    fireEvent.click(screen.getByRole('button',{name:'选择模板 三角桌卡 / TPL_OTHER'}));
    expect(invoke).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'生成母版缩略图'}));
    await waitFor(()=>expect(screen.getByRole('img',{name:'所选母版实际缩略图'})).toBeInTheDocument());
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.TRACEDRAW_PREVIEW_LAYOUT,expect.objectContaining({
      rows:[expect.objectContaining({groupName:'TPL_OTHER',templatePath:archive[0].sourcePath,values:{}})],
    }));
    fireEvent.click(screen.getByRole('button',{name:'选择模板 无分组海报'}));
    expect(screen.queryByRole('img',{name:'所选母版实际缩略图'})).toBeNull();
    expect(invoke).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button',{name:'收起自定义模板库'}));
    expect(screen.queryByRole('searchbox',{name:'搜索模板'})).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'展开自定义模板库'}));
    expect(screen.getByRole('searchbox',{name:'搜索模板'})).toBeInTheDocument();
  });
  it('automatically requests only the selected mother after a short defer, then reuses the cached thumbnail',async()=>{
    const {Harness,invoke}=setup();render(<Harness/>);
    fireEvent.click(screen.getByRole('button',{name:'选择模板 三角桌卡 / TPL_FACE'}));
    expect(invoke).not.toHaveBeenCalled();
    await waitFor(()=>expect(screen.getByRole('img',{name:'所选母版实际缩略图'})).toBeInTheDocument(),{timeout:2500});
    expect(invoke).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button',{name:'收起自定义模板库'}));
    fireEvent.click(screen.getByRole('button',{name:'展开自定义模板库'}));
    expect(screen.getByRole('img',{name:'所选母版实际缩略图'})).toBeInTheDocument();
    expect(invoke).toHaveBeenCalledTimes(1);
  });
  it('does not offer a fake render when TraceDraw desktop bridge is unavailable',()=>{
    const {Harness,invoke}=setup(false);
    render(<Harness/>);
    fireEvent.click(screen.getByRole('button',{name:'选择模板 无分组海报'}));
    expect(screen.getByRole('button',{name:'生成母版缩略图'})).toBeDisabled();
    expect(screen.getByText('母版缩略图需要桌面端 TraceDraw')).toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalled();
  });
});
