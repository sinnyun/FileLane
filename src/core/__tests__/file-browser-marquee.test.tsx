import { cleanup, fireEvent, render, within, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileBrowserView } from '../file-browser/components/FileBrowserView';
import type { FileBrowserItem } from '../file-browser/types';
import { FrontendKernel } from '../kernel';
import { BrowserWorkspace } from '../browser-workspace/components/BrowserWorkspace';
import { IPC_COMMANDS } from '@shared/protocol';
import type { IndexedEntrySummary } from '@shared/domain';
import { getParentPath } from '../shell/projectStore';

afterEach(()=>{cleanup();localStorage.clear();});
const items:FileBrowserItem[]=[
  {id:'D:/sample/Assets',name:'Assets',path:'D:/sample/Assets',isDir:true,size:0,mtimeMs:0,ext:'',category:'folder'},
  {id:'D:/sample/a.png',name:'a.png',path:'D:/sample/a.png',isDir:false,size:100,mtimeMs:0,ext:'png',category:'image'},
  {id:'D:/sample/b.pdf',name:'b.pdf',path:'D:/sample/b.pdf',isDir:false,size:200,mtimeMs:0,ext:'pdf',category:'document'},
];
const [a,b,c]=items.map(it=>it.id);
function layout(container:HTMLElement,left=0){
  const viewport=container.querySelector<HTMLElement>('.fl-fb-scroll')!;
  Object.defineProperties(viewport,{clientWidth:{value:200,configurable:true},clientHeight:{value:180,configurable:true},
    offsetWidth:{value:200,configurable:true},offsetHeight:{value:180,configurable:true},
    scrollWidth:{value:200,configurable:true},scrollHeight:{value:180,configurable:true}});
  vi.spyOn(viewport,'getBoundingClientRect').mockReturnValue(new DOMRect(left,0,200,180));
  for(const [index,element] of Array.from(viewport.querySelectorAll<HTMLElement>('[data-marquee-key]')).entries())
    vi.spyOn(element,'getBoundingClientRect').mockReturnValue(new DOMRect(left+10,20+index*40,170,30));
  return viewport;
}
const pointer={button:0,buttons:1,pointerId:21,pointerType:'mouse',isPrimary:true};
const overlay=()=>document.querySelector('[data-marquee-overlay="true"]');
const visualIds=(pane:HTMLElement)=>new Set(Array.from(pane.querySelectorAll<HTMLElement>('[data-marquee-key].is-selected')).map(el=>el.dataset.marqueeKey));
const drag=(pane:HTMLElement,from:{x:number;y:number},to:{x:number;y:number},mods:{shiftKey?:boolean;ctrlKey?:boolean}={})=>{
  fireEvent.pointerDown(pane,{...pointer,...mods,clientX:from.x,clientY:from.y});
  fireEvent.pointerMove(window,{...pointer,...mods,clientX:to.x,clientY:to.y});
};

describe('browser file view blank-space box selection',()=>{
  it.each(['details','grid','list','masonry','justified'] as const)('previews and commits exact file identities in %s',viewMode=>{
    const change=vi.fn();
    const view=render(<FileBrowserView items={items} viewMode={viewMode} marqueeEnabled onSelectionChange={change}/>);
    const pane=layout(view.container);
    drag(pane,{x:2,y:2},{x:150,y:94});
    expect(overlay()).not.toBeNull();
    expect(visualIds(pane)).toEqual(new Set([a,b]));
    expect(change).not.toHaveBeenCalled();
    fireEvent.pointerUp(window,{...pointer,buttons:0,clientX:150,clientY:94});
    expect(change).toHaveBeenCalledTimes(1);
    expect(change).toHaveBeenLastCalledWith(new Set([a,b]),[items[0],items[1]]);
    expect(overlay()).toBeNull();
    // The compatibility click after release must not clear the marquee result.
    fireEvent.click(pane,{clientX:150,clientY:94});
    expect(change).toHaveBeenCalledTimes(1);
    expect(visualIds(pane)).toEqual(new Set([a,b]));
  });
  it('adds with Shift, toggles with Ctrl, and never starts on files',()=>{
    const change=vi.fn(),view=render(<FileBrowserView items={items} viewMode="grid" marqueeEnabled onSelectionChange={change}/>);
    const pane=layout(view.container);
    const run=(from:{x:number;y:number},to:{x:number;y:number},mods={})=>{
      drag(pane,from,to,mods);
      fireEvent.pointerUp(window,{...pointer,...mods,buttons:0,clientX:to.x,clientY:to.y});
      fireEvent.click(pane,{clientX:to.x,clientY:to.y});
    };
    run({x:2,y:2},{x:150,y:94});
    run({x:2,y:96},{x:160,y:134},{shiftKey:true});
    expect(visualIds(pane)).toEqual(new Set([a,b,c]));
    run({x:2,y:56},{x:160,y:94},{ctrlKey:true});
    expect(visualIds(pane)).toEqual(new Set([a,c]));
    const tile=pane.querySelector('[data-marquee-key="D:/sample/a.png"]')!;
    fireEvent.pointerDown(tile,{...pointer,clientX:20,clientY:80});
    fireEvent.pointerMove(window,{...pointer,clientX:160,clientY:150});
    expect(overlay()).toBeNull();
    fireEvent.pointerUp(window,{...pointer,buttons:0,clientX:160,clientY:150});
    expect(change).toHaveBeenCalledTimes(3);
  });
  it('cancels Escape and tab navigation without committing or doing another pane selection',()=>{
    const change=vi.fn(),opposite=vi.fn();
    const pair=(key:string)=><>
      <div data-testid="left"><FileBrowserView items={items} viewMode="grid" marqueeEnabled resetKey={key}
        selectedIds={new Set([c])} onSelectionChange={change}/></div>
      <div data-testid="right"><FileBrowserView items={items} viewMode="list" marqueeEnabled resetKey="other"
        onSelectionChange={opposite}/></div>
    </>;
    const view=render(pair('tab1|D:/sample'));
    const left=layout(view.getByTestId('left')), right=layout(view.getByTestId('right'),240);
    drag(left,{x:2,y:2},{x:340,y:94});
    expect(visualIds(left)).toEqual(new Set([a,b]));
    expect(visualIds(right)).toEqual(new Set());
    fireEvent.keyDown(left,{key:'Escape'});
    expect(overlay()).toBeNull();
    expect(visualIds(left)).toEqual(new Set([c]));
    expect(change).not.toHaveBeenCalled();
    expect(opposite).not.toHaveBeenCalled();
    fireEvent.pointerUp(window,{...pointer,buttons:0,clientX:340,clientY:94});
    drag(left,{x:2,y:2},{x:150,y:94});
    view.rerender(pair('tab2|D:/sample'));
    fireEvent.pointerUp(window,{...pointer,buttons:0,clientX:150,clientY:94});
    expect(overlay()).toBeNull();
    expect(change).not.toHaveBeenCalled();
    expect(opposite).not.toHaveBeenCalled();
    expect(visualIds(right)).toEqual(new Set());
  });
});

describe('browser blank-space double click',()=>{
  it('navigates only on genuine blank space, never a dragged rectangle, file, group control, scrollbar or root',()=>{
    const up=vi.fn(),open=vi.fn(),change=vi.fn();
    const nav={currentPath:'D:/sample',breadcrumbs:[],canGoBack:false,canGoForward:false,canGoUp:true,
      onGoBack:vi.fn(),onGoForward:vi.fn(),onGoUp:up,onNavigate:vi.fn()};
    const view=render(<FileBrowserView items={items} viewMode="details" marqueeEnabled blankDoubleClickUp
      navigation={nav} onOpenItem={open} onSelectionChange={change}/>);
    const pane=layout(view.container);
    const tile=pane.querySelector('[data-marquee-key="D:/sample/a.png"]')!;
    fireEvent.doubleClick(tile,{button:0,clientX:80,clientY:72});
    expect(open).toHaveBeenCalledWith(items[1]);
    expect(up).not.toHaveBeenCalled();
    const header=pane.querySelector('thead')!;
    fireEvent.doubleClick(header,{button:0,clientX:80,clientY:5});
    expect(up).not.toHaveBeenCalled();
    drag(pane,{x:2,y:2},{x:150,y:94});
    fireEvent.pointerUp(window,{...pointer,buttons:0,clientX:150,clientY:94});
    fireEvent.click(pane,{clientX:150,clientY:94});
    fireEvent.doubleClick(pane,{button:0,clientX:150,clientY:94});
    expect(up).not.toHaveBeenCalled();
    // Native scrollbar track is not a blank point even though the DOM target is its scroll container.
    Object.defineProperties(pane,{offsetWidth:{value:214,configurable:true},scrollHeight:{value:500,configurable:true}});
    pane.style.overflow='auto';
    vi.mocked(pane.getBoundingClientRect).mockReturnValue(new DOMRect(0,0,214,180));
    fireEvent.doubleClick(pane,{button:0,clientX:207,clientY:150});
    expect(up).not.toHaveBeenCalled();
    fireEvent.pointerDown(pane,{...pointer,clientX:3,clientY:150});
    fireEvent.pointerUp(window,{...pointer,buttons:0,clientX:3,clientY:150});
    fireEvent.click(pane,{clientX:3,clientY:150});
    fireEvent.pointerDown(pane,{...pointer,clientX:3,clientY:150});
    fireEvent.pointerUp(window,{...pointer,buttons:0,clientX:3,clientY:150});
    fireEvent.doubleClick(pane,{button:0,clientX:3,clientY:150});
    expect(up).toHaveBeenCalledOnce();
    view.rerender(<FileBrowserView items={items} viewMode="details" marqueeEnabled blankDoubleClickUp
      navigation={{...nav,currentPath:'D:/',canGoUp:false}} onOpenItem={open}/>);
    fireEvent.doubleClick(pane,{button:0,clientX:3,clientY:150});
    expect(up).toHaveBeenCalledOnce();
  });
  it('returns the addressed browser pane to its real parent, leaving the opposite pane alone',async()=>{
    const kernel=new FrontendKernel();await kernel.boot({loadConfig:false});
    const folder:IndexedEntrySummary={id:'folder',name:'Work',path:'D:/Work',kind:'folder',size:0,mtimeMs:0,mimeType:null};
    const nested:IndexedEntrySummary={id:'child',name:'child.txt',path:'D:/Work/child.txt',kind:'file',size:3,mtimeMs:0,mimeType:'text/plain'};
    const other:IndexedEntrySummary={id:'other',name:'root.txt',path:'D:/root.txt',kind:'file',size:3,mtimeMs:0,mimeType:'text/plain'};
    const list=vi.fn((req:{parentPath:string})=>{
      const entries=req.parentPath.replace(/\\/g,'/').replace(/\/$/,'')==='D:/Work'?[nested]:[folder,other];
      return Promise.resolve({parentPath:req.parentPath,entries,totalCount:entries.length,
        directFolderCount:entries.filter(v=>v.kind==='folder').length,
        directFileCount:entries.filter(v=>v.kind!=='folder').length,totalRecursiveCount:entries.length});
    });
    kernel.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_DRIVES,async()=>({drives:[{name:'D:',label:'D:',path:'D:/'}]}));
    kernel.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_CHILDREN,list);
    const promote=vi.fn();
    try{
      const view=render(<BrowserWorkspace kernel={kernel} onPromoteToProject={promote}/>);
      const left=await view.findByTestId('bw-pane-left'),right=await view.findByTestId('bw-pane-right');
      await waitFor(()=>expect(within(right).getByText('root.txt')).toBeTruthy());
      fireEvent.doubleClick(within(right).getByText('Work'));
      await waitFor(()=>expect(within(right).getByText('child.txt')).toBeTruthy());
      expect(within(left).getByText('root.txt')).toBeTruthy();
      const rightViewport=layout(right,240);
      fireEvent.doubleClick(rightViewport,{button:0,clientX:245,clientY:150});
      await waitFor(()=>expect(within(right).getByText('root.txt')).toBeTruthy());
      expect(within(left).getByText('root.txt')).toBeTruthy();
      expect(promote).not.toHaveBeenCalled();
      const count=list.mock.calls.length;
      fireEvent.doubleClick(rightViewport,{button:0,clientX:245,clientY:150});
      expect(list.mock.calls.length).toBe(count);
    }finally{cleanup();await kernel.dispose();}
  });
  it('does not go above drive, POSIX, network or virtual roots',()=>{
    for(const root of ['D:/','/','//server/share','//server/share/','//server','//?/UNC/server/share','//?/D:/',''])
      expect(getParentPath(root)).toBeNull();
    expect(getParentPath('//server/share/folder')).toBe('//server/share');
  });
});
