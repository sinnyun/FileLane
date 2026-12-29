import type { FolderReferenceMarker as Marker } from '../../logic/folderReferenceMarker';
import './FolderReferenceMarker.css';

export function FolderReferenceMarker({kind,path,confirmedPath,compact=false}:{
  kind:Marker;path:string|null;confirmedPath?:string;compact?:boolean;
}){
  const label=kind==='external'?'外联':'引用';
  const description=(kind==='external'?'外联文件夹引用':'项目文件夹引用')+' · '+(path??'来源路径不可用')+
    (confirmedPath&&confirmedPath!==path?'\n工作台保留路径：'+confirmedPath:'');
  return <span data-folder-reference-marker={kind} data-compact={compact||undefined}
    className="fl-folder-reference-marker" title={description} aria-label={description}>
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M8 12l4-4M8.8 6.6l2.1-2.1a3.6 3.6 0 115.1 5.1L13.6 12M6.4 8l-2.4 2.4a3.6 3.6 0 005.1 5.1l2.1-2.1"/>
    </svg><span>{label}</span>
  </span>;
}

