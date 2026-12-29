import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react';
import type { Context } from 'cordis';
import type { FrontendKernel } from '../../kernel/kernel';
import { referencePathValid, type BrowserFolderReferenceTarget } from '../../shell/folderReference';
import { BrowserWorkspace } from './BrowserWorkspace';

interface BrowserHost {
  kernel: FrontendKernel;
  folderReferenceTarget?: BrowserFolderReferenceTarget | null;
  onOpenBrowsePath?: (path?:string,newTab?:boolean)=>void;
}
const Host = createContext<BrowserHost | null>(null);

/** Supply the existing application's kernel and same document-bound reference
 * action to both canvas and the focused browser. No second kernel or store. */
export function FocusedFolderBrowserProvider({kernel,folderReferenceTarget,onOpenBrowsePath,children}:
  BrowserHost & {children:ReactNode}) {
  const value=useMemo(()=>({kernel,folderReferenceTarget,onOpenBrowsePath}),
    [kernel,folderReferenceTarget,onOpenBrowsePath]);
  return <Host.Provider value={value}>{children}</Host.Provider>;
}

/** Reverse link always goes to the application's real browse workspace with a
 * new tab; it never mutates the floating browser's transient session. */
export function useOpenFolderInBrowser():((path:string)=>void)|undefined {
  const host=useContext(Host);
  const open=useCallback((path:string)=>{
    if(!host?.onOpenBrowsePath)return;
    if(!referencePathValid(path)){
      host.kernel.ui.pushToast('请选择真实文件夹目录','warning');
      return;
    }
    host.onOpenBrowsePath(path,true);
  },[host]);
  return host?.onOpenBrowsePath ? open : undefined;
}

export interface FocusedFolderBrowserProps {
  /** Canvas plugins pass their normal Context; the provider supplies the host. */
  ctx?:Context;
  initialPath:string;
  onPathChange?:(path:string)=>void;
}

/** This is the actual central BrowserWorkspace/BrowserPane presentation. It
 * only changes host chrome and session ownership, not the file browser. */
export function FocusedFolderBrowser({initialPath,onPathChange}:FocusedFolderBrowserProps){
  const host=useContext(Host);
  if(!host)return <div role="status">当前画布未连接文件浏览工作空间。</div>;
  return <BrowserWorkspace key={initialPath} kernel={host.kernel}
    folderReferenceTarget={host.folderReferenceTarget}
    focusedDirectory={{initialPath,onPathChange}}/>;
}
