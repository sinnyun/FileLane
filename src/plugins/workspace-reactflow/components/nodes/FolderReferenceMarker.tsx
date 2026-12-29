import { LinkIcon } from '@shared/icons';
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
    <LinkIcon size={15} /><span>{label}</span>
  </span>;
}

