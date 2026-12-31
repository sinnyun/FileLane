import { act,cleanup,fireEvent,render,screen } from '@testing-library/react';
import { afterEach,expect,it,vi } from 'vitest';
import { AssetMediaService } from '../services/assetMedia.service';
import type { FileBrowserItem } from '../file-browser';
import { InteractiveFilePreviewAction } from './InteractiveFilePreviewAction';
afterEach(cleanup);
const file:FileBrowserItem={id:'f',path:'D:/demo.Model',name:'demo.Model',isDir:false,size:10,mtimeMs:9,ext:'Model',category:'other'};
it('generic eligibility derives from activated current registry, not path suffix whitelist',()=>{
  const media=new AssetMediaService();
  const open=vi.fn(),close=vi.fn();
  const view=render(<InteractiveFilePreviewAction media={media} item={file} onClose={close}/>);
  const query=()=>screen.queryByRole('menuitem',{name:'查看 3D 模型'});
  expect(query()).toBeNull();
  let unload!:()=>void;
  act(()=>{unload=media.registerFileMedia({id:'test.arbitrary',version:'1',thumbnailExtensions:[],previewExtensions:['model'],interactivePreviewExtensions:['model'],openInteractivePreview:open,preview:()=>null});});
  fireEvent.click(query()!);
  expect(open).toHaveBeenCalledWith({path:file.path,title:file.name,revision:9});expect(close).toHaveBeenCalledTimes(1);
  for(const item of [{...file,offline:true},{...file,isDir:true},{...file,path:'https://example.invalid/x.model'},{...file,path:'D:/demo.txt'},{...file,blob:new File(['x'],'x.model')}]) {
    view.rerender(<InteractiveFilePreviewAction media={media} item={item} onClose={close}/>);expect(query()).toBeNull();
  }
  view.rerender(<InteractiveFilePreviewAction media={media} item={{...file,previewRevision:'asset-rev'}} onClose={close}/>);
  fireEvent.click(query()!);expect(open).toHaveBeenLastCalledWith({path:file.path,title:file.name,revision:'asset-rev'});
  act(()=>unload());expect(query()).toBeNull();
});
it('respects existing provider precedence; no stale interactive action from shadowed or noninteractive provider',()=>{
  const media=new AssetMediaService();
  const old=media.registerFileMedia({id:'b-model',version:'1',thumbnailExtensions:[],previewExtensions:['model'],interactivePreviewExtensions:['model'],openInteractivePreview:vi.fn(),preview:()=>null});
  const first=media.registerFileMedia({id:'a-static',version:'1',thumbnailExtensions:[],previewExtensions:['model'],preview:()=>null});
  render(<InteractiveFilePreviewAction media={media} item={file} onClose={()=>{}}/>);
  expect(screen.queryByRole('menuitem',{name:'查看 3D 模型'})).toBeNull();
  act(()=>first());expect(screen.getByRole('menuitem',{name:'查看 3D 模型'})).toBeInTheDocument();
  act(()=>old());
});
