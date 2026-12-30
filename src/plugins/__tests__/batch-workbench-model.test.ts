import {describe,it,expect} from 'vitest';
import type {PublicArchiveEntry} from '@shared/domain';
import {createBatchDraft,changeCommon,effectiveValues,filenameIssue,importIntoDraft,sourceRow} from '../feature-project-scaffold/logic/batchWorkbenchModel';

const chosen={id:'a',group:'TPL_1'};
const basetpl={kind:'template',sourcePath:'D:/A.tdraw',title:'模板',category:'',tags:[],createdAt:'',updatedAt:''} as const;
const descriptor=(key:string,kind:'text'|'image'|'frame'='text',group='TPL_1')=>({key,kind,label:key,layerName:group,pageIndex:1,defaultValue:''});
const templates:PublicArchiveEntry[]=[{...basetpl,tags:[],id:'a',templateSlots:[descriptor('TPL_1','frame'),descriptor('Logo','image'),
  descriptor('会议名称'),descriptor('任意变量'),descriptor('任意变量')]},{...basetpl,tags:[],id:'b',templateSlots:[descriptor('TPL_2','frame','TPL_2'),
  descriptor('任意变量','text','TPL_2'),descriptor('奖项','text','TPL_2')]}];

describe('batch workspace model',()=>{
  it('deduces shared and row keys from slots, supports flipping scopes without losing the common value',()=>{
    const draft=createBatchDraft(chosen,templates);
    expect(draft.commonKeys).toEqual(['Logo','会议名称']);
    const row=draft.rows[0]!;
    row.values['任意变量']='第一项';
    const shared=changeCommon(draft,'任意变量',true);
    expect(effectiveValues(shared,row)['任意变量']).toBe('第一项');
    const perRow=changeCommon({...shared,commonValues:{...shared.commonValues,任意变量:'新值'}},'任意变量',false);
    expect(perRow.commonKeys).not.toContain('任意变量');expect(perRow.rows[0]?.values['任意变量']).toBe('新值');
  });
  it('automatically decommonizes a field when imported records genuinely differ without losing other shared defaults',()=>{
    let d=createBatchDraft(chosen,templates);
    d={...d,commonValues:{Logo:'D:/logo.png',会议名称:'共用会议'}};
    const incoming=['A','B'].map((v,i)=>sourceRow(chosen,{任意变量:String(i),会议名称:v}));
    const result=importIntoDraft(d,incoming);
    expect(result.rows).toHaveLength(2);expect(result.commonKeys).toEqual(['Logo']);
    expect(result.rows.map(r=>effectiveValues(result,r))).toEqual([{任意变量:'0',Logo:'D:/logo.png',会议名称:'A'},{任意变量:'1',Logo:'D:/logo.png',会议名称:'B'}]);
  });
  it('initializes an unrelated mother with only compatible properties and an independent file name',()=>{
    const d=createBatchDraft(chosen,templates);d.rows[0]!.values={任意变量:'可复用',会议名称:'只在此模板存在'};
    const next=createBatchDraft({id:'b',group:'TPL_2'},templates,d);
    expect(next.rows[0]?.values).toEqual({任意变量:'可复用'});
    expect(next.fileName).toBe('模板_拼版');
  });
  it.each(['','  ','A/B','A\\B','CON','NUL.tdraw','LPT1','A.', 'A .tdraw','*.tdraw'])('rejects invalid one-page filename %s',name=>expect(filenameIssue(name)).not.toBe(''));
  it.each(['嘉宾_名单','嘉宾_名单.tdraw','旧.新.tdraw'])('accepts %s',name=>expect(filenameIssue(name)).toBe(''));
});
