import type { PublicArchiveEntry } from '@shared/domain';
import { collectDynamicSlots } from './tableModel';
import type { ScaffoldRow } from '../types';

export function switchRowTemplate(row: ScaffoldRow, templateId:string, groupName:string, templates:readonly PublicArchiveEntry[]) {
  const snapshotKey=(id:string,group:string)=>JSON.stringify([id,group]);
  const drafts={...row.templateValueDrafts,[snapshotKey(row.templateId,row.groupName)]:{...row.values}};
  const next:ScaffoldRow={...row,outputFormat:'tracedraw',layout:'archive',templateId,groupName,templateValueDrafts:drafts,
    values:{...(drafts[snapshotKey(templateId,groupName)]??{})},lastResult:undefined};
  const before=collectDynamicSlots([row],templates), after=collectDynamicSlots([next],templates);
  const matching=new Set(after.filter(s=>before.some(old=>old.key===s.key && old.kind===s.kind)).map(s=>s.key));
  for (const key of matching) if (Object.hasOwn(row.values,key)) next.values[key]=row.values[key]!;
  const hidden=before.filter(s=>!matching.has(s.key) && row.values[s.key]!=null && row.values[s.key]!=='').map(s=>s.label);
  return {row:next,hidden};
}
