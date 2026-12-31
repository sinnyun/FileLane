import { afterEach,expect,it,vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { IPC_COMMANDS as IPC } from '@shared/protocol';
import { InteractivePreviewRunner } from './interactivePreview';
import { waitFor } from '@testing-library/react';
const target={path:'D:/fixtures/demo.obj',title:'demo.obj',revision:1};

let kernel:FrontendKernel;let runner:InteractivePreviewRunner;
afterEach(async()=>{runner?.dispose();await kernel?.dispose();});
async function setup(){
  kernel=new FrontendKernel();await kernel.boot({loadConfig:false});
  runner=new InteractivePreviewRunner(kernel.ctx);
}
const delayed=new Promise<never>(()=>{});

it('one owner+file+version+revision global session, repeated open no duplicate and owner cleanup closes it',async()=>{
  await setup();
  const notify=vi.fn();runner.subscribe(notify);
  runner.open('test.model','1.0.0',target);
  runner.open('test.model','1.0.0',{...target,path:'d:\\fixtures\\DEMO.OBJ',revision:'1'});
  expect(notify).toHaveBeenCalledTimes(1);
  expect(runner.getSnapshot()?.target).toEqual(target);
  runner.cancelOwner('other');
  expect(runner.getSnapshot()).not.toBeNull();
  runner.cancelOwner('test.model');expect(runner.getSnapshot()).toBeNull();
});

it('inline and dialog coalesce one native worker, last release alone cancels it',async()=>{
  await setup();
  const load=vi.fn(()=>delayed), cancel=vi.fn(()=>({cancelled:true}));
  kernel.bridge.setMockHandler(IPC.EXTENSION_HOST_LOAD_MODEL,load);
  kernel.bridge.setMockHandler(IPC.EXTENSION_HOST_CANCEL_TASK,cancel);
  const a=runner.acquire('test.model','1.0.0',target);
  const b=runner.acquire('test.model','1.0.0',{...target,path:'d:\\fixtures\\DEMO.OBJ',revision:'1'});
  expect(a.promise).toBe(b.promise);
  await waitFor(()=>expect(load).toHaveBeenCalledTimes(1));
  a.release();await new Promise(r=>setTimeout(r,20));expect(cancel).not.toHaveBeenCalled();
  b.release();await waitFor(()=>expect(cancel).toHaveBeenCalledTimes(1));
  await expect(b.promise).rejects.toThrow('取消');
});

it('does not merge new source revisions, disposes owner requests and ignores later releases',async()=>{
  await setup();
  const load=vi.fn(()=>delayed),cancel=vi.fn(()=>({cancelled:true}));
  kernel.bridge.setMockHandler(IPC.EXTENSION_HOST_LOAD_MODEL,load);
  kernel.bridge.setMockHandler(IPC.EXTENSION_HOST_CANCEL_TASK,cancel);
  const a=runner.acquire('test.model','1.0.0',target),b=runner.acquire('test.model','1.0.0',{...target,revision:2});
  expect(a.promise).not.toBe(b.promise);
  await waitFor(()=>expect(load).toHaveBeenCalledTimes(2));
  runner.cancelOwner('test.model');
  expect(cancel).toHaveBeenCalledTimes(2);
  a.release();b.release();await new Promise(r=>setTimeout(r,20));expect(cancel).toHaveBeenCalledTimes(2);
});
