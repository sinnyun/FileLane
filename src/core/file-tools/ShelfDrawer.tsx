import { ArchiveIcon, CopyIcon, ExternalLinkIcon, FolderOpenIcon, TrashIcon, XIcon } from '@shared/icons';
import { useContext, useMemo, useState, useSyncExternalStore, type DragEvent } from 'react';
import { createPortal } from 'react-dom';
import { FloatingPanel } from '../floating-panel';
import { FILE_BROWSER_DRAG_MIME, FileBrowserView, getFileExtension, mediaCategoryOf, type FileBrowserItem, type FileBrowserViewProps } from '../file-browser';
import { getPathBaseName, getParentPath, normalizePathKey } from '../shell/projectStore';
import type { FrontendKernel } from '../kernel/kernel';
import { canDragToWindows, dragPaths } from './nativeDrag';
import { collectExternalShelfPaths, validShelfPath } from './collectionDrop';
import { dispatchFileDrop, useExternalFileDrop } from './externalDrop';
import { Operations } from './useFileOperations';
import {
  clearShelf, getShelfItems, isShelfOpen, removeFromShelf, setShelfOpen, subscribeShelf, type ShelfItem,
} from './shelf';
import './shelf-panel.css';

const toCard=(item:ShelfItem):FileBrowserItem=>({
  id:item.path,path:item.path,name:item.name,isDir:item.isDir,size:item.size??0,mtimeMs:item.mtimeMs??0,
  ext:item.isDir?'':getFileExtension(item.name),category:item.isDir?'folder':mediaCategoryOf(item.name),
  folderDisplayPath:getParentPath(item.path)??undefined,raw:item,
});

export function ShelfDrawer({ kernel, showFloatingTrigger = true }: { kernel: FrontendKernel; showFloatingTrigger?: boolean }) {
  const {ctx,bridge}=kernel;
  const ops=useContext(Operations);
  const items=useSyncExternalStore(subscribeShelf,getShelfItems,getShelfItems);
  const open=useSyncExternalStore(subscribeShelf,isShelfOpen,isShelfOpen);
  const [selection,setSelection]=useState<Set<string>>(new Set());
  const [query,setQuery]=useState('');
  const [viewMode,setViewMode]=useState<FileBrowserViewProps['viewMode']>('grid');
  const cards=useMemo(()=>items.map(toCard),[items]);
  const chosen=cards.filter(card=>selection.has(card.id));
  const epoch=useSyncExternalStore(cb=>ctx.canvasState.subscribe(cb),()=>ctx.canvasState.getDocumentEpoch());
  const root=ctx.canvasState.getState().rootPath;
  const canNative=canDragToWindows(bridge);
  const remove=(picked:readonly FileBrowserItem[])=>{
    for(const item of picked)removeFromShelf(item.path);
    setSelection(prev=>new Set([...prev].filter(id=>!picked.some(item=>item.id===id))));
  };

  useExternalFileDrop(bridge.isTauri(),target=>target.kind==='shelf',(paths)=>{
    void collectExternalShelfPaths(ctx,paths).then(({added})=>{if(added)setShelfOpen(true);});
  });

  const receiveHtml=(event:DragEvent<HTMLElement>)=>{
    const raw=event.dataTransfer.getData(FILE_BROWSER_DRAG_MIME);
    if(!raw)return;
    event.preventDefault();event.stopPropagation();
    try{
      const paths:unknown=JSON.parse(raw);
      if(Array.isArray(paths)&&paths.every(p=>typeof p==='string')){
        void collectExternalShelfPaths(ctx,paths).then(({added})=>{if(added)setShelfOpen(true);});
      }
    }catch{/* malformed untrusted drag payload */}
  };
  const acceptHtml=(event:DragEvent<HTMLElement>)=>{
    if(!event.dataTransfer.types.includes(FILE_BROWSER_DRAG_MIME))return;
    event.preventDefault();event.stopPropagation();event.dataTransfer.dropEffect='copy';
  };
  const copyTarget: NonNullable<FileBrowserViewProps['resolveCopyTarget']>=(el,picked)=>{
    if(!picked.length||picked.some(i=>i.offline||!validShelfPath(i.path))||el.closest('[data-drop-shelf], [data-drop-archive], [data-workspace="library"], [hidden], [inert]'))return;
    const paths=picked.map(item=>item.path);
    // Canvas drops are references at the actual pointer position, not copies.
    const canvas=el.closest<HTMLElement>('[data-drop-canvas]');
    if(canvas){
      if(!root)return;
      return {element:canvas,label:'加入画布（引用原文件）',copy:point=>{
        if(!point||epoch!==ctx.canvasState.getDocumentEpoch()||root!==ctx.canvasState.getState().rootPath){
          ctx.ui.pushToast('画布已切换，未加入引用','warning');return;
        }
        if(!dispatchFileDrop(paths,{kind:'canvas',element:canvas},point,picked))
          ctx.ui.pushToast('没有可接收文件引用的画布','warning');
      }};
    }
    const target=el.closest<HTMLElement>('[data-drop-dir]');
    const path=target?.dataset.dropDir;
    if(!target||!path||!validShelfPath(path)||!ops||!el.closest('[data-workspace="browse"]'))return;
    if(picked.some(i=>i.isDir&&(normalizePathKey(path)===normalizePathKey(i.path)||normalizePathKey(path).startsWith(normalizePathKey(i.path)+'/'))))return;
    return {element:target,label:'复制到 '+(getPathBaseName(path)||path),copy:()=>{
      if(!target.isConnected||target.dataset.dropDir!==path||target.closest('[hidden],[inert]'))return;
      void ops.handleTransferPaths(paths,path,'copy');
    }};
  };
  const copyAll=()=>ops?.handleCopyItems(cards);
  const zipAll=()=>void ops?.handleZipItems(cards);
  const clear=()=>{clearShelf();setSelection(new Set());};

  if(typeof document==='undefined')return null;
  return <>
    {open&&<FloatingPanel ctx={ctx} panelId="shelf" mode="modeless" scope="window" collapsible
      ariaLabel="临时文件收集篮" initialSize={{width:620,height:500}} minSize={{width:340,height:290}}
      closeAriaLabel="关闭收集篮" panelData={{'data-drop-shelf':''}}
      header={<div className="fl-shelf-title"><ArchiveIcon size={16}/><strong>收集篮</strong><span>{items.length} 项</span></div>}
      onClose={()=>setShelfOpen(false)}>
      <section className="fl-shelf-content" data-drop-shelf="" onDragOver={acceptHtml} onDrop={receiveHtml}>
        <div className="fl-shelf-hint"><span>临时引用 · 拖入不会复制或移动源文件</span></div>
        <FileBrowserView ctx={ctx} bridge={bridge} items={cards} marqueeEnabled
          availableViews={['grid','list','details','masonry','justified']} viewMode={viewMode} onViewModeChange={setViewMode}
          query={query} onQueryChange={setQuery} searchPlaceholder="搜索收集文件" showStatusBar={false}
          selectedIds={selection} onSelectionChange={setSelection}
          emptyTitle={query?'无匹配的文件':'收集篮为空'}
          emptyDescription="把浏览、画布或 Windows 中的文件及文件夹拖入这里，也可右键加入。"
          onOpenFolder={item=>ops?.handleOpenItem(item)} onOpenItem={item=>ops?.handleOpenItem(item)}
          systemQuickLook onQuickLook={item=>ops?.handleQuickLook(item)}
          onCopyItems={picked=>ops?.handleCopyItems(picked)}
          onDeleteItems={picked=>remove(picked)}
          onNativeFileDrag={picked=>dragPaths(ctx,picked.map(i=>i.path))}
          resolveCopyTarget={copyTarget}
          renderItemMeta={item=><span className="fl-shelf-source" title={item.path}>{item.folderDisplayPath||item.path}</span>}
        />
        <footer className="fl-shelf-actions">
          <span className="fl-shelf-selection">{chosen.length?('已选 '+chosen.length+' 项'):(items.length+' 项引用')}</span>
          {chosen.length===1&&<button type="button" className="fl-bw-btn" onClick={()=>ops?.handleRevealPath(chosen[0]!.path)}><FolderOpenIcon size={14}/>定位原文件</button>}
          <button type="button" className="fl-bw-btn" disabled={!chosen.length} onClick={()=>remove(chosen)}><XIcon size={14}/>移出选中</button>
          <button type="button" className="fl-bw-btn" disabled={!items.length} onClick={copyAll}><CopyIcon size={14}/>复制全部</button>
          {bridge.isTauri()&&<button type="button" className="fl-bw-btn" disabled={!items.length} onClick={zipAll}><ArchiveIcon size={14}/>压缩为 ZIP</button>}
          {canNative&&<button type="button" className="fl-bw-btn" disabled={!items.length} onPointerDown={()=>dragPaths(ctx,(chosen.length?chosen:cards).map(i=>i.path))}
            title="将原文件拖出到 Windows 或其他应用"><ExternalLinkIcon size={14}/>拖出原文件</button>}
          <button type="button" className="fl-bw-btn" disabled={!items.length} title="只清空引用，不删除磁盘文件" onClick={clear}><TrashIcon size={14}/>清空</button>
        </footer>
      </section>
    </FloatingPanel>}
    {showFloatingTrigger&&createPortal(<div className="fl-shelf-trigger">
      <button type="button" className="fl-bw-btn" data-drop-shelf="" aria-expanded={open} onClick={()=>setShelfOpen(!open)}
        onDragOver={acceptHtml} onDrop={receiveHtml} title="打开收集篮或拖入文件引用"><ArchiveIcon size={14}/> 收集篮{items.length?' · '+items.length:''}</button>
    </div>,document.body)}
  </>;
}
