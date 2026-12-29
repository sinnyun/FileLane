import {useEffect,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import type { CanvasItem } from '@shared/domain';
import type { VirtualViewportStats } from '@shared/VirtualScrollGrid';
import { fileKey } from '../../logic/folderGrid';
import { layoutVersionBlocks, VERSION_FRAME_PAD, versionBlockRange, versionBlocks, visibleVersionBlocks,
  type VersionMembership } from '../../logic/folderVersionDisplay';
import './VersionFrameGrid.css';

interface Props {
  items:readonly CanvasItem[]; membership:VersionMembership; size:number; rowHeight:number; gap:number;
  reveal?:string|null; initialScrollTop?:number; onScrollTopChange?:(top:number)=>void;
  renderItem:(item:CanvasItem)=>ReactNode; onVisibleItemsChange?:(items:readonly CanvasItem[])=>void;
  onViewportStatsChange?:(stats:VirtualViewportStats)=>void; onEndReached?:()=>void;
}

/** Fixed-cell virtual grid. A group owns a single rectangular outline, while only
 * the visible member rows mount; even a huge group isn't a huge DOM subtree. */
export function VersionFrameGrid({items,membership,size,rowHeight,gap,reveal,initialScrollTop,onScrollTopChange,
  renderItem,onVisibleItemsChange,onViewportStatsChange,onEndReached}:Props){
  const host=useRef<HTMLDivElement>(null), restore=useRef(initialScrollTop??0), endCount=useRef(-1);
  const [measure,setMeasure]=useState({width:0,height:0}),[top,setTop]=useState(0);
  const stride=rowHeight+gap;
  const blocks=useMemo(()=>versionBlocks(items,membership),[items,membership]);
  const geom=useMemo(()=>layoutVersionBlocks(blocks,measure.width||3*(size+gap)+VERSION_FRAME_PAD*2-gap,size,rowHeight,gap),
    [blocks,measure.width,size,rowHeight,gap]);
  const height=measure.height||stride*6;
  const visible=useMemo(()=>visibleVersionBlocks(geom.blocks,Math.max(0,top-stride*2),top+height+stride*2),
    [geom,top,height,stride]);
  const requested=useMemo(()=>visible.flatMap(block=>{const [a,b]=versionBlockRange(block,geom.columns,stride,top-stride*2,top+height+stride*2);
    return block.files.slice(a,b);}),[visible,geom.columns,stride,top,height]);
  const stats=useMemo(()=>{
    let count=0,last=0;
    for(const block of visibleVersionBlocks(geom.blocks,top,top+height)){
      const [a,b]=versionBlockRange(block,geom.columns,stride,top,top+height);count+=b-a;
      if(b>a)last=Math.max(last,block.first+b);
    }
    const remaining=Math.max(0,geom.count-last);
    return {columns:geom.columns, visibleCount:count, loadedCount:geom.count,remaining,
      atEnd: remaining===0||top>=geom.totalHeight-height-2};
  },[geom,top,height,stride]);
  useLayoutEffect(()=>{
    const el=host.current;if(!el)return;
    const check=()=>setMeasure(prev=>prev.width===el.clientWidth&&prev.height===el.clientHeight?prev:{width:el.clientWidth,height:el.clientHeight});
    check();if(typeof ResizeObserver==='undefined')return;
    const ro=new ResizeObserver(check);ro.observe(el);return()=>ro.disconnect();
  },[]);
  useLayoutEffect(()=>{
    const el=host.current;if(!el||!reveal)return;
    for(const block of geom.blocks){
      const i=block.files.findIndex(f=>fileKey(f)===reveal);if(i<0)continue;
      const y=block.top+block.inset+Math.floor(i/geom.columns)*stride;
      if(y<el.scrollTop)el.scrollTop=y;
      else if(y+rowHeight>el.scrollTop+height)el.scrollTop=y+rowHeight-height;
      setTop(el.scrollTop);return;
    }
  },[reveal,geom,stride,height,rowHeight]);
  useLayoutEffect(()=>{
    const el=host.current;if(!el||!restore.current||!measure.height||!geom.count)return;
    const max=Math.max(0,geom.totalHeight-measure.height),target=restore.current;
    el.scrollTop=Math.min(max,target);setTop(el.scrollTop);
    if(max>=target||!onEndReached)restore.current=0;
    else if(endCount.current!==geom.count){endCount.current=geom.count;onEndReached();}
  },[geom,measure.height,onEndReached]);
  useEffect(()=>{if(requested.length)onVisibleItemsChange?.(requested);},[requested,onVisibleItemsChange]);
  useEffect(()=>{onViewportStatsChange?.(stats);},[stats,onViewportStatsChange]);
  useEffect(()=>{if(geom.count<endCount.current)endCount.current=-1;},[geom.count]);
  useEffect(()=>{
    if(onEndReached&&geom.count&&measure.height&&top+measure.height>=geom.totalHeight-stride*2&&endCount.current!==geom.count){
      endCount.current=geom.count;onEndReached();
    }
  },[geom.count,geom.totalHeight,measure.height,top,onEndReached,stride]);
  return <div ref={host} className="fl-rf-folder-grid fl-rf-folder-grid--virtual fl-rf-version-grid"
    data-folder-version-frame-grid onScroll={event=>{setTop(event.currentTarget.scrollTop);if(!restore.current)onScrollTopChange?.(event.currentTarget.scrollTop);}}>
    <div style={{position:'relative',height:geom.totalHeight,width:'100%'}}>
      {visible.map(block=>{
        const [start,end]=versionBlockRange(block,geom.columns,stride,top-stride*2,top+height+stride*2);
        const frame=!!block.group;
        return <div key={block.key} role={frame?'group':undefined}
          className={frame?'fl-folder-version-frame':'fl-folder-version-plain'}
          data-folder-version-group={block.group?.key}
          aria-label={frame?block.group!.label+'组 · '+block.files.length+' 项'+(block.primaryKey?' · 首项为当前版本':''):undefined}
          style={{position:'absolute',top:block.top,left:frame?0:VERSION_FRAME_PAD,width:block.width,height:block.height}}>
          {frame?<div className="fl-folder-version-frame-label" title={block.group!.key}>
            {block.group!.label} · {block.files.length} 项{block.primaryKey?' · 首项当前':''}
          </div>:null}
          {block.files.slice(start,end).map((item,offset)=>{
            const index=start+offset,key=fileKey(item);
            return <div key={key} className="fl-folder-version-cell" data-version-primary={block.primaryKey===key?'true':undefined}
              style={{position:'absolute',left:(frame?VERSION_FRAME_PAD:0)+(index%geom.columns)*(size+gap),
                top:block.inset+Math.floor(index/geom.columns)*stride,width:size,height:rowHeight}}>
              {renderItem(item)}
            </div>;
          })}
        </div>;
      })}
    </div>
  </div>;
}
