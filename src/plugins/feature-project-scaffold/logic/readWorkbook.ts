// Bounded XLSX/CSV import. OOXML is ZIP; only read workbook metadata, shared strings
// and first visible sheet. Formula cells use saved cached values and are never executed.
const FILE_LIMIT = 24 * 1024 * 1024;
const PART_LIMIT = 32 * 1024 * 1024;
const ROW_LIMIT = 201;
const COL_LIMIT = 128;
const decoder = new TextDecoder();

function parseXml(bytes: Uint8Array) {
  const text=decoder.decode(bytes);
  if(/<!DOCTYPE|<!ENTITY/i.test(text))throw Error('Excel XML 含不支持的实体声明。');
  const xml = new DOMParser().parseFromString(text, 'application/xml');
  if (xml.getElementsByTagName('parsererror').length) throw Error('Excel XML 内容损坏。');
  return xml;
}
const elements = (node:Document|Element,tag:string) => Array.from(node.getElementsByTagNameNS('*',tag));
const quote = (s:string) => '"'+s.replace(/"/g,'""')+'"';

async function readXlsx(bytes:Uint8Array) {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  let end=-1;
  for(let p=bytes.length-22;p>=Math.max(0,bytes.length-65557);p--){
    if(view.getUint32(p,true)===0x06054b50 && p+22+view.getUint16(p+20,true)===bytes.length){end=p;break;}
  }
  if(end<0)throw Error('不是有效的 XLSX，请重新另存为 .xlsx。');
  const count=view.getUint16(end+10,true), offset=view.getUint32(end+16,true), centralSize=view.getUint32(end+12,true);
  if(count>1024 || offset+centralSize>end || view.getUint16(end+4,true)!==0 || view.getUint16(end+6,true)!==0) throw Error('不支持分卷或超大 XLSX 文件。');
  type Entry={method:number;packed:number;size:number;local:number;flags:number};
  const entries=new Map<string,Entry>();
  let p=offset;
  for(let i=0;i<count;i++){
    if(p+46>end || view.getUint32(p,true)!==0x02014b50)throw Error('Excel 压缩目录损坏。');
    const nameLength=view.getUint16(p+28,true), extra=view.getUint16(p+30,true), comment=view.getUint16(p+32,true);
    if(p+46+nameLength+extra+comment>end)throw Error('Excel 压缩目录损坏。');
    const name=decoder.decode(bytes.subarray(p+46,p+46+nameLength));
    entries.set(name,{flags:view.getUint16(p+8,true),method:view.getUint16(p+10,true),packed:view.getUint32(p+20,true),size:view.getUint32(p+24,true),local:view.getUint32(p+42,true)});
    p+=46+nameLength+extra+comment;
  }
  const readPart=async(name:string,optional=false)=>{
    const e=entries.get(name);
    if(!e){if(optional)return undefined;throw Error('Excel 缺少必要内容：'+name);}
    if(e.size>PART_LIMIT || e.packed>FILE_LIMIT || (e.flags&1) || (e.method!==0 && e.method!==8) || e.local+30>offset ||
      view.getUint32(e.local,true)!==0x04034b50)throw Error('Excel 工作表过大、受密码保护或压缩格式不受支持。');
    const start=e.local+30+view.getUint16(e.local+26,true)+view.getUint16(e.local+28,true);
    if(start+e.packed>offset)throw Error('Excel 文件内容损坏。');
    const packed=bytes.subarray(start,start+e.packed);
    if(e.method===0){if(e.packed!==e.size)throw Error('Excel 内容长度不符。');return packed;}
    const reader=new Blob([packed.slice()]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const data=new Uint8Array(e.size);let n=0;
    try{
      for(;;){const {done,value}=await reader.read();if(done)break;
        if(n+value.length>data.length)throw Error('Excel 解压长度不符合声明，已停止。');
        data.set(value,n);n+=value.length;}
    }finally{await reader.cancel().catch(()=>{});}
    if(n!==data.length)throw Error('Excel 解压后的内容不完整。');
    return data;
  };
  const workbook=parseXml((await readPart('xl/workbook.xml'))!);
  const rels=parseXml((await readPart('xl/_rels/workbook.xml.rels'))!);
  const first=elements(workbook,'sheet').find(s=>!['hidden','veryHidden'].includes(s.getAttribute('state')??''));
  if(!first)throw Error('Excel 未包含可见工作表。');
  const id=first.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','id')??first.getAttribute('r:id');
  const rel=elements(rels,'Relationship').find(r=>r.getAttribute('Id')===id);
  const target=rel?.getAttribute('Target');
  if(!target || rel?.getAttribute('TargetMode')==='External' || target.includes('..') || !/^(?:\/?xl\/)?worksheets\/[^/]+\.xml$/i.test(target))
    throw Error('无法定位 Excel 首个可见工作表。');
  const sheetPath=target.replace(/^\//,'').startsWith('xl/')?target.replace(/^\//,''):'xl/'+target;
  const sharedPart=await readPart('xl/sharedStrings.xml',true);
  const shared=sharedPart?elements(parseXml(sharedPart),'si').map(node=>elements(node,'t').map(t=>t.textContent??'').join('')):[];
  const sheet=parseXml((await readPart(sheetPath))!);
  const rows:string[][]=[];
  let width=0;
  for(const row of elements(sheet,'row')){
    const cells:string[]=[];
    for(const c of elements(row,'c')){
      const address=c.getAttribute('r')??'', letters=/^([A-Z]+)[1-9]\d*$/i.exec(address)?.[1];
      let col=0;
      if(letters)for(const ch of letters.toUpperCase())col=col*26+ch.charCodeAt(0)-64;
      else col=cells.length+1;
      const type=c.getAttribute('t'), value=elements(c,'v')[0]?.textContent??'';
      let text=value;
      if(type==='s'){
        const index=Number(value);
        if(!Number.isInteger(index)||index<0||index>=shared.length)throw Error('Excel 引用损坏的共享文本。');
        text=shared[index]!;
      }else if(type==='inlineStr')text=elements(c,'t').map(n=>n.textContent??'').join('');
      else if(type==='e')throw Error('Excel 单元格 '+address+' 含错误，请修正后重试。');
      else if(type==='b')text=value==='1'?'true':'false';
      if(elements(c,'f').length && !value && type!=='inlineStr')throw Error('Excel 单元格 '+address+' 的公式未保存计算结果，请先在 Excel 保存。');
      if(text.trim()){
        if(!col || col>COL_LIMIT)throw Error('Excel 最多支持 '+COL_LIMIT+' 个有效列。');
        cells[col-1]=text;width=Math.max(width,col);
      }
    }
    if(cells.some(v=>v?.trim())){rows.push(cells);if(rows.length>ROW_LIMIT)throw Error('一次最多 200 条数据及一行表头。');}
  }
  if(!rows.length)throw Error('Excel 首个可见工作表没有数据。');
  return rows.map(row=>Array.from({length:width},(_,i)=>quote(row[i]??'')).join('\t')).join('\n');
}

export async function readWorkbook(file:File):Promise<string> {
  if(file.size>FILE_LIMIT)throw Error('表格文件超过 24 MB。');
  if(/\.xlsx$/i.test(file.name))return readXlsx(new Uint8Array(await file.arrayBuffer()));
  if(/\.(csv|tsv|txt)$/i.test(file.name)){
    const bytes=new Uint8Array(await file.arrayBuffer());
    if(bytes[0]===0xff && bytes[1]===0xfe)return new TextDecoder('utf-16le').decode(bytes);
    if(bytes[0]===0xfe && bytes[1]===0xff)return new TextDecoder('utf-16be').decode(bytes);
    try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
    catch{return new TextDecoder('gb18030').decode(bytes);}
  }
  throw Error('支持 .xlsx、.csv、.tsv；旧版 .xls 请另存为 XLSX 或复制粘贴。');
}
