import {expect,it} from 'vitest';
import {folderReferenceMarker} from './folderReferenceMarker';
import type {CanvasItem} from '@shared/domain';
const item=(path:string|null,metadata:CanvasItem['metadata']={}):Pick<CanvasItem,'kind'|'sourcePath'|'metadata'>=>({kind:'folder',sourcePath:path,metadata});
it('identifies actual external directories in legacy documents by absolute component boundary',()=>{
 expect(folderReferenceMarker(item('C:\\Work\\Project'),'c:/work/project/')).toBeNull();
 expect(folderReferenceMarker(item('c:/Work/Project/ref'),'C:\\Work\\Project')).toBeNull();
 expect(folderReferenceMarker(item('C:/Work/Project-old/refs'),'C:/Work/Project')).toBe('external');
 expect(folderReferenceMarker(item('D:/refs'),'C:/Work/Project')).toBe('external');
 expect(folderReferenceMarker(item('C:/inside'),'C:\\')).toBeNull();
 expect(folderReferenceMarker(item('\\\\server\\Share\\project\\sub'),'//SERVER/share/project')).toBeNull();
 expect(folderReferenceMarker(item('\\\\server\\Share2\\refs'),'//server/share')).toBe('external');
 expect(folderReferenceMarker(item('/project2'),'/project')).toBe('external');
 expect(folderReferenceMarker(item('/other'),'/')).toBeNull();
});
it('explicit browser links and genuine reference nodes retain identity regardless of later layout or path normalization',()=>{
 expect(folderReferenceMarker(item('C:/P/a',{externalFolderReference:true,isRef:true}),'C:/P')).toBe('external');
 expect(folderReferenceMarker(item('C:/P/b',{isRef:true}),'C:/P')).toBe('reference');
 expect(folderReferenceMarker(item('D:/Refs',{isRef:true}),'C:/P')).toBe('external');
 expect(folderReferenceMarker(item('C:/P/unknown',{isRef:true}),null)).toBe('reference');
 expect(folderReferenceMarker(item('C:/P/unknown',{externalFolderReference:true}),null)).toBe('external');
 expect(folderReferenceMarker(item('D:/Refs',{gridItemOrder:'[]'}),'C:/P')).toBe('external');
});
it('does not infer external links where the project has no known root or the path is relative/ambiguous',()=>{
 expect(folderReferenceMarker(item('D:/external'),null)).toBeNull();
 expect(folderReferenceMarker(item('..\\outside'),'C:/project')).toBeNull();
 expect(folderReferenceMarker(item('C:/project/../outside'),'C:/project')).toBeNull();
 expect(folderReferenceMarker(item('C:outside'),'C:/project')).toBeNull();
 expect(folderReferenceMarker(item(null),'C:/project')).toBeNull();
 expect(folderReferenceMarker({...item('D:/file.png',{isRef:true}),kind:'image'},'C:/project')).toBeNull();
});

