import { useLayoutEffect, useEffect, useMemo, useRef, useState, type MouseEvent, type KeyboardEvent, type PointerEvent } from 'react';
import type { CanvasItem } from '@shared/domain';
import type { WorkspaceActions } from '../types/workspaceActions';
import { isDiskEntry } from '@shared/diskEntry';
import { chooseGridFile, isImmediateDirectory, emptyGridSelection, fileKey, pathKey, physicalFile, readGridOrder, reorderGrid } from '../logic/folderGrid';

export function useFolderGrid(folder:CanvasItem, mainValues:readonly CanvasItem[], actions:WorkspaceActions,
   managed:boolean, loadNext:(()=>void)|undefined, hasMore:boolean, focusValues:readonly CanvasItem[]=[]) {
  const [selected,setSelected]=useState(emptyGridSelection);
  const [reveal,setReveal]=useState<string|null>(null);
  const [marqueePreview,setMarqueePreview]=useState<Set<string>|null>(null);
  const pageRequest=useRef('');
  const values=useMemo(()=>[...mainValues,...focusValues],[mainValues,focusValues]);
  const order=useMemo(()=>values.map(fileKey),[values]);
  const mainOrder=useMemo(()=>mainValues.map(fileKey),[mainValues]);
  const focusOrder=useMemo(()=>focusValues.map(fileKey),[focusValues]);
  const focusKeys=useMemo(()=>new Set(focusOrder),[focusOrder]);
  const groupOrder=(key:string)=>focusKeys.has(key)?focusOrder:mainOrder;
  const project=actions.getGridProject?.();
  const scope=String(project)+'|'+folder.id+'|'+folder.sourcePath+'|'+(managed?'wb':'free');
  const latest=useRef({scope,values,order,folder,mainOrder,focusOrder});
  useLayoutEffect(()=>{latest.current={scope,values,order,folder,mainOrder,focusOrder};},[scope,values,order,folder,mainOrder,focusOrder]);
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false};},[]);
  const [selectionScope,setSelectionScope]=useState(scope);
  if(selectionScope!==scope){setSelectionScope(scope);setSelected(emptyGridSelection());setReveal(null);setMarqueePreview(null);}
  const selectedSet=useMemo(()=>{const bag=new Set(order);return new Set(selected.keys.filter(k=>bag.has(k)));},[selected,order]);
  const visibleSelectedSet=marqueePreview??selectedSet;
  useEffect(()=>{
    if(!managed)return;
    const listen=(event:Event)=>{
      const d=(event as CustomEvent<{paneId:string;path:string}>).detail;
      if(d?.paneId!==folder.id || typeof d.path!=='string')return;
      pageRequest.current='';setReveal(null);
      // Change back even when the same file is requested after manual scrolling.
      requestAnimationFrame(()=>{if(mounted.current&&latest.current.scope===scope)setReveal(pathKey(d.path));});
    };
    window.addEventListener('filelane:workbench-reveal-file',listen);
    return()=>window.removeEventListener('filelane:workbench-reveal-file',listen);
  },[managed,folder.id,scope]);
  // Fetch only on explicit locate. Never clear filters or unfold groups as a passive side effect.
  useEffect(()=>{const key=scope+'|'+reveal+'|'+order.length;
    if(reveal&&hasMore&&!order.includes(reveal)&&key!==pageRequest.current){pageRequest.current=key;loadNext?.();}
  },[scope,reveal,order,hasMore,loadNext]);
  const choose=(child:CanvasItem,mods:{ctrlKey?:boolean;metaKey?:boolean;shiftKey?:boolean}={})=>{
    const key=fileKey(child);
    setReveal(null);
    setSelected(s=>chooseGridFile(s,groupOrder(key),key,Boolean(mods.ctrlKey||mods.metaKey),Boolean(mods.shiftKey)));
    if(!mods.ctrlKey&&!mods.metaKey&&!mods.shiftKey&&(managed?physicalFile(child):child.kind!=='folder'&&child.kind!=='group')&&child.sourcePath)actions.inspectFileInLineage(child.sourcePath,false);
  };
  const relationMode=(child:CanvasItem,el:HTMLElement)=>managed&&physicalFile(child)&&!!el.closest('[data-wb-relations-active="true"]');
  const click=(child:CanvasItem,e:MouseEvent<HTMLElement>)=>{e.stopPropagation();if(!relationMode(child,e.currentTarget))choose(child,e);};
  const start=(child:CanvasItem,event:PointerEvent<HTMLElement>)=>{
    if(relationMode(child,event.currentTarget)){event.stopPropagation();return;}
    const key=fileKey(child);
    // Each visible section uses the same gesture rules, but each multi-selection is local to one section.
    if(!isDiskEntry(folder)||!order.includes(key)||!physicalFile(child)){actions.startChildDrag(folder.id,child,event);return;}
    const sectionKeys=new Set(groupOrder(key));
    const items=selectedSet.has(key)?values.filter(f=>sectionKeys.has(fileKey(f))&&selectedSet.has(fileKey(f))):[child];
    if(event.button===0&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!selectedSet.has(key))setSelected({keys:[key],anchor:key});
    const keys=items.map(fileKey);
    actions.startChildDrag(folder.id,child,event,undefined,{
      items,isCurrent:()=>mounted.current&&actions.getGridProject?.()===project&&latest.current.scope===scope&&keys.every(k=>(focusKeys.has(key)?latest.current.focusOrder:latest.current.mainOrder).includes(k)),
      reorder:target=>{
        const live=latest.current;
        if(!managed||!mounted.current||actions.getGridProject?.()!==project||live.scope!==scope||live.folder.metadata.locked===true)return;
        const section=focusKeys.has(key)?live.focusOrder:live.mainOrder;
        const next=reorderGrid(section,readGridOrder(live.folder.metadata.gridItemOrder),keys,target);
        if(next)actions.updateItemMetadata(folder.id,{gridItemOrder:JSON.stringify(next)});
      },
    });
  };
  const quickLook=(event:KeyboardEvent<HTMLElement>)=>{
    if(event.key!==' '||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey||
      selectedSet.size!==1||!actions.quickLookOriginalFile||
      event.currentTarget.closest('[data-wb-relations-active="true"]'))return false;
    const file=values.find(v=>selectedSet.has(fileKey(v))&&physicalFile(v));
    if(!file)return false;
    event.preventDefault();event.stopPropagation();
    if(!event.repeat)actions.quickLookOriginalFile(file);
    return true;
  };
  const keydown=(child:CanvasItem,event:KeyboardEvent<HTMLElement>,cols:number)=>{
    if(event.target!==event.currentTarget||relationMode(child,event.currentTarget))return;
    if(quickLook(event))return;
    const handled=()=>{event.preventDefault();event.stopPropagation();};
    const groupKeys=groupOrder(fileKey(child));
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='a'){handled();setSelected({keys:[...new Set(groupKeys)],anchor:fileKey(child)});return;}
    if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key)){
      handled();const at=groupKeys.indexOf(fileKey(child));if(at<0)return;
      const offset=({ArrowLeft:-1,ArrowRight:1,ArrowUp:-Math.max(1,cols),ArrowDown:Math.max(1,cols)} as Record<string,number>)[event.key]??0;
      const i=event.key==='Home'?0:event.key==='End'?groupKeys.length-1:Math.max(0,Math.min(groupKeys.length-1,at+offset));
      const dest=groupKeys[i];if(!dest)return;
      const body=event.currentTarget.closest<HTMLElement>('[data-grid-drop-folder],[data-working-folder],.fl-rf-folder-content');
      if(event.shiftKey||(!event.ctrlKey&&!event.metaKey))setSelected(s=>chooseGridFile(s,groupKeys,dest,!!(event.shiftKey&&(event.ctrlKey||event.metaKey)),event.shiftKey));
      setReveal(dest);requestAnimationFrame(()=>{
        if(!mounted.current||latest.current.scope!==scope||!body?.isConnected)return;
        Array.from(body.querySelectorAll<HTMLElement>('[data-grid-key]')).find(el=>el.dataset.gridKey===dest)?.focus({preventScroll:true});
      });return;
    }
    if(event.key==='Delete'||event.key==='Backspace'||event.key==='F2'||((event.ctrlKey||event.metaKey)&&['c','v','x','d'].includes(event.key.toLowerCase()))){
      event.stopPropagation();return; // These are not canvas-node commands while a file has focus.
    }
    if(event.key===' '){event.preventDefault();event.stopPropagation();choose(child,{ctrlKey:!event.shiftKey,shiftKey:event.shiftKey});}
    else if(event.key==='Enter'){event.preventDefault();event.stopPropagation();if(physicalFile(child))actions.openLightbox(child);else if(child.kind==='folder'||child.kind==='group')actions.openSubFolderNode(folder.id,child);}
    else if(event.key==='Escape'){event.stopPropagation();setSelected(emptyGridSelection());}
  };
  const contextMenu=(child:CanvasItem,event:MouseEvent<HTMLElement>)=>{
    event.preventDefault();
    event.stopPropagation();
    const key=fileKey(child);
    const section=focusKeys.has(key)?focusValues:mainValues;
    const preserve=selectedSet.has(key);
    const items=preserve?section.filter(f=>selectedSet.has(fileKey(f))):[child];
    if(!preserve)setSelected({keys:[key],anchor:key});
    actions.openFolderMenu?.(folder.id,folder.sourcePath??'',items,event);
  };
  const attrs=(f:CanvasItem)=>({
    'data-grid-key':fileKey(f),
    'data-grid-child-id':f.kind==='folder'?f.id:undefined,
    'data-grid-child-dir':f.kind==='folder'?(isDiskEntry(f)&&!f.metadata.locked&&folder.sourcePath&&isImmediateDirectory(f.sourcePath,folder.sourcePath)?f.sourcePath:''):undefined,
    'data-grid-selected':visibleSelectedSet.has(fileKey(f))?'true':undefined,
    'data-wb-file-path':managed&&physicalFile(f)?f.sourcePath??undefined:undefined,
    'data-wb-file-pane':managed&&physicalFile(f)?folder.id:undefined,
  });
  function marquee(keys:string[], inFocus:boolean, phase:'preview'|'commit'|'cancel'){
    if(phase==='cancel'){setMarqueePreview(null);return;}
    const section=inFocus?focusOrder:mainOrder;
    const selectedKeys=new Set(keys);
    const next=section.filter(key=>selectedKeys.has(key));
    if(phase==='preview'){setMarqueePreview(new Set(next));return;}
    setMarqueePreview(null);setReveal(null);
    setSelected({keys:next,anchor:next.at(-1)??null});
  }
  return {selectedSet,visibleSelectedSet,attrs,contextMenu,click,choose,start,keydown,reveal,marquee,quickLook,
    selectAll:(inFocus:boolean)=>marquee(inFocus?focusOrder:mainOrder,inFocus,'commit'),
    nativeFiles:values.filter(v=>selectedSet.has(fileKey(v))),
    nativeFile:values.find(v=>selectedSet.size===1&&selectedSet.has(fileKey(v))&&physicalFile(v)),
    clear:()=>{setMarqueePreview(null);setSelected(emptyGridSelection());}};
}

