import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import type { FileMediaPreviewProps } from '@core/services/assetMedia.service';
import { EyeIcon, TriangleAlertIcon } from '@shared/icons';
import { ExtensionPreview } from './ExtensionPreview';
import { MaterialViewport } from './MaterialViewport';
import { ModelViewport } from './ModelViewport';
import { createModelViewState,type InteractivePreviewRunner } from '../logic/interactivePreview';
import type { ModelMesh } from '../logic/modelMesh';
import './modelPreview.css';

type Props = FileMediaPreviewProps & { providerKey:string;ctx:Context;owner:string;version:string;runner:InteractivePreviewRunner };
type LoadState = { kind:'loading' } | { kind:'ready';mesh:ModelMesh } | { kind:'error' };

/** All surfaces share active geometry; large menu/inline requests use a single global panel. */
export function MeshExtensionPreview({ctx,owner,version,runner,...props}:Props) {
  const bridge=ctx.bridge;
  const [state,setState]=useState<LoadState>({kind:'loading'});
  const session=useSyncExternalStore(runner.subscribe,runner.getSnapshot);
  const [localView]=useState(createModelViewState);
  const matches=runner.matches(session,owner,version,props.path);
  const inDialog=props.presentation==='dialog';
  const view=inDialog&&matches&&session?session.view:localView;
  const [material,setMaterial]=useState(view.material);
  const compact=!!props.className;
  useEffect(()=>{setMaterial(view.material);},[view,session]);
  const chooseMaterial=(next:boolean)=>{view.material=next;setMaterial(next);};
  useEffect(()=>{
    let live=true;
    const lease=runner.acquire(owner,version,{path:props.path,title:props.title,revision:props.revision});
    void lease.promise.then(mesh=>{if(live)setState({kind:'ready',mesh});})
      .catch(()=>{if(live)setState({kind:'error'});});
    return ()=>{live=false;lease.release();};
  },[runner,owner,version,props.path,props.revision,bridge.directoryWatchSession]);

  // Do not keep two GPU viewports rendering the same selected model under a modal.
  // Retain only the lease and camera so returning immediately reuses parsed geometry.
  if(matches&&!inDialog)return <div className={'fl-model-placeholder'+(compact?' is-compact':'')}>
    {props.fallback}<span className="fl-model-placeholder-label"><EyeIcon size={13}/> 正在大窗查看</span>
  </div>;
  if(state.kind!=='ready')return <div className={'fl-model-placeholder'+(compact?' is-compact':'')}>
    {state.kind==='loading'?props.fallback:<ExtensionPreview {...props} bridge={bridge}/>}
    <span role="status" className="fl-model-placeholder-label">{state.kind==='loading'?<EyeIcon size={13}/>:<TriangleAlertIcon size={13}/>}
      {state.kind==='loading'?'正在读取 3D 模型…':'交互模型不可用，显示静态预览'}
    </span>
  </div>;
  const expand=compact&&!inDialog?()=>runner.open(owner,version,{path:props.path,title:props.title,revision:props.revision},view):undefined;
  return material?<MaterialViewport {...props} bridge={bridge} compact={compact}
    onInteractive={()=>chooseMaterial(false)} onExpand={expand}/>:
    <ModelViewport mesh={state.mesh} title={props.title} compact={compact} camera={view.camera}
      onMaterial={()=>chooseMaterial(true)} onExpand={expand} onError={()=>setState({kind:'error'})}/>;
}
