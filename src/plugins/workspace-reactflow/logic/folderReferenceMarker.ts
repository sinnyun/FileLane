import type { CanvasItem } from '@shared/domain';

export type FolderReferenceMarker = 'external' | 'reference';
interface AbsolutePath {key:string;style:'windows'|'posix'}
/** Only infer from a real, unambiguous absolute path. A textual path containing
 * a traversal segment or drive-relative name is not evidence of externality.
 * Windows comparison is case-insensitive and component-boundary aware. */
function absolutePath(path:string|null|undefined):AbsolutePath|null{
  if(!path)return null;
  let p=path.replaceAll('\\','/');
  if(/^\/\/\?\/UNC\//i.test(p))p='//'+p.slice(8);
  else if(/^\/\/\?\/[a-z]:\//i.test(p))p=p.slice(4);
  const windows=/^[a-z]:\//i.test(p)||/^\/\/[^/]+\/[^/]+(?:\/|$)/.test(p);
  if(!windows&&!p.startsWith('/'))return null;
  if(p.startsWith('//')&&!windows)return null;
  const parts=p.split('/').filter(Boolean);
  if(parts.some(part=>part==='.'||part==='..'))return null;
  const prefix=p.startsWith('//')?'//':p.startsWith('/')?'/':'';
  const key=prefix+parts.join('/');
  return {key:windows?key.toLowerCase():key,style:windows?'windows':'posix'};
}
export function folderReferenceMarker(item:Pick<CanvasItem,'kind'|'sourcePath'|'metadata'>,
   projectRoot:string|null|undefined):FolderReferenceMarker|null {
  if(item.kind!=='folder')return null;
  if(item.metadata.externalFolderReference===true)return 'external';
  const root=absolutePath(projectRoot), source=absolutePath(item.sourcePath);
  if(root&&source&&root.style===source.style){
    const prefix=root.key==='/'?'/':root.key+'/';
    if(source.key!==root.key&&!source.key.startsWith(prefix))return 'external';
  }
  return item.metadata.isRef===true?'reference':null;
}

