import { applyIncrementalFolderChanges as apply } from '../browser-workspace/logic/folderIncremental';
import type { FolderListingEntry } from '../browser-workspace/logic/folderListing';
import { describe, expect, it, vi } from 'vitest';
import { IPC_COMMANDS as IPC } from '@shared/protocol';
import type { BridgeService } from '../services/bridge.service';
import { FrontendKernel } from '../kernel/kernel';
import { acquireDirectoryWatch as acquire, watchRescanTouches } from '../services/directoryWatch';

const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
describe('live directory leases', () => {
  it('shares Windows path aliases and keeps a dual pane alive when focus closes', async () => {
    const invoke = vi.fn(async () => ({}));
    const bridge = { invoke } as unknown as BridgeService;
    const a = acquire(bridge, 'D:\\Root\\A');
    const b = acquire(bridge, 'd:/root/a/');
    await flush();
    expect(invoke.mock.calls).toEqual([[IPC.FS_WATCH_DIRECTORY, { rootPath:'D:\\Root\\A', recursive:false }]]);
    a(); a(); await flush();
    expect(invoke).toHaveBeenCalledTimes(1);
    b(); await flush();
    expect(invoke).toHaveBeenLastCalledWith(IPC.FS_UNWATCH_DIRECTORY,{ rootPath:'D:\\Root\\A',recursive:false });
  });
  it('uses only the project tree plus unrelated external directories and hands leases back when it closes', async () => {
    const invoke = vi.fn(async () => ({}));
    const bridge = { invoke } as unknown as BridgeService;
    const project = acquire(bridge, 'D:/proj', true);
    const child = acquire(bridge, 'D:/PROJ/nested');
    const ext = acquire(bridge, 'D:/project-external');
    await flush();
    expect(invoke).toHaveBeenCalledTimes(2);
    project(); await flush();
    expect(invoke.mock.calls.slice(2)).toEqual([
      [IPC.FS_WATCH_DIRECTORY, {rootPath:'D:/PROJ/nested',recursive:false}],
      [IPC.FS_UNWATCH_DIRECTORY,{rootPath:'D:/proj'}],
    ]);
    child(); ext();
  });
  it('serializes reopen while native unsubscribe is still in flight', async () => {
    let finish!: () => void;
    const invoke = vi.fn((cmd:string) => cmd === IPC.FS_UNWATCH_DIRECTORY
      ? new Promise<void>(resolve => { finish=resolve; }) : Promise.resolve());
    const bridge = { invoke } as unknown as BridgeService;
    const a = acquire(bridge, 'D:/photos'); await flush(); a();
    const b = acquire(bridge, 'd:/Photos'); await flush();
    expect(invoke).toHaveBeenCalledTimes(2);
    finish(); await flush();
    expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual([IPC.FS_WATCH_DIRECTORY,IPC.FS_UNWATCH_DIRECTORY,IPC.FS_WATCH_DIRECTORY]);
    b(); finish(); await flush();
  });
  it('shares leases across real Cordis proxies during StrictMode-style mount cleanup while opening', async () => {
    const kernel = new FrontendKernel();
    await kernel.boot({loadConfig:false});
    let finish!: () => void;
    const path='D:/native-outer-folder';
    const watch=vi.fn(()=>new Promise<{watching:boolean;rootPath:string}>(resolve=>{finish=()=>resolve({watching:true,rootPath:path});}));
    const unwatch=vi.fn(async()=>({watching:false}));
    kernel.bridge.setMockHandler(IPC.FS_WATCH_DIRECTORY,watch);
    kernel.bridge.setMockHandler(IPC.FS_UNWATCH_DIRECTORY,unwatch);
    try {
      const firstProxy=kernel.ctx.bridge;
      const releaseFirst=acquire(firstProxy,path);
      releaseFirst();
      const secondProxy=kernel.ctx.bridge;
      expect(firstProxy.directoryWatchSession).toBe(kernel.bridge.directoryWatchSession);
      expect(secondProxy.directoryWatchSession).toBe(kernel.bridge.directoryWatchSession);
      const releaseSecond=acquire(secondProxy,path);
      finish();await flush();
      expect(watch).toHaveBeenCalledTimes(1);expect(unwatch).not.toHaveBeenCalled();
      const releaseBrowser=acquire(kernel.bridge,path);
      releaseSecond();await flush();expect(unwatch).not.toHaveBeenCalled();
      releaseBrowser();await flush();expect(unwatch).toHaveBeenCalledTimes(1);
    }finally{kernel.dispose();}
  });
  it('limits overflow recovery to actual ancestry rather than equal prefixes', () => {
    expect(watchRescanTouches('D:/A','D:/A/B',true)).toBe(true);
    expect(watchRescanTouches('D:/A','D:/A/B',false)).toBe(false);
    expect(watchRescanTouches('D:/AB','D:/A',true)).toBe(false);
    expect(watchRescanTouches('D:/A/B','d:\\a',false)).toBe(true);
  });
});

it('applies a grouped create under its actual parent and removes the whole subtree without a walk',()=>{
  const folder:FolderListingEntry={id:'group',kind:'folder',name:'Art',path:'D:/Work/Art',size:0,mtimeMs:1,mimeType:null,folderDisplayPath:'\u6839\u76ee\u5f55'};
  const file:FolderListingEntry={id:'img',kind:'image',name:'hero.png',path:'D:/Work/Art/hero.png',size:12,mtimeMs:7,mimeType:null};
  const created=apply({entries:[folder],totalCount:1,recursiveCount:1},'D:/Work',true,[{kind:'modified',path:file.path,entry:file}]);
  expect(created.needsSilentReload).toBe(false);expect(created.entries[1]?.folderDisplayPath).toBe('Art');
  const removed=apply(created,'D:/Work',true,[{kind:'removed',path:folder.path,entry:null}]);
  expect(removed.entries).toEqual([]); expect(removed.totalCount).toBe(0);expect(removed.needsSilentReload).toBe(false);
});
