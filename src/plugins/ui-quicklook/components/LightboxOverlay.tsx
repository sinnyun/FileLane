import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import type { CanvasItem } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { isTextPreviewableExtension } from '@core/file-browser/logic/media-formats';
import { getParentPath } from '@core/shell/projectStore';
import { openQuickLook } from '@core/services/quickLook';
import { LightboxModal, type LightboxTextPreview } from './LightboxModal';

interface Target {
  itemId:string;
  snapshot?:CanvasItem;
  hadGraphItem:boolean;
  rootPath:string|null;
  workspaceName:string;
}

function nativeImageUrl(ctx:Context,item:CanvasItem):string|null {
  const path=item.sourcePath;
  if (!path || item.archiveSource ||
    !/\.(png|jpe?g|webp|gif|bmp|svg|avif|ico)(?:[?#].*)?$/i.test(path)) return null;
  // For Web/native snapshots without a reachable original, keep the existing cover.
  if(/^web:\/\//i.test(path))return null;
  return ctx.bridge.toAssetUrl(path);
}

export function LightboxOverlay({ ctx }: { ctx: Context }) {
  const [target, setTarget] = useState<Target | null>(null);
  const [textResult,setTextResult]=useState<{key:string;preview:LightboxTextPreview}|null>(null);
  const close=useCallback(()=>setTarget(null),[]);

  useEffect(() => {
    const offOpen = ctx.on('ui:open-lightbox', ({ itemId, item }) => {
      const live=ctx.canvasState.getState();
      setTextResult(null);
      setTarget({itemId,snapshot:item?.id===itemId?item:undefined,hadGraphItem:live.items.has(itemId),
        rootPath:live.rootPath,workspaceName:live.workspaceName});
    });
    const offClose = ctx.on('ui:close-lightbox', close);
    return () => {offOpen();offClose();};
  }, [ctx,close]);

  const subscribe = useCallback(
    (onChange: () => void) => ctx.canvasState.subscribeNonViewport(onChange),
    [ctx],
  );
  const getSnapshot = useCallback(() => ctx.canvasState.getNonViewportState(), [ctx]);
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const current=target&&state.rootPath===target.rootPath&&state.workspaceName===target.workspaceName?target:null;
  const graphItem=current?state.items.get(current.itemId):undefined;
  if(target&&(!current||(current.hadGraphItem&&!graphItem)))setTarget(null);
  // A lazy browser tile need not be a graph node. Its live file snapshot is preview-only.
  // If a selected graph node was deleted after opening, don't resurrect it via the snapshot.
  const item=graphItem??(current&&!current.hadGraphItem?current.snapshot:undefined);
  const sourcePath=item?.sourcePath??null;
  const providedText=typeof item?.metadata.textPreview==='string'?item.metadata.textPreview:
    item?.kind==='note'&&typeof item.metadata.content==='string'?item.metadata.content:undefined;
  const textPath=item&&item.kind!=='image'&&!item.mimeType?.startsWith('image/')&&!item.archiveSource&&sourcePath&&
    (item.mimeType?.startsWith('text/')||isTextPreviewableExtension(sourcePath))?sourcePath:null;
  const textKey=item&&textPath?JSON.stringify([current?.rootPath,current?.workspaceName,item.id,textPath,item.metadata.mtimeMs]):null;
  const parent=textPath?getParentPath(textPath):null;
  const rel=textPath?.replaceAll('\\','/').split('/').at(-1);
  useEffect(()=>{
    if(!parent||!rel||!textKey||providedText!==undefined)return;
    let cancelled=false;
    void ctx.bridge.invoke(IPC_COMMANDS.LIBRARY_ARCHIVE,{action:'snippet',path:parent,rel})
      .then(result=>{
        if(!cancelled)setTextResult({key:textKey,preview:typeof result==='string'?
          {status:'ready',value:result}:{status:'failed'}});
      })
      .catch(()=>{if(!cancelled)setTextResult({key:textKey,preview:{status:'failed'}});});
    return()=>{cancelled=true;};
  },[ctx,parent,rel,textKey,providedText]);

  if(!item)return null;
  const text:LightboxTextPreview|undefined=providedText!==undefined?{status:'ready',value:providedText}
    :textKey&&! (parent&&rel)?{status:'failed'}:textKey?(textResult?.key===textKey?textResult.preview:{status:'loading'}):undefined;
  const cover=graphItem&&current?.snapshot?.displayUrl&&
    (graphItem.metadata.cardType==='version-stack'||typeof graphItem.metadata.versions==='string')&&
    current.snapshot.sourcePath===graphItem.sourcePath?current.snapshot.displayUrl:null;
  const imageUrl=cover??nativeImageUrl(ctx,item)??item.displayUrl;
  const previewItem=cover?{...item,displayUrl:cover}:item;
  return <LightboxModal key={JSON.stringify([item.id,imageUrl,item.displayUrl])} item={previewItem} onClose={close} textPreview={text} imageUrl={imageUrl}
    onOpenOriginal={sourcePath&&!item.archiveSource?()=>{
      void ctx.bridge.invoke(IPC_COMMANDS.FS_OPEN_ENTRY,{path:sourcePath})
        .catch(error=>ctx.ui.pushToast('无法打开原文件：'+String(error),'error'));
    }:undefined}
    onQuickLook={()=>{
      const snapshot=text?.status==='ready'?{...previewItem,metadata:{...previewItem.metadata,textPreview:text.value??''}}:previewItem;
      void openQuickLook(ctx,snapshot);
    }}/>;
}
