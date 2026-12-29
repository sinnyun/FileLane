import { describe,expect,it } from 'vitest';
import type { CanvasItem } from '@shared/domain';
import { applyGridOrder, chooseGridFile, emptyGridSelection,fileKey,readGridOrder,reorderGrid,transferPaths } from './folderGrid';
const mk=(path:string,extra:Partial<CanvasItem>={}):CanvasItem=>({
 id:path,sourcePath:path,title:path,kind:'file',metadata:{},archiveSource:null,mimeType:null,displayUrl:null,
 position:{x:0,y:0},size:{width:1,height:1},rotation:0,zIndex:1,parentGroupId:null,loadedLod:'lod0',...extra});
describe('文件夹网格',()=>{
 const order=['a','b','c','d','e'];
 it('普通点击单选，Ctrl 切换，Shift 从锚点连续选，Ctrl+Shift 叠加',()=>{
   let s=chooseGridFile(emptyGridSelection(),order,'b',false,false);
   s=chooseGridFile(s,order,'e',true,false);expect(s.keys).toEqual(['b','e']);
   s=chooseGridFile(s,order,'d',true,true);expect(new Set(s.keys)).toEqual(new Set(['b','d','e']));
   s=chooseGridFile(s,order,'c',false,true);expect(s.keys).toEqual(['c','d','e']);
   s=chooseGridFile(s,order,'d',true,false);expect(s.keys).toEqual(['c','e']);
   expect(chooseGridFile(s,['a','b'],'a',false,true).keys).toEqual(['a']);
 });
 it('内部移动保持所选相对顺序，保留未显示、分页与其他分栏项',()=>{
   const next=reorderGrid(order,['a','hidden','b','c'],['d','b'],'a');
   expect(next).toEqual(['b','hidden','d','a','c','e']);
   expect(applyGridOrder(order,k=>k,next!)).toEqual(['b','d','a','c','e']);
   expect(reorderGrid(order,[],['a'],'a')).toBeNull();
   expect(reorderGrid(order,[],['missing'],'a')).toBeNull();
   expect(readGridOrder('["a",1,"a"]')).toEqual(['a']);
 });
 it('同名文件按完整路径区分，大小写格式别名去重且不能传输到同目录',()=>{
   const a=mk('C:\\source\\图.jpg'),b=mk('c:/SOURCE/图.jpg');
   expect(fileKey(a)).toBe(fileKey(b));expect(transferPaths([a,b],'C:/source','D:/output')).toEqual([b.sourcePath]);
   expect(transferPaths([a],'C:/source','c:/SOURCE/')).toBeNull();
   expect(fileKey(mk('D:/src/图.jpg'))).not.toBe(fileKey(a));
 });
 it.each([mk('C:/source/child',{kind:'folder'}),mk('C:/source/z',{metadata:{diskMissing:true}}),
   mk('C:/source/z',{metadata:{locked:true}}),mk('relative'),mk('C:/source/z',{archiveSource:{archivePath:'C:/abc.zip',entryPath:'z'}}),
   mk('D:/other/z'),mk('C:/sourced/z')])('拒绝非当前源目录实际文件及混合集合 %#',bad=>{
    expect(transferPaths([mk('C:/source/good'),bad],'C:/source','C:/target')).toBeNull();
 });
});

