import {describe,it,expect} from 'vitest';
import type {PublicArchiveEntry,TemplateSlotDescriptor} from '@shared/domain';
import {previewRoster,materializeRoster,canImpose} from '../feature-project-scaffold/logic/rosterImport';
import {createEmptyScaffoldRow} from '../feature-project-scaffold/logic/tableModel';
import {switchRowTemplate} from '../feature-project-scaffold/logic/templateSwitch';

const slot=(key:string,kind:TemplateSlotDescriptor['kind']='text',layerName='TPL_a'):TemplateSlotDescriptor=>({key,kind,label:key,pageIndex:1,layerName,defaultValue:''});
const fields=[slot('人物姓名'),slot('人物公司'),slot('会议名称'),slot('Logo','image'),slot('人物姓名')];
const source=createEmptyScaffoldRow({templateId:'m',layout:'archive',outputFormat:'tracedraw',groupName:'TPL_a',
  widthMm:480,heightMm:270,values:{会议名称:'年度会议',Logo:'C:/图案/logo.png',人物姓名:'原名'}});
describe('custom template roster',()=>{
  it('maps aliases onto real keys, inherits meeting/Logo and exact native size, distinct ID per person',()=>{
    const proof=previewRoster('\uFEFF姓名\t公司\r\n甲\t一队\r\n乙\t二队',fields,true);
    expect(proof.issues).toEqual([]);expect(proof.mapping).toEqual(['姓名 → 人物姓名','公司 → 人物公司']);
    const out=materializeRoster(proof,source);
    expect(out.map(r=>[r.outputName,r.values['人物姓名'],r.values['人物公司'],r.values['会议名称'],r.values['Logo'],r.widthMm,r.heightMm])).toEqual([
      ['甲','甲','一队','年度会议','C:/图案/logo.png',480,270],['乙','乙','二队','年度会议','C:/图案/logo.png',480,270]]);
    expect(out[0]!.id).not.toEqual(out[1]!.id);expect(canImpose(out,true)).toBe(true);
    expect(materializeRoster(previewRoster('王一\t设计部\n王二\t会务组',fields,true),source).map(r=>r.outputName)).toEqual(['王一','王二']);
  });
  it('accepts quoted CSV, embedded commas/escaped quotes/newlines, actual variables and per-row overrides',()=>{
    const out=previewRoster('名字,公司,会议\n"吴,明","Acme ""East""","城市\n大会"\n李安,甲部,',fields,true);
    expect(out.issues).toEqual([]);
    const rows=materializeRoster(out,source);
    expect(rows[0]?.values).toMatchObject({人物姓名:'吴,明',人物公司:'Acme "East"',会议名称:'城市\n大会'});
    expect(rows[1]?.values['会议名称']).toBe('年度会议');
  });
  it('names are optional: resolves entirely novel template variables; user can map arbitrary source headers, ignore columns',()=>{
    const custom=[slot('星球编号'),slot('光谱')];
    const out=previewRoster('编号,自定义值,备注\nAX8,橙色,忽略',custom,true,{header:true,columns:{0:'星球编号',1:'光谱',2:':ignore'}});
    expect(out.issues).toEqual([]);expect(out.items[0]?.values).toEqual({星球编号:'AX8',光谱:'橙色'});
    expect(previewRoster('$星球编号,光谱\nA,红',custom,true).issues).toEqual([]);
  });
  it.each(['姓名,名字\n甲,乙','姓名,外来字段\n甲,A','姓名,公司\n甲,A\n乙','姓名,公司\n,A','姓名,公司\n"甲,A',
    '姓名,公司\n'+Array.from({length:201},(_,i)=>i+',A').join('\n')])('refuses the entire list without silently discarding bad data',raw=>{
    const result=previewRoster(raw,fields,true); expect(result.issues.length).toBeGreaterThan(0);
    expect(materializeRoster(result,source)).toEqual([]);
  });
  it('keeps backward-compatible legacy 3-column input',()=>{
    const out=previewRoster('入口,420x297,欢迎\n出口,300×200,再见',fields,true);
    expect(out.issues).toEqual([]);expect(out.items.map(r=>[r.name,r.width,r.height,r.values['主标题']])).toEqual([['入口',420,297,'欢迎'],['出口',300,200,'再见']]);
  });
  it('switching template retains only same-name and same-type values and restores hidden data on switching back',()=>{
    const entries=[{id:'m',templateSlots:[slot('公司'),slot('样式'),slot('Logo','image')]},
      {id:'n',templateSlots:[slot('公司','text','TPL_b'),slot('样式','color','TPL_b'),slot('分组','text','TPL_b')]}] as PublicArchiveEntry[];
    const before={...source,values:{公司:'初值',样式:'文字',Logo:'C:/L.png'}};
    const moved=switchRowTemplate(before,'n','TPL_b',entries);
    expect(moved.hidden.sort()).toEqual(['Logo','样式']);expect(moved.row.values).toEqual({公司:'初值'});
    moved.row.values['公司']='更新'; const back=switchRowTemplate(moved.row,'m','TPL_a',entries).row;
    expect(back.values).toEqual({公司:'更新',样式:'文字',Logo:'C:/L.png'});
  });
});
