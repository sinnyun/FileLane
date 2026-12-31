import { afterEach, expect, it } from 'vitest';
import { waitFor } from '@testing-library/react';
import { FrontendKernel } from '@core/kernel';
import { IPC_COMMANDS } from '@shared/protocol';
import type { ExtensionRecord } from '@shared/extensionHost';
import featureExtensionHost from '../index';
import { isLocalPreviewPng } from '../components/ExtensionPreview';

let kernel: FrontendKernel;
afterEach(() => kernel?.dispose());

function record(id = 'test.media', version = '1.0.0', enabled = true): ExtensionRecord {
  return {
    manifest: {
      schemaVersion: 1, id, name: id, version, worker: { entry: 'worker.exe' },
      capabilities: [
        { kind: 'thumbnail', extensions: ['abc'] },
        { kind: 'preview', extensions: ['abc'] },
        { kind: 'tool', extensions: ['xyz'] },
      ],
    },
    enabled, active: enabled,
  };
}

const entry = {
  id: 'entry', kind: 'asset' as const, title: 'file.abc', category: 'demo', tags: [],
  sourcePath: 'D:/fixtures/file.abc', fileMeta: { ext: 'abc' }, createdAt: '1', updatedAt: '1',
};
async function boot(records: ExtensionRecord[]) {
  kernel = new FrontendKernel();
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_LIST, () => ({ extensions: records }));
  kernel.registerPlugin(featureExtensionHost);
  await kernel.boot({ loadConfig: false });
  await waitFor(() => expect(kernel.ctx.extensionHost?.getSnapshot().loaded).toBe(true));
}

it('mounts a separate Cordis child for each active backend record and disposes effects on disable and uninstall', async () => {
  await boot([record('test.b'), record('test.a')]);
  const host = kernel.ctx.extensionHost!;
  const media = kernel.ctx.assetMedia;
  await waitFor(() => expect(media.thumbnailProviderKey('.ABC')).toBe('test.a@1.0.0|test.b@1.0.0'));
  expect(media.resolveFilePreview('ABC')?.id).toBe('test.a');
  expect(media.resolveViewer('lightbox', entry)?.id).toBe('extension-host:test.a');
  expect(media.resolveViewer('inspector', { ...entry, diskIdentity: { status: 'offline' } })).toBeNull();
  expect(media.thumbnailProviderKey('xyz')).toBe('');
  expect(media.resolveFilePreview('xyz')).toBeNull();

  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_SET_ENABLED, ({ id, enabled }) => record(id, '1.0.0', enabled));
  await host.setEnabled('test.a', false);
  await waitFor(() => expect(media.thumbnailProviderKey('abc')).toBe('test.b@1.0.0'));
  expect(media.resolveFilePreview('abc')?.id).toBe('test.b');
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_UNINSTALL, () => ({ removed: true }));
  await host.uninstall('test.b');
  await waitFor(() => expect(media.resolveFilePreview('abc')).toBeNull());
  expect(media.resolveViewer('lightbox', entry)).toBeNull();
  expect(media.thumbnailProviderKey('abc')).toBe('');
});

it('updating disables and cleans the previous version, then re-enable mounts only new version', async () => {
  await boot([record()]);
  const host = kernel.ctx.extensionHost!;
  const media = kernel.ctx.assetMedia;
  await waitFor(() => expect(media.thumbnailProviderKey('abc')).toBe('test.media@1.0.0'));
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_INSTALL, () => record('test.media', '2.0.0', false));
  expect(await host.install('D:/fixtures/update.zip')).toBe(true);
  await waitFor(() => expect(media.thumbnailProviderKey('abc')).toBe(''));
  expect(media.resolveViewer('inspector', entry)).toBeNull();
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_SET_ENABLED, () => record('test.media', '2.0.0'));
  await host.setEnabled('test.media', true);
  await waitFor(() => expect(media.thumbnailProviderKey('abc')).toBe('test.media@2.0.0'));
  expect(media.resolveFilePreview('abc')?.version).toBe('2.0.0');
  await kernel.disablePlugin('feature-extension-host');
  expect(media.resolveFilePreview('abc')).toBeNull();
  expect(media.resolveViewer('lightbox', entry)).toBeNull();
  expect(media.thumbnailProviderKey('abc')).toBe('');
});

it('drops a late backend response when the parent runtime is disposed', async () => {
  kernel = new FrontendKernel();
  let finish!: (value: { extensions: ExtensionRecord[] }) => void;
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_LIST, () => new Promise(resolve => { finish = resolve; }));
  kernel.registerPlugin(featureExtensionHost);
  await kernel.boot({ loadConfig: false });
  await waitFor(() => expect(finish).toBeTypeOf('function'));
  const media = kernel.ctx.assetMedia;
  await kernel.disablePlugin('feature-extension-host');
  finish({ extensions: [record()] });
  await kernel.ctx.events.flush();
  expect(media.thumbnailProviderKey('abc')).toBe('');
  expect(media.resolveViewer('lightbox', entry)).toBeNull();
});

it('failed backend refresh fails closed and retains readable records', async () => {
  await boot([record()]);
  const host = kernel.ctx.extensionHost!;
  await waitFor(() => expect(kernel.ctx.assetMedia.thumbnailProviderKey('abc')).toBeTruthy());
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_LIST, () => { throw new Error('host offline'); });
  expect(await host.refresh()).toBe(false);
  expect(host.getSnapshot()).toMatchObject({ error: 'host offline', records: [{ enabled: true, active: false }] });
  expect(kernel.ctx.assetMedia.thumbnailProviderKey('abc')).toBe('');
});

it('accepts only local rendered PNG paths, not web/data/blob URLs or worker markup', () => {
  expect(isLocalPreviewPng('D:/Cache/preview.png')).toBe(true);
  expect(isLocalPreviewPng('D:\\cache\\preview.PNG')).toBe(true);
  for (const rejected of ['https://foo/x.png', 'data:image/png;base64,AAAA', 'blob:x.png', '//foo/a.png', 'worker.html', 'D:/cache/output.svg']) {
    expect(isLocalPreviewPng(rejected)).toBe(false);
  }
});


function extended(id: string, enabled = true, protocol: 1 | 2 = 2): ExtensionRecord {
  const result = record(id, '1.0.0', enabled);
  result.manifest.worker.protocolVersion = protocol;
  result.manifest.capabilities = [
    { kind: 'tool', id: 'calculate', label: '计算', extensions: ['txt'] },
    { kind: 'inspector', id: 'details', label: '属性', extensions: ['txt'] },
    { kind: 'background', id: 'watch', label: '持续检查' },
  ];
  return result;
}

it('V2 contributes tools and inspectors, v1 legacy declarations stay inert, disable removes only selected owner', async () => {
  await boot([extended('test.first'), extended('test.second'), extended('test.legacy', true, 1)]);
  const host = kernel.ctx.extensionHost!;
  await waitFor(() => expect(kernel.ui.getSnapshot().fileTools.map(tool => tool.id)).toEqual(['test.first:calculate', 'test.second:calculate']));
  expect(kernel.ctx.assetMedia.getFileInspectors('txt').map(group => group.id)).toEqual(['test.first:details', 'test.second:details']);
  expect(kernel.ctx.assetMedia.getFileInspectors('png')).toEqual([]);
  let finish!: (res: {extensionId:string;capabilityId:string;label:string;report:{fields:[]}})=>void;
  const cancels: string[] = [], calls: string[] = [];
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_RUN_TOOL, request => {
    calls.push(request.requestId!);
    return new Promise(resolve => { finish = resolve; });
  });
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_CANCEL_TASK, request => {
    cancels.push(request.requestId); return { cancelled: true };
  });
  const first = kernel.ui.getSnapshot().fileTools[0]!;
  first.run([{path:'D:/fixture/a.txt',name:'a.txt'}]);
  first.run([{path:'D:/fixture/b.txt',name:'b.txt'}]);
  expect(calls).toHaveLength(1);
  expect(host.toolRunner.getSnapshot()?.status).toBe('running');
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_SET_ENABLED, ({id, enabled}) => extended(id, enabled));
  await host.setEnabled('test.first', false);
  await waitFor(() => expect(host.toolRunner.getSnapshot()).toBeNull());
  expect(cancels).toEqual(calls);
  finish({extensionId:'test.first',capabilityId:'calculate',label:'old',report:{fields:[]}});
  await Promise.resolve();
  expect(host.toolRunner.getSnapshot()).toBeNull();
  expect(kernel.ui.getSnapshot().fileTools.map(tool=>tool.id)).toEqual(['test.second:calculate']);
  expect(kernel.ctx.assetMedia.getFileInspectors('txt').map(group=>group.id)).toEqual(['test.second:details']);
});

it('closes the global model viewer and removes its native menu capability on Cordis disable and uninstall', async () => {
  const model=record('test.model','1.0.0');
  model.manifest.worker.protocolVersion=4;
  model.manifest.capabilities=[{kind:'preview',previewMode:'mesh',extensions:['abc']}];
  await boot([model]);
  const host=kernel.ctx.extensionHost!,media=kernel.ctx.assetMedia;
  await waitFor(()=>expect(media.resolveInteractiveFilePreview('ABC')).toBeTruthy());
  const target={path:'D:/fixtures/model.abc',title:'model.abc',revision:1};
  media.resolveInteractiveFilePreview('ABC')!.openInteractivePreview!(target);
  expect(host.previewRunner.getSnapshot()?.target).toEqual(target);
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_SET_ENABLED,({enabled})=>({...model,enabled,active:enabled}));
  await host.setEnabled('test.model',false);
  expect(host.previewRunner.getSnapshot()).toBeNull();expect(media.resolveInteractiveFilePreview('abc')).toBeNull();
  await host.setEnabled('test.model',true);
  media.resolveInteractiveFilePreview('abc')!.openInteractivePreview!(target);
  expect(host.previewRunner.getSnapshot()).not.toBeNull();
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_UNINSTALL,()=>({removed:true}));
  await host.uninstall('test.model');
  expect(host.previewRunner.getSnapshot()).toBeNull();expect(media.resolveInteractiveFilePreview('abc')).toBeNull();
});
