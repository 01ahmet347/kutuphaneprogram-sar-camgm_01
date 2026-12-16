// Separate public content; never writes student, desk or settings records.
import { dataCollection } from './firebase-admin.js';
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const DEFAULT_REGISTRATION_WARNING='Kayıt sırasında beyan ettiğiniz bilgiler kontrol edilecektir. Yapılan kontroller sonucunda eksik, hatalı veya gerçeğe aykırı bilgi tespit edilmesi durumunda hesabınıza kısıtlama uygulanacaktır.';
const MAX_PDF=2*1024*1024, CHUNK=600000;
const refFor=c=>c('sgmLibraryContent').doc('published');
const chunkFor=(c,i)=>c('sgmLibraryContent').doc(`pdf-${i}`);
export async function libraryContent(collection=dataCollection){
  const d=(await refFor(collection).get()).data()||{};
  return {registrationWarning:typeof d.registrationWarning==='string'&&d.registrationWarning.trim()?d.registrationWarning:DEFAULT_REGISTRATION_WARNING,guide:typeof d.guide==='string'?d.guide:'',hasPdf:Number(d.pdfChunks)>0,pdfName:d.pdfName||'',updatedAt:d.updatedAt||0};
}
export async function manageLibraryContent(action,input,collection=dataCollection){
  const ref=refFor(collection);
  if(action==='admin_content_guide'){
    if(typeof input.guide!=='string'||input.guide.length>20000)throw fail('Rehber en fazla 20.000 karakter olabilir.');
    await ref.set({guide:input.guide,updatedAt:Date.now()},{merge:true});
  }else if(action==='admin_content_warning'){
    if(typeof input.registrationWarning!=='string'||!input.registrationWarning.trim()||input.registrationWarning.length>1000)throw fail('Kayıt uyarısı 1–1000 karakter olmalıdır.');
    await ref.set({registrationWarning:input.registrationWarning.trim(),updatedAt:Date.now()},{merge:true});
  }else if(action==='admin_content_pdf'||action==='admin_content_delete'){
    let encoded='',name='';
    if(action==='admin_content_pdf'){
      if(typeof input.pdf!=='string'||input.pdf.length>Math.ceil(MAX_PDF/3)*4||!/^[A-Za-z0-9+/]+={0,2}$/.test(input.pdf))throw fail('PDF en fazla 2 MB olabilir.');
      const bytes=Buffer.from(input.pdf,'base64');
      if(bytes.length>MAX_PDF||bytes.subarray(0,5).toString()!=='%PDF-')throw fail('Geçerli bir PDF yükleyin.');
      encoded=bytes.toString('base64');name=String(input.name||'kutuphane-kurallari.pdf').slice(0,150);
    }
    await ref.firestore.runTransaction(async tx=>{
      const previous=(await tx.get(ref)).data()||{};
      const count=Math.ceil(encoded.length/CHUNK);
      for(let i=0;i<count;i++)tx.set(chunkFor(collection,i),{data:encoded.slice(i*CHUNK,(i+1)*CHUNK)});
      for(let i=count;i<Math.min(5,Number(previous.pdfChunks)||0);i++)tx.delete(chunkFor(collection,i));
      tx.set(ref,{pdfChunks:count,pdfName:name,updatedAt:Date.now()},{merge:true});
    });
  }else if(action!=='admin_content_get')throw fail('Geçersiz içerik işlemi.');
  return libraryContent(collection);
}
export async function readRulesPdf(collection=dataCollection){
  const ref=refFor(collection);
  return ref.firestore.runTransaction(async tx=>{
    const d=(await tx.get(ref)).data()||{};
    const count=Number(d.pdfChunks)||0;
    if(count<1||count>5)throw fail('PDF henüz yayınlanmadı.',404);
    const parts=await Promise.all(Array.from({length:count},(_,i)=>tx.get(chunkFor(collection,i))));
    if(parts.some(p=>!p.exists||typeof p.data().data!=='string'))throw fail('PDF şu anda okunamıyor.',503);
    return Buffer.from(parts.map(p=>p.data().data).join(''),'base64');
  });
}
