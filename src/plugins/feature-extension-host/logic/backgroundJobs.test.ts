import { expect, it } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import type { ExtensionBackgroundJob } from '@shared/extensionHost';
import { IPC_COMMANDS } from '@shared/protocol';
import { BackgroundJobStore, backgroundKey } from './backgroundJobs';

const job: ExtensionBackgroundJob = {extensionId:'test.background',capabilityId:'timer',label:'监控',paths:[],
 intervalSeconds:60,trigger:'manual',enabled:false,running:false};

it('preserves the native config and rejects stale poll responses plus duplicate per-job requests', async () => {
  const kernel = new FrontendKernel();
  const store = new BackgroundJobStore(kernel.ctx);
  let finishPoll!: (value:{jobs:ExtensionBackgroundJob[]})=>void;
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_LIST_BACKGROUND, () => new Promise(resolve=>{finishPoll=resolve;}));
  const poll = store.refresh();
  const expected = {...job,enabled:true,paths:['D:/fixture/a.txt'],intervalSeconds:10,trigger:'interval' as const};
  let submit!: (value:ExtensionBackgroundJob)=>void;
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_CONFIGURE_BACKGROUND, () => new Promise(resolve=>{submit=resolve;}));
  const saving = store.configure(job, expected);
  expect(await store.configure(job, expected)).toBe(false);
  finishPoll({jobs:[job]});
  await poll;
  expect(store.getSnapshot().jobs).toEqual([]);
  // Replace poll handler before the save's automatic follow-up refresh.
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_LIST_BACKGROUND, ()=>({jobs:[expected]}));
  submit(expected);
  expect(await saving).toBe(true);
  expect(store.getSnapshot().jobs).toEqual([expected]);
  expect(store.getSnapshot().pending).toEqual({});
  store.dispose(); kernel.dispose();
});

it('tracks a manual run and cancellation request separately from native schedule state', async () => {
  const kernel = new FrontendKernel(), store = new BackgroundJobStore(kernel.ctx);
  const paused = {...job,paths:['D:/fixture/a.txt']};
  let finish!: (value:ExtensionBackgroundJob)=>void;
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_LIST_BACKGROUND, ()=>({jobs:[paused]}));
  await store.refresh();
  const requests:string[] = [];
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_RUN_BACKGROUND, req=>new Promise(resolve=>{requests.push(req.requestId!);finish=resolve;}));
  const cancelled:string[] = [];
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_CANCEL_TASK, req=>{cancelled.push(req.requestId);return {cancelled:true};});
  const running = store.run(paused);
  expect(await store.run(paused)).toBe(false);
  expect(store.getSnapshot().pending[backgroundKey(job)]?.kind).toBe('run');
  await store.cancel(paused);
  await store.cancel(paused);
  expect(cancelled).toEqual(requests);
  finish({...paused,error:'已取消'});
  await running;
  expect(store.getSnapshot().pending).toEqual({});
  store.dispose();kernel.dispose();
});


it('re-enables cancellation on native refusal or transport error without ending the run', async () => {
  const kernel = new FrontendKernel(), store = new BackgroundJobStore(kernel.ctx);
  const paused = {...job,paths:['D:/fixture/a.txt']};
  let finish!: (value:ExtensionBackgroundJob)=>void;
  let attempt = 0;
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_LIST_BACKGROUND, () => ({jobs:[paused]}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_RUN_BACKGROUND, () => new Promise(resolve => { finish = resolve; }));
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_CANCEL_TASK, () => {
    attempt++;
    if (attempt === 2) throw new Error('transport offline');
    return {cancelled:attempt === 3};
  });
  await store.refresh();
  const running = store.run(paused);
  const key = backgroundKey(job);
  await store.cancel(paused);
  expect(store.getSnapshot().pending[key]).toMatchObject({kind:'run',cancelling:false});
  expect(store.getSnapshot().errors[key]).toContain('无法取消');
  await store.cancel(paused);
  expect(store.getSnapshot().pending[key]).toMatchObject({kind:'run',cancelling:false});
  expect(store.getSnapshot().errors[key]).toContain('transport offline');
  await store.cancel(paused);
  await store.cancel(paused);
  expect(attempt).toBe(3);
  expect(store.getSnapshot().pending[key]).toMatchObject({kind:'run',cancelling:true});
  finish({...paused,error:'任务已取消'});
  await running;
  expect(store.getSnapshot().pending).toEqual({});
  store.dispose(); kernel.dispose();
});

it('does not allow a late cancellation rejection to overwrite a newer run', async () => {
  const kernel = new FrontendKernel(), store = new BackgroundJobStore(kernel.ctx);
  const paused = {...job,paths:['D:/fixture/a.txt']};
  const finishes: Array<(value:ExtensionBackgroundJob)=>void> = [];
  let rejectOld!: (error: unknown)=>void;
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_LIST_BACKGROUND, ()=>({jobs:[paused]}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_RUN_BACKGROUND, () => new Promise(resolve => { finishes.push(resolve); }));
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_CANCEL_TASK, () => new Promise((_,reject) => { rejectOld=reject; }));
  await store.refresh();
  const first = store.run(paused);
  const cancelling = store.cancel(paused);
  finishes[0]!(paused);
  await first;
  const second = store.run(paused);
  const key = backgroundKey(job);
  const current = store.getSnapshot().pending[key];
  expect(current).toBeDefined();
  rejectOld(new Error('旧取消响应'));
  await cancelling;
  expect(store.getSnapshot().pending[key]).toEqual(current);
  expect(store.getSnapshot().errors[key]).toBeUndefined();
  finishes[1]!(paused);
  await second;
  store.dispose(); kernel.dispose();
});
