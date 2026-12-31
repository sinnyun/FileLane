import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { FrontendKernel } from '../kernel';
import { IPC_COMMANDS } from '@shared/protocol';
import type { ExtensionInspectorGroup } from '@shared/extensionHost';
import { toolSelection, MAX_EXTENSION_INPUT_BYTES } from '../file-tools/fileExtensionActions';
import { FileInspectorOutlet } from '../file-tools/FileInspectorOutlet';
import type { FileToolSlot } from '../services/ui.service';

afterEach(cleanup);
const tool: FileToolSlot = { id: 'demo.stat', label: '统计', extensionName: '示例', extensions: ['txt'], run() {} };
const file = { path: 'D:/fixture/A.TXT', name: '可编辑标题.png', isDir: false, size: 25 };
it('allows only the complete selection of distinct supported live local files', () => {
  expect(toolSelection([file], tool)).toEqual([{ path: file.path, name: file.name }]);
  for (const rejected of [{ ...file, path: 'D:/fixture/A.png' }, { ...file, isDir: true },
    { ...file, offline: true }, { ...file, path: 'https://foo/A.txt' }, { ...file, blob: new File(['x'], 'a.txt') },
    { ...file, size: MAX_EXTENSION_INPUT_BYTES + 1 }]) {
    expect(toolSelection([file, rejected], tool)).toBeNull();
  }
  expect(toolSelection([], tool)).toBeNull();
  expect(toolSelection([file, { ...file, path: 'd:\\FIXTURE\\a.txt' }], tool)).toBeNull();
  expect(toolSelection(Array.from({length: 17}, (_, i) => ({ ...file, path: 'D:/' + i + '.txt' })), tool)).toBeNull();
  expect(toolSelection([{ ...file, path: 'D:/fixture/no-extension' }], { ...tool, extensions: [] })).toBeTruthy();
});

it('aggregates active inspectors for one file and cancels previous selection, ignoring stale and undeclared groups', async () => {
  const kernel = new FrontendKernel();
  vi.spyOn(kernel.bridge, 'isTauri').mockReturnValue(true);
  kernel.ctx.assetMedia.registerFileInspector({ id: 'one:metadata', extensionId: 'one', capabilityId: 'metadata', label: '文本信息', version: '1', extensions: ['txt'] });
  const disposeTwo = kernel.ctx.assetMedia.registerFileInspector({ id: 'two:checksum', extensionId: 'two', capabilityId: 'checksum', label: '校验', version: '1', extensions: [] });
  const pending = new Map<string, { requestId: string; done: (res: { groups: ExtensionInspectorGroup[] }) => void }>();
  const cancelled: string[] = [];
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_INSPECT, ({path, requestId}) =>
    new Promise(done => pending.set(path, { requestId: requestId!, done })));
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_CANCEL_TASK, ({requestId}) => {cancelled.push(requestId);return {cancelled:true};});
  const draw = (path: string) => <FileInspectorOutlet ctx={kernel.ctx} path={path} revision={1}/>;
  const view = render(draw('D:/A.txt'));
  await waitFor(() => expect(pending.size).toBe(1));
  view.rerender(draw('D:/B.txt'));
  await waitFor(() => expect(pending.size).toBe(2));
  expect(cancelled).toEqual([pending.get('D:/A.txt')!.requestId]);
  await act(async () => {
    pending.get('D:/A.txt')!.done({groups:[{extensionId:'one',capabilityId:'metadata',label:'old',report:{fields:[{label:'旧',value:'不得显示'}]}}]});
    pending.get('D:/B.txt')!.done({groups:[
      {extensionId:'one',capabilityId:'metadata',label:'one',report:{fields:[{label:'正文',value:'<img onerror=alert(1)>'}]}},
      {extensionId:'two',capabilityId:'checksum',label:'two',error:'解析失败'},
      {extensionId:'undeclared',capabilityId:'fake',label:'未注册能力',report:{fields:[{label:'秘密',value:'隐藏'}]}},
    ]});
  });
  expect(screen.queryByText('不得显示')).toBeNull();
  expect(screen.queryByText('隐藏')).toBeNull();
  expect(screen.getByText('<img onerror=alert(1)>')).toBeVisible();
  expect(view.container.querySelector('img')).toBeNull();
  expect(screen.getByText('解析失败')).toBeVisible();
  act(disposeTwo);
  await waitFor(() => expect(screen.queryByText('校验')).toBeNull());
  view.unmount(); kernel.dispose();
});
