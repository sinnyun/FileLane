import { afterEach, describe, expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { waitFor } from '@testing-library/react';
import featureExtensionHost from '../feature-extension-host';
import type { PublicArchiveStoreFile, TemplateSlotDescriptor } from '@shared/domain';
import type { ExtensionRecord } from '@shared/extensionHost';
import { IPC_COMMANDS, type IpcCommandMap } from '@shared/protocol';
import { featurePublicArchivePlugin } from '../feature-public-archive';
import { templateScannerOptions } from '../feature-public-archive/components/TemplateScannerPicker';
import { capabilityDescriptors, capabilityExtensions } from '../feature-extension-host/logic/capabilities';
import { masterSlots } from '../feature-project-scaffold/logic/batchWorkbenchModel';

type ScanResponse = IpcCommandMap[typeof IPC_COMMANDS.PUBLIC_ARCHIVE_INSPECT_FILE]['response'];
const selection = { id:'io.filelane.extensions.tdraw-template-scan', capabilityId:'tdraw_scan' };
const path = 'D:/fixture/批量.tdraw';
const slot = (key: string, kind: TemplateSlotDescriptor['kind']='text'): TemplateSlotDescriptor =>
  ({key, kind,label:key,pageIndex:1,layerName:'TPL_桌卡',defaultValue:''});
const fixture = (): PublicArchiveStoreFile => ({
  version:1,storageDir:'D:/fixture',updatedAt:'2026-12-30T00:00:00Z',entries:[{
    id:'template',kind:'template',title:'桌卡',category:'模板',tags:[],sourcePath:path,
    fileMeta:{ext:'tdraw'},templateSlots:[slot('TPL_桌卡','frame'),slot('旧字段')],
    templateScannedAt:'2026-12-30T00:00:00Z',createdAt:'2026-12-30T00:00:00Z',updatedAt:'2026-12-30T00:00:00Z',
  }],
});
let kernel: FrontendKernel | undefined;
afterEach(async () => { if(kernel) await kernel.dispose(); kernel=undefined;vi.restoreAllMocks(); });
async function boot(){
  kernel=new FrontendKernel();
  vi.spyOn(kernel.bridge,'isTauri').mockReturnValue(true);
  kernel.bridge.setMockHandler(IPC_COMMANDS.PUBLIC_ARCHIVE_LOAD,()=>({filePath:'D:/fixture/public-archive.json',store:fixture()}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.PUBLIC_ARCHIVE_SAVE,({store})=>({saved:true,filePath:'D:/fixture/public-archive.json',store}));
  kernel.registerPlugin(featurePublicArchivePlugin);
  await kernel.enablePlugin(featurePublicArchivePlugin.manifest.id);
  const service=kernel.ctx.publicArchive!;
  await service.reload();
  return {service,bridge:kernel.bridge};
}

describe('typed scanner selection and shared archive state',()=>{
  it('preserves warning vs successful empty and omits the explicit selection for the built-in route',async()=>{
    const {service,bridge}=await boot();
    const seen: unknown[]=[];
    let response: ScanResponse={path,exists:true,scanWarning:'worker failed'};
    bridge.setMockHandler(IPC_COMMANDS.PUBLIC_ARCHIVE_INSPECT_FILE,req=>{seen.push(req);return response;});
    await service.scanTemplateSlots('template',selection);
    expect(seen[0]).toEqual({path,scanTemplate:true,templateScanner:selection});
    expect(service.getTemplates()[0].templateSlots).toEqual(fixture().entries[0].templateSlots);
    expect(service.getTemplates()[0].templateScannedAt).toBe(fixture().entries[0].templateScannedAt);
    response={path,exists:true,templateSlots:[]};
    await service.scanTemplateSlots('template');
    expect(seen[1]).toEqual({path,scanTemplate:true});
    expect(service.getTemplates()[0].templateSlots).toEqual([]);
    expect(service.getTemplates()[0].templateScannedAt).not.toBe(fixture().entries[0].templateScannedAt);
  });
  it('discards an older late scan and exposes only latest fields through the actual Studio table model',async()=>{
    const {service,bridge}=await boot();
    let finish!: (v:ScanResponse)=>void;
    let calls=0;
    const latest=[slot('TPL_桌卡','frame'),slot('新变量'),slot('新变量'),slot('Logo','image')];
    bridge.setMockHandler(IPC_COMMANDS.PUBLIC_ARCHIVE_INSPECT_FILE,()=> ++calls===1
      ? new Promise(resolve=>{finish=resolve;}) : {path,exists:true,templateSlots:latest});
    const older=service.scanTemplateSlots('template',selection);
    await service.scanTemplateSlots('template');
    finish({path,exists:true,templateSlots:[slot('TPL_桌卡','frame'),slot('迟到字段')]});
    expect(await older).toBeNull();
    expect(service.getTemplates()[0].templateSlots).toEqual(latest);
    expect(masterSlots({id:'template',group:'TPL_桌卡'},service.getTemplates()).map(s=>s.key)).toEqual(['新变量','Logo']);
  });
  it('shows only the active dedicated p5 scanner; does not dispatch it as legacy media/report',()=>{
    const row:ExtensionRecord={ enabled:true,active:true,
      manifest:{schemaVersion:1,id:selection.id,name:'模板扫描',version:'1.0.0',
        worker:{entry:'bin/worker.exe',protocolVersion:5},
        capabilities:[{kind:'template_scan',id:selection.capabilityId,extensions:['tdraw']}]}
    };
    expect(templateScannerOptions([row])).toEqual([{selection,label:'模板扫描'}]);
    expect(templateScannerOptions([{...row,active:false},{...row,manifest:{...row.manifest,worker:{entry:'bin/worker.exe',protocolVersion:4}}}])).toEqual([]);
    expect(capabilityDescriptors(row,'thumbnail')).toEqual([]);
    expect(capabilityDescriptors(row,'tool')).toEqual([]);
    expect(capabilityExtensions(row,'preview')).toEqual([]);
    expect(capabilityDescriptors(row,'template_scan')).toHaveLength(1);
  });
  it('does not mount fake legacy media/mesh/tool contributions even for a malformed p5 backend fixture',async()=>{
    kernel=new FrontendKernel();
    const id=selection.id;
    const row:ExtensionRecord={enabled:true,active:true,
      manifest:{schemaVersion:1,id,name:'Invalid mixed p5',version:'1.0.0',
        worker:{entry:'bin/worker.exe',protocolVersion:5},capabilities:[
          {kind:'template_scan',id:selection.capabilityId,extensions:['tdraw']},
          {kind:'thumbnail',extensions:['tdraw']},
          {kind:'preview',previewMode:'mesh',extensions:['tdraw']},
          {kind:'tool',id:'bad_tool',extensions:['tdraw']},
          {kind:'inspector',id:'bad_inspector',extensions:['tdraw']},
        ]}
    };
    kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_LIST,()=>({extensions:[row]}));
    kernel.registerPlugin(featureExtensionHost);
    await kernel.boot({loadConfig:false});
    await waitFor(()=>expect(kernel?.ctx.extensionHost?.getSnapshot().loaded).toBe(true));
    expect(templateScannerOptions([row])).toEqual([]);
    expect(kernel.ctx.assetMedia.thumbnailProviderKey('tdraw')).toBe('');
    expect(kernel.ctx.assetMedia.resolveFilePreview('tdraw')).toBeNull();
    expect(kernel.ctx.assetMedia.resolveInteractiveFilePreview('tdraw')).toBeNull();
    expect(kernel.ui.getSnapshot().fileTools.some(t=>t.id.startsWith(id+':'))).toBe(false);
  });
});
