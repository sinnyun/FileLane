import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileBrowserView } from '../file-browser/components/FileBrowserView';
import type { FileBrowserItem } from '../file-browser/types';

class MeasuredObserver {
  static targets=new Map<Element,MeasuredObserver>();
  private readonly callback:ResizeObserverCallback;
  constructor(callback:ResizeObserverCallback){this.callback=callback;}
  observe(el:Element){MeasuredObserver.targets.set(el,this);}
  unobserve(el:Element){MeasuredObserver.targets.delete(el);}
  disconnect(){for(const [el,owner] of MeasuredObserver.targets)if(owner===this)MeasuredObserver.targets.delete(el);}
  report(el:Element,width:number){this.callback([{target:el,contentRect:new DOMRect(0,0,width,20)} as ResizeObserverEntry],
    this as unknown as ResizeObserver);}
}
function resize(el:HTMLElement,width:number){
  const observer=MeasuredObserver.targets.get(el);
  expect(observer).toBeDefined();
  observer!.report(el,width);
}
beforeEach(()=>{
  vi.stubGlobal('ResizeObserver',MeasuredObserver);
  const ctx={font:'',measureText:(s:string)=>({width:Array.from(s).length*8})};
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockImplementation((()=>ctx) as never);
});
afterEach(()=>{
  cleanup();MeasuredObserver.targets.clear();vi.unstubAllGlobals();vi.restoreAllMocks();
});

const names=['前缀年度项目👩‍🎨international-design-proof-approved-final-version.png',
  'README-跨语言混合文件名称👨‍👩‍👧‍👦long-release-最终确认'];
const items:FileBrowserItem[]=names.map((name,i)=>({
  id:'D:/test/'+name,path:'D:/test/'+name,name,isDir:false,size:12,mtimeMs:0,
  ext:i?'':'png',category:i?'document':'image',
}));

describe('display-only measured filenames in the actual file browser',()=>{
  it.each(['details','grid','list','masonry','justified'] as const)(
    'fits %s display width while retaining the real path, tooltip, keyboard rename and full label when widened',async viewMode=>{
      const onSelectionChange=vi.fn(),onRenameItem=vi.fn();
      const view=render(<FileBrowserView items={items} viewMode={viewMode} marqueeEnabled
        onSelectionChange={onSelectionChange} onRenameItem={onRenameItem}/>);
      const pane=view.container.querySelector<HTMLElement>('.fl-fb-scroll')!;
      const itemNode=(name:string)=>Array.from(pane.querySelectorAll<HTMLElement>('[data-marquee-key]'))
        .find(el=>el.dataset.marqueeKey==='D:/test/'+name)!;
      const label=(name:string)=>itemNode(name).querySelector<HTMLElement>('.fl-middle-ellipsis')!;
      for(const name of names){
        const el=label(name);
        expect(el.title).toBe(name);
        expect(el.getAttribute('aria-label')).toBe(name);
        resize(el,168); // Actual measured content width, not a character-count limit.
        await waitFor(()=>expect(el.textContent).toContain('…'));
        const text=el.textContent!;
        expect(text.startsWith(name[0]!)).toBe(true);
        expect(text.endsWith(name===names[0]?'.png':'确认')).toBe(true);
        expect(Array.from(text).length*8).toBeLessThanOrEqual(168);
        expect(itemNode(name).dataset.marqueeKey).toBe('D:/test/'+name);
      }
      // Click visually shortened label -> existing selection resolves full file path.
      fireEvent.click(label(names[0]!));
      expect(onSelectionChange).toHaveBeenLastCalledWith(new Set([items[0]!.id]),[items[0]]);
      fireEvent.keyDown(pane,{key:'F2'});
      const rename=await within(itemNode(names[0]!)).findByDisplayValue(names[0]!);
      expect(rename).toBeInstanceOf(HTMLInputElement);
      fireEvent.keyDown(rename,{key:'Escape'});
      expect(onRenameItem).not.toHaveBeenCalled();
      await waitFor(()=>expect(label(names[0]!)).toBeTruthy());
      for(const name of names){
        const el=label(name);
        resize(el,2000);
        await waitFor(()=>expect(el.textContent).toBe(name));
      }
    });
});

it('details keeps all metadata columns and a narrow measured name readable with full original metadata tooltips',async()=>{
  const dated={...items[0]!,mtimeMs:1700000000000,ext:'png',size:1048576,badge:'状态标签'};
  const view=render(<FileBrowserView items={[dated]} viewMode="details" marqueeEnabled/>);
  const table=view.container.querySelector<HTMLTableElement>('.fl-fb-details-table')!;
  expect(table.querySelectorAll('thead th')).toHaveLength(4);
  expect(table.querySelector('thead th:first-child')).toHaveClass('fl-fb-col-name');
  const row=table.querySelector('tbody tr')!;
  const label=row.querySelector<HTMLElement>('.fl-fb-row-name.fl-middle-ellipsis')!;
  resize(label,96);
  await waitFor(()=>expect(label.textContent).toContain('…'));
  expect(label.textContent?.startsWith(dated.name[0]!)).toBe(true);
  expect(label.textContent?.endsWith('.png')).toBe(true);
  expect(label.title).toBe(dated.name);
  expect(row.getAttribute('data-marquee-key')).toBe(dated.path);
  for(const td of Array.from(row.querySelectorAll('td')).slice(1)){
    expect(td.title).toBe(td.textContent);
    expect(td.title).not.toBe('');
  }
  expect(row.querySelector('.fl-fb-badge')).toHaveAttribute('title','状态标签');
});
