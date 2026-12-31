import type { Context } from 'cordis';
import type { InteractiveFileTarget } from '@core/services/assetMedia.service';
import { IPC_COMMANDS } from '@shared/protocol';
import { defaultModelCamera, modelAssetUrl, readModelMesh, type ModelCamera, type ModelMesh } from './modelMesh';

type ViewState = { camera: { current: ModelCamera }; material: boolean };
export function createModelViewState(): ViewState { return { camera: { current: defaultModelCamera() }, material: false }; }

function pathKey(path: string): string {
  const normalized = path.replace(/\\/g,'/');
  return /^(?:[a-z]:|\/\/)/i.test(normalized) ? normalized.toLowerCase() : normalized;
}
function sourceKey(owner: string, version: string, target: InteractiveFileTarget) {
  return JSON.stringify([owner, version, pathKey(target.path), String(target.revision)]);
}
export interface ModelDialogRequest {
  owner: string;
  version: string;
  key: string;
  target: InteractiveFileTarget;
  view: ViewState;
}
interface Resource {
  owner: string;
  promise: Promise<ModelMesh>;
  abort: () => void;
  consumers: number;
  releaseTimer?: ReturnType<typeof setTimeout>;
  failed: boolean;
}

/** A single host-owned modal plus active, reference-counted geometry.
 * Inline and large previews of the same revision share one native request;
 * the last consumer cancels a worker/fetch and releases the geometry. */
export class InteractivePreviewRunner {
  private disposed=false;
  private snapshot: ModelDialogRequest | null=null;
  private listeners=new Set<()=>void>();
  private resources=new Map<string,Resource>();
  private readonly ctx:Context;
  constructor(ctx:Context){this.ctx=ctx;}

  getSnapshot = () => this.snapshot;
  subscribe = (listener:()=>void) => {
    this.listeners.add(listener);
    return ()=>{ this.listeners.delete(listener); };
  };
  private publish(next: ModelDialogRequest | null) {
    this.snapshot=next;
    for (const notify of this.listeners) notify();
  }
  open(owner: string,version: string,target: InteractiveFileTarget,view=createModelViewState()) {
    if(this.disposed) return;
    const key=sourceKey(owner,version,target);
    if(this.snapshot?.key===key) return;
    this.publish({owner,version,key,target:{...target},view});
  }
  close = () => { if(this.snapshot) this.publish(null); };
  closeIf = (key: string) => { if(this.snapshot?.key===key)this.close(); };
  matches(request: ModelDialogRequest | null, owner: string,version: string,path:string) {
    return request?.owner===owner && request.version===version && pathKey(request.target.path)===pathKey(path);
  }

  acquire(owner:string,version:string,target:InteractiveFileTarget) {
    const key=sourceKey(owner,version,target);
    let entry=this.resources.get(key);
    if(!entry || entry.failed) {
      if(this.disposed) return {promise:Promise.reject(Error('扩展宿主尚未运行')),release:()=>{}};
      const controller=new AbortController(),requestId=crypto.randomUUID();
      let pending=false, start: ReturnType<typeof setTimeout>;
      let rejectPromise:(error:unknown)=>void=()=>{};
      const result=new Promise<ModelMesh>((resolve,reject)=>{
        rejectPromise=reject;
        start=setTimeout(()=>{
          pending=true;
          void this.ctx.bridge.invoke(IPC_COMMANDS.EXTENSION_HOST_LOAD_MODEL,{path:target.path,requestId})
            .then(async value=>{
              pending=false;
              if(controller.signal.aborted) throw Error('模型加载已取消');
              const url=value.path && modelAssetUrl(value.path);
              if(!url) throw Error('模型缓存不可用');
              return readModelMesh(url,controller.signal);
            }).then(resolve).catch(error=>{pending=false;reject(error);});
        },0);
      });
      const request:Resource={owner,promise:result,consumers:0,failed:false,abort:()=>{
        if(controller.signal.aborted)return;
        clearTimeout(start);controller.abort();rejectPromise(Error('模型加载已取消'));
        if(pending) void this.ctx.bridge.invoke(IPC_COMMANDS.EXTENSION_HOST_CANCEL_TASK,{requestId}).catch(()=>{});
      }};
      void result.catch(()=>{request.failed=true;});
      entry=request;this.resources.set(key,entry);
    }
    clearTimeout(entry.releaseTimer);entry.releaseTimer=undefined;
    entry.consumers++;
    let released=false;
    return {promise:entry.promise,release:()=>{
      if(released)return;released=true;entry.consumers--;
      if(!entry.consumers) {
        entry.releaseTimer=setTimeout(()=>{
          if(entry.consumers)return;
          if(this.resources.get(key)===entry)this.resources.delete(key);
          entry.abort();
        },0);
      }
    }};
  }
  cancelOwner(owner:string) {
    if(this.snapshot?.owner===owner)this.close();
    for(const [key,value] of this.resources) if(value.owner===owner){
      clearTimeout(value.releaseTimer);value.abort();this.resources.delete(key);
    }
  }
  dispose() {
    this.disposed=true;this.close();
    for(const value of this.resources.values()){clearTimeout(value.releaseTimer);value.abort();}
    this.resources.clear();this.listeners.clear();
  }
}
