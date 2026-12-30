import type { TemplateSlotDescriptor } from '@shared/domain';
import type { ScaffoldRow } from '../types';

export const MAX_ROSTER_ROWS = 200;
type Field = { key: string; label: string; slot?: TemplateSlotDescriptor };
type Line = { cells: string[]; line: number };
type Issue = { line: number; message: string };
export interface RosterPreview {
  mapping: string[];
  headers: string[];
  destinations: (string|undefined)[];
  issues: Issue[];
  items: { name: string; values: ScaffoldRow['values']; width?: number; height?: number }[];
}

const nameField: Field = { key: ':file', label: '输出文件名' };
const sizeField: Field = { key: ':size', label: '画稿尺寸' };
const titleField: Field = { key: '主标题', label: '主标题' };
const ignoreField: Field = {key:':ignore',label:'忽略此列'};
const aliasSets = [
  ['姓名','名字','人物姓名','人物名称','人员姓名','嘉宾姓名','参会人姓名'],
  ['公司','人物公司','公司名称','单位','单位名称','所属单位','所属公司'],
  ['会议','会议名称','会议名','活动名称'],
  ['logo','标志','标识','品牌logo','公司logo','客户logo'],
];
const normalize = (s: string) => s.normalize('NFKC').trim().replace(/^\$/, '').toLowerCase();
const aliases = (s: string) => aliasSets.find(g => g.includes(normalize(s)));
const dimensions = /^\s*(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)\s*(?:mm)?\s*$/i;

// Detect Excel tabs outside quotes before considering ordinary/Chinese commas.
function delimiter(s: string): RegExp {
  let quoted = false;
  for (let i=0; i<s.length; ++i) {
    const c = s[i];
    if (c === '"') { if (quoted && s[i+1] === '"') ++i; else quoted = !quoted; }
    if (!quoted && c === '\t') return /\t/;
    if (!quoted && (c === '\r' || c === '\n')) break;
  }
  return /[,，]/;
}
function readTable(raw: string, perRecordDelimiter=false): { lines: Line[]; issues: Issue[] } {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines: Line[] = [], issues: Issue[] = [];
  let sep = delimiter(text.trimStart());
  let cells: string[] = [], cell = '', quoted = false, closed = false;
  let line = 1, start = 1;
  const endCell = () => { cells.push(cell.trim()); cell=''; closed=false; };
  const endRow = () => { endCell(); if (cells.some(Boolean)) lines.push({ cells, line:start }); cells=[]; };
  for (let i=0; i<text.length; ++i) {
    const c=text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i+1] === '"') { cell+='"'; ++i; }
        else { quoted=false; closed=true; }
      } else { cell+=c; if (c === '\n') ++line; }
    } else if (c === '\n') { endRow(); start=++line; if (perRecordDelimiter) sep=delimiter(text.slice(i+1)); }
    else if (sep.test(c)) endCell();
    else if (c === '"' && !cell.trim() && !closed) { cell=''; quoted=true; }
    else if (c === '"' || (closed && c.trim())) {
      issues.push({ line:start, message:'引号格式不正确；含分隔符的字段请用双引号包住。' }); return {lines,issues};
    } else cell+=c;
  }
  if (quoted) issues.push({line:start, message:'字段缺少结束双引号。'}); else endRow();
  return { lines, issues };
}

function resolveField(header: string, slots: readonly TemplateSlotDescriptor[]): Field | undefined {
  const key=normalize(header);
  const exact=slots.filter(s=>[s.key,s.label].some(v=>normalize(v) === key));
  const group=aliases(key);
  const matches=exact.length ? exact : group ? slots.filter(s=>[s.key,s.label].some(v=>group.includes(normalize(v)))) : [];
  if (matches.length === 1) return {key:matches[0]!.key, label:matches[0]!.label,slot:matches[0]};
  if (matches.length > 1) return undefined;
  if (['名称','物料名称','文件名','输出文件名'].includes(key)) return nameField;
  if (['画稿尺寸','尺寸'].includes(key)) return sizeField;
  return key==='主标题' ? titleField : undefined;
}

export const mappingOptions=(slots:readonly TemplateSlotDescriptor[]):Field[]=>[
  ...slots.filter(s=>s.kind!=='frame').map(s=>({key:s.key, label:s.label,slot:s})), nameField,sizeField,
  ...(slots.some(s=>s.key===titleField.key)?[]:[titleField]), ignoreField,
];
export interface RosterHints {header?:boolean; columns?: Record<number,string>}
export function previewRoster(raw: string, allSlots: readonly TemplateSlotDescriptor[], archive: boolean, hints:RosterHints={}): RosterPreview {
  let {lines,issues} = readTable(raw);
  // Older pasted material lists allowed CSV and TSV records in the same selection.
  if (!issues.length && dimensions.test(lines[0]?.cells[1]??'') && lines.some(r=>r.cells.length!==lines[0]?.cells.length)) ({lines,issues}=readTable(raw,true));
  const result: RosterPreview={mapping:[],headers:[],destinations:[],issues,items:[]};
  const first=lines[0]; if (!first || issues.length) return result;
  const slots=Array.from(new Map(allSlots.filter(s=>s.kind !== 'frame').map(s=>[s.kind+'\0'+s.key,s])).values());
  const mapped=first.cells.map(c=>resolveField(c,slots));
  let fields: (Field|undefined)[], records: Line[], heads: string[];
  if (hints.header || mapped.some(Boolean)) {
    const options=mappingOptions(slots);
    fields=mapped.map((field,i)=>hints.columns?.[i] ? options.find(o=>o.key===hints.columns![i]) : field);
    records=lines.slice(1); heads=first.cells; result.headers=heads; result.destinations=fields.map(f=>f?.key);
  } else {
    records=lines; heads=first.cells.map((_,i)=>'第 '+(i+1)+' 列');
    const name=resolveField('姓名',slots), company=resolveField('公司',slots);
    const text=slots.filter(s=>s.kind==='text');
    if (first.cells.length<=3 && dimensions.test(first.cells[1]??'')) fields=[nameField,sizeField,titleField].slice(0,first.cells.length);
    else if (archive && name && company && first.cells.length===2) fields=[name,company];
    else if (archive && first.cells.length===1 && (name || text.length===1)) fields=[name ?? {key:text[0]!.key,label:text[0]!.label,slot:text[0]}];
    else if (!archive && first.cells.length<=3) fields=[nameField,sizeField,titleField].slice(0,first.cells.length);
    else {
      issues.push({line:first.line, message:'不能确定列的含义。请在第一行填写模板字段名，再粘贴数据。'}); return result;
    }
  }
  result.mapping=fields.map((f,i)=>heads[i]+' → '+(f?.label??'未识别'));
  const seen=new Set<string>();
  fields.forEach((f,i)=>{
    if (!f) issues.push({line:first.line, message:'未识别或不唯一的列「'+heads[i]+'」，请改成模板字段名或移除该列。'});
    else if (f===ignoreField) return;
    else if (seen.has(f.key)) issues.push({line:first.line,message:'重复映射到「'+f.label+'」。'});
    else seen.add(f.key);
  });
  if (fields.every(f=>f===ignoreField)) issues.push({line:first.line,message:'至少保留一列。'});
  if (!records.length) issues.push({line:first.line,message:'表头下面还没有数据。'});
  if (records.length>MAX_ROSTER_ROWS) issues.push({line:records[MAX_ROSTER_ROWS]!.line,message:'每次最多 '+MAX_ROSTER_ROWS+' 行；未导入任何行。'});
  if (issues.length) return result;
  const personKey=resolveField('姓名',slots)?.key;
  for (const {cells,line} of records) {
    if (cells.length!==fields.length) { issues.push({line,message:'应有 '+fields.length+' 列，实际 '+cells.length+' 列。'}); continue; }
    const item: RosterPreview['items'][number]={name:'',values:{}};
    let invalid='';
    fields.forEach((field,i)=>{
      const f=field!, val=cells[i]!;
      if (f===ignoreField) return;
      if (!val) {
        if (f===nameField || (personKey && f.key===personKey)) invalid=f.label+'不能为空。';
        return; // blank shared fields inherit the prototype
      }
      if (f===sizeField) {
        const m=dimensions.exec(val);
        if (!m || !(Number(m[1])>0 && Number(m[2])>0)) invalid='尺寸应为正数，例如 210×297。';
        else { item.width=Number(m[1]); item.height=Number(m[2]); }
      } else if (f===nameField) item.name=val;
      else if (f.slot?.kind==='toggle') {
        if (/^(true|是|1|开)$/i.test(val)) item.values[f.key]=true;
        else if (/^(false|否|0|关)$/i.test(val)) item.values[f.key]=false;
        else invalid=f.label+' 应为「是」或「否」。';
      } else Object.defineProperty(item.values,f.key,{value:val,enumerable:true,configurable:true,writable:true});
    });
    if (invalid) { issues.push({line,message:invalid}); continue; }
    item.name ||= String((personKey && item.values[personKey]) || item.values['主标题'] ||
      fields.filter(f=>f?.slot?.kind==='text').map(f=>item.values[f!.key]).find(Boolean) || ('物料 '+(result.items.length+1)));
    if (!archive && !Object.hasOwn(item.values,'主标题')) item.values['主标题']=item.name;
    result.items.push(item);
  }
  return result;
}

export function materializeRoster(result:RosterPreview, source:ScaffoldRow):ScaffoldRow[] {
  if (result.issues.length) return [];
  return result.items.map(item=>({
    ...source, id:'row-'+crypto.randomUUID(), enabled:true, lastResult:undefined, outputName:item.name,
    widthMm:item.width ?? source.widthMm, heightMm:item.height ?? source.heightMm,
    values:{...source.values,...item.values},
  }));
}

export function canImpose(rows:readonly ScaffoldRow[], standalone=false) {
  const enabled=rows.filter(r=>r.enabled), first=enabled[0];
  return !!first?.groupName && !!first.templateId && enabled.every(r=>
    r.layout==='archive' && r.outputFormat==='tracedraw' && r.templateId===first.templateId &&
    r.groupName===first.groupName && (standalone || r.targetSubdir===first.targetSubdir));
}
