// Treat codes as text; never search arbitrary spreadsheet cells for 8-digit numbers.
const CODE=/^\d{8}$/;
const header=s=>String(s||'').trim().toLocaleLowerCase('tr').replace(/ı/g,'i').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]/g,'');
const isHeader=s=>/^(gmozelkod|gmkod|ozelkod)(u|unuz|unuzu)?(giriniz|girin|yaziniz|yazin|nedir)?$/.test(header(s));
export function extractCodeColumn(rows){
  const clean=rows.map(row=>row.map(cell=>String(cell??'').trim())).filter(row=>row.some(Boolean));
  if(!clean.length)throw Error('Dosya/listede kod bulunamadı.');
  let matches=[];
  for(let i=0;i<Math.min(15,clean.length);i++)for(let j=0;j<clean[i].length;j++)if(isHeader(clean[i][j]))matches.push({i,j});
  if(matches.length>1)throw Error('Birden fazla GM Özel Kod sütunu bulundu; tek sütun içeren liste yükleyin.');
  const picked=matches[0];
  if(!picked&&clean.some(row=>row.filter(Boolean).length!==1))throw Error('GM Özel Kod başlığı bulunamadı. Yalnızca kod sütununu yükleyin.');
  const values=(picked?clean.slice(picked.i+1).map(row=>row[picked.j]||''):clean.map(row=>row.find(Boolean))).filter(Boolean);
  if(!values.length||values.length>10000||values.some(c=>!CODE.test(c)))throw Error('Kodlar 8 haneli olmalı; hatalı satırları düzeltin (en fazla 10.000 kod).');
  // A missing GM cell in an otherwise populated response row may indicate an incomplete export.
  if(picked&&clean.slice(picked.i+1).some(row=>!row[picked.j]))throw Error('GM Özel Kod sütununda boş yanıt var. Eksik kodları kontrol edip yeniden yükleyin.');
  return values;
}
function parseDelimited(text,delimiter){
  const rows=[];let row=[],cell='',quoted=false;
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(c==='"'){if(quoted&&text[i+1]==='"'){cell+='"';i++;}else quoted=!quoted;}
    else if(!quoted&&c===delimiter){row.push(cell);cell='';}
    else if(!quoted&&(c==='\r'||c==='\n')){if(c==='\r'&&text[i+1]==='\n')i++;row.push(cell);rows.push(row);row=[];cell='';}
    else cell+=c;
  }
  if(quoted)throw Error('CSV tırnak biçimi hatalı.');
  row.push(cell);rows.push(row);return rows;
}
export function parseCodeText(text){
  text=String(text||'').replace(/^\uFEFF/,'').trim();
  if(!text||text.length>2000000)throw Error('Kod listesi boş veya çok büyük.');
  if(/^\d{8}(?:[\s,;]+\d{8})*$/.test(text))return extractCodeColumn(text.split(/[\s,;]+/).map(c=>[c]));
  const delimiters=['\t',';',','];
  const headerLine=text.split(/\r?\n/)[0];
  const delimiter=delimiters.find(d=>headerLine.includes(d))||'\t';
  return extractCodeColumn(parseDelimited(text,delimiter));
}
async function openXlsx(buffer){
  if(buffer.byteLength>10*1024*1024)throw Error('Excel dosyası en fazla 10 MB olabilir.');
  const view=new DataView(buffer),u16=i=>view.getUint16(i,true),u32=i=>view.getUint32(i,true);
  const bytes=new Uint8Array(buffer),decode=new TextDecoder(),files=new Map();
  let end=-1;
  for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--)if(u32(i)===0x06054b50){end=i;break;}
  if(end<0)throw Error('Geçerli .xlsx dosyası değil.');
  const entries=u16(end+10);if(entries>5000||u16(end+4)!==0||u16(end+6)!==0)throw Error('Excel arşivi desteklenmiyor.');
  let pos=u32(end+16);
  for(let i=0;i<entries;i++){
    if(pos+46>bytes.length||u32(pos)!==0x02014b50)throw Error('Excel arşivi bozuk.');
    const flags=u16(pos+8),method=u16(pos+10),size=u32(pos+20),plain=u32(pos+24),nameLen=u16(pos+28),extra=u16(pos+30),comment=u16(pos+32),offset=u32(pos+42);
    const name=decode.decode(bytes.slice(pos+46,pos+46+nameLen));
    if(flags&1)throw Error('Şifreli Excel dosyası desteklenmiyor.');
    files.set(name,{method,size,plain,offset});pos+=46+nameLen+extra+comment;
  }
  let inflated=0;
  return {names:[...files.keys()],read:async name=>{
    const f=files.get(name);if(!f)return '';
    if(f.plain>12*1024*1024||inflated+f.plain>24*1024*1024||f.offset+30>bytes.length||u32(f.offset)!==0x04034b50)throw Error('Excel dosyası çok büyük veya bozuk.');
    const start=f.offset+30+u16(f.offset+26)+u16(f.offset+28);
    if(start+f.size>bytes.length)throw Error('Excel arşivi eksik.');
    const zipped=bytes.slice(start,start+f.size);let raw;
    if(f.method===0)raw=zipped;
    else if(f.method===8&&typeof DecompressionStream!=='undefined'){
      const reader=new Blob([zipped]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
      const chunks=[];let length=0;
      while(true){const {done,value}=await reader.read();if(done)break;length+=value.byteLength;if(length>f.plain||length>12*1024*1024){await reader.cancel();throw Error('Excel arşivi güvenlik sınırını aşıyor.');}chunks.push(value);}
      raw=new Uint8Array(length);let off=0;for(const chunk of chunks){raw.set(chunk,off);off+=chunk.length;}
    }else throw Error('Bu tarayıcı Excel açamıyor; CSV olarak kaydedip yükleyin.');
    if(raw.byteLength!==f.plain)throw Error('Excel arşivi bozuk.');
    inflated+=raw.byteLength;return decode.decode(raw);
  }};
}
const parseXml=text=>{
  const doc=new DOMParser().parseFromString(text,'application/xml');
  if(doc.getElementsByTagName('parsererror').length)throw Error('Excel XML okunamadı.');
  return doc;
};
export async function parseCodeFile(file){
  if(!file||file.size>10*1024*1024)throw Error('En fazla 10 MB boyutunda bir dosya seçin.');
  if(/\.(csv|txt|tsv)$/i.test(file.name))return parseCodeText(await file.text());
  if(!/\.xlsx$/i.test(file.name))throw Error('Excel .xlsx veya CSV dosyası seçin. Eski .xls dosyasını .xlsx olarak kaydedin.');
  const zip=await openXlsx(await file.arrayBuffer());
  const sharedText=await zip.read('xl/sharedStrings.xml');
  const shared=sharedText?Array.from(parseXml(sharedText).getElementsByTagName('si'),si=>Array.from(si.getElementsByTagName('t'),t=>t.textContent).join('')):[];
  const sheets=zip.names.filter(n=>/^xl\/worksheets\/sheet\d+\.xml$/.test(n));
  if(!sheets.length||sheets.length>20)throw Error('Excel çalışma sayfası bulunamadı veya çok fazla sayfa var.');
  let result=null,errors=[];
  for(const name of sheets){
    const doc=parseXml(await zip.read(name));
    const rows=Array.from(doc.getElementsByTagName('row'),r=>{
      const row=[];
      for(const c of Array.from(r.getElementsByTagName('c'))){
        const letters=/^[A-Z]+/.exec(c.getAttribute('r')||'')?.[0]||'A';
        let n=0;for(const x of letters)n=n*26+x.charCodeAt(0)-64;
        if(n>500)throw Error('Excel sütun sayısı güvenlik sınırını aşıyor.');
        const type=c.getAttribute('t'),v=c.getElementsByTagName('v')[0]?.textContent||'';
        row[n-1]=type==='s'?shared[Number(v)]||'':type==='inlineStr'?Array.from(c.getElementsByTagName('t'),t=>t.textContent).join(''):v;
      }
      return Array.from(row,x=>x||'');
    });
    if(!rows.some(row=>row.some(Boolean)))continue;
    let values;try{values=extractCodeColumn(rows);}catch(e){if(rows.slice(0,15).some(row=>row.some(isHeader)))throw e;errors.push(e.message);continue;}
    if(result)throw Error('Birden fazla sayfada GM kodu bulundu; tek sayfalık dosya yükleyin.');
    result=values;
  }
  if(!result)throw Error(errors[0]||'Excel dosyasında GM Özel Kod bulunamadı.');
  return result;
}
