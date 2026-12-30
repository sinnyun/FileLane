import {describe,it,expect} from 'vitest';
import {readWorkbook} from '../feature-project-scaffold/logic/readWorkbook';
import {previewRoster} from '../feature-project-scaffold/logic/rosterImport';
function makeStoredZip(parts:Record<string,string>){
  const local:Buffer[]=[],central:Buffer[]=[];let offset=0;
  for(const [name,text] of Object.entries(parts)){
    const n=Buffer.from(name),data=Buffer.from(text),header=Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);header.writeUInt16LE(20,4);header.writeUInt32LE(data.length,18);header.writeUInt32LE(data.length,22);header.writeUInt16LE(n.length,26);
    local.push(header,n,data);
    const dir=Buffer.alloc(46);dir.writeUInt32LE(0x02014b50);dir.writeUInt16LE(20,4);dir.writeUInt16LE(20,6);
    dir.writeUInt32LE(data.length,20);dir.writeUInt32LE(data.length,24);dir.writeUInt16LE(n.length,28);dir.writeUInt32LE(offset,42);
    central.push(dir,n);offset+=header.length+n.length+data.length;
  }
  const directory=Buffer.concat(central),eof=Buffer.alloc(22);eof.writeUInt32LE(0x06054b50);eof.writeUInt16LE(Object.keys(parts).length,8);
  eof.writeUInt16LE(Object.keys(parts).length,10);eof.writeUInt32LE(directory.length,12);eof.writeUInt32LE(offset,16);return Buffer.concat([...local,directory,eof]);
}
function file(name:string,bytes:Buffer|string):File{
  const data=typeof bytes==='string'?Buffer.from(bytes):bytes;
  return {name,size:data.length,arrayBuffer:async()=>new Uint8Array(data).buffer} as File;
}
function workbook(sheet:string,target='worksheets/sheet1.xml'){
  return makeStoredZip({
    'xl/workbook.xml':'<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet state="hidden" r:id="x"/><sheet r:id="r1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="r1" Target="'+target+'"/></Relationships>',
    'xl/sharedStrings.xml':'<sst><si><t>名称</t></si><si><r><t>含逗号, </t></r><r><t>和引号"</t></r></si></sst>',
    'xl/worksheets/sheet1.xml':'<worksheet><sheetData>'+sheet+'</sheetData></worksheet>',
  });
}
describe('local workbook import',()=>{
  it('reads cached values/shared rich strings/inline strings and preserves internal empty columns in TSV',async()=>{
    const rows='<row><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>主题</t></is></c><c r="C1" t="inlineStr"><is><t>序号</t></is></c></row><row><c r="A2" t="s"><v>1</v></c><c r="C2"><f>1+2</f><v>3</v></c></row>';
    const result=await readWorkbook(file('名单.xlsx',workbook(rows)));
    const slots=['主题','序号'].map(key=>({key,kind:'text' as const,label:key,layerName:'TPL_',pageIndex:1,defaultValue:''}));
    const parsed=previewRoster(result,slots,true);
    expect(parsed.issues).toEqual([]);expect(parsed.items[0]).toMatchObject({name:'含逗号, 和引号"',values:{序号:'3'}});
  });
  it('rejects bad archives, external/unsafe sheet targets, missing cached formulas',async()=>{
    await expect(readWorkbook(file('坏.xlsx','not zip'))).rejects.toThrow(/有效的 XLSX/);
    await expect(readWorkbook(file('危险.xlsx',workbook('<row/>','../bad.xml')))).rejects.toThrow(/定位/);
    await expect(readWorkbook(file('公式.xlsx',workbook('<row><c r="A1"><f>SUM()</f></c></row>')))).rejects.toThrow(/未保存计算结果/);
  });
  it('accepts CSV and Unicode TSV, rejects obsolete xls',async()=>{
    expect(await readWorkbook(file('名单.csv','姓名,单位\n张三,宣传部'))).toBe('姓名,单位\n张三,宣传部');
    const text='姓名\t单位\n张三\t宣传部';
    expect(await readWorkbook(file('名单.tsv',Buffer.concat([Buffer.from([0xff,0xfe]),Buffer.from(text,'utf16le')])))).toBe(text);
    await expect(readWorkbook(file('旧.xls','legacy'))).rejects.toThrow(/旧版 .xls/);
  });
});
