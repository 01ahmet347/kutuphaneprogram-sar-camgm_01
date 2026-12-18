import { randomUUID } from 'node:crypto';
import { assertNotFrozen } from './maintenance-mode.js';

const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const CODES=/^\d{8}$/;
const validId=s=>typeof s==='string'&&!!s&&s.length<=180&&!s.includes('/');
const manual=u=>u.formGateEnabled===false||u.registrationFormStatus==='manual_review'||Number(u.adminManualActivatedAt||0)>0;
const active=(u,id,desks)=>Boolean(u.activeDeskId||u.pendingDeskId||desks.some(d=>[d.occupant,d.pendingOccupant,d.guestOccupant].includes(id)));
export function protectionReason(u,id,desks,at){
  if(active(u,id,desks))return 'Aktif masa / rezervasyon';
  if(manual(u))return 'Manuel yönetici hesabı';
  if(u.registrationFormStatus==='verified'||u.formSubmissionId||Number(u.formVerifiedAt||0)>0)return 'Sunucuda form doğrulaması var';
  if(u.formGateEnabled!==true)return 'Eski kayıt; kaynağı belirsiz';
  if(Number(u.createdAt||0)>at-30*60000)return 'Yeni kayıt (ilk 30 dakika)';
  if(Number(u.lastActiveTime||0)>at-30*60000)return 'Yakın zamanda işlem yapan hesap';
  if(u.role==='leader'||u.role==='admin')return 'Yetkili hesap';
  return '';
}
export function normalizeComparisonCodes(values){
  if(!Array.isArray(values)||!values.length||values.length>10000||values.some(c=>typeof c!=='string'||!CODES.test(c)))throw fail('Geçerli, boş olmayan bir GM Özel Kod listesi gerekli (8 hane, en fazla 10.000 satır).');
  return [...new Set(values)];
}
export function compareCodes(users,desks,codes,at=Date.now()){
  const set=new Set(codes),system=new Set(users.map(u=>String(u.specialCode||'')));
  const rows=users.map(u=>{
    const code=String(u.specialCode||''),matched=set.has(code);
    return {id:u.id,name:String(u.name||'Öğrenci'),code,matched,manual:manual(u),protection:protectionReason(u,u.id,desks,at)||(!CODES.test(code)?'Geçersiz/eksik GM kodu':'')};
  });
  const counts={total:rows.length,matched:rows.filter(r=>r.matched).length,missing:rows.filter(r=>!r.matched).length,manual:rows.filter(r=>r.manual).length,protected:rows.filter(r=>!r.matched&&!!r.protection).length};
  const onlyForm=codes.filter(c=>!system.has(c));
  // An unrelated/wrong export that matches no accounts cannot authorize a destructive action.
  return {rows,counts,onlyForm,canApply:counts.matched>0&&rows.some(r=>!r.matched&&!r.protection)};
}
export async function previewCodeComparison(collection,input,actorId,now=Date.now){
  const codes=normalizeComparisonCodes(input.codes),at=now();
  const [users,deskRows]=await Promise.all([collection('sgmUsers').get(),collection('sgmDesks').get()]);
  const result=compareCodes(users.docs.map(s=>({...s.data(),id:s.id})),deskRows.docs.map(s=>s.data()),codes,at);
  const id=randomUUID(),candidates=result.rows.filter(r=>!r.matched&&!r.protection).map(r=>({id:r.id,code:r.code}));
  if(result.rows.length>10000||candidates.length>5000||Buffer.byteLength(JSON.stringify({codes,candidates}),'utf8')>700000)throw fail('Liste çok büyük; güvenli karşılaştırma sınırı aşıldı.');
  await collection('sgmCodeComparisonRuns').doc(id).create({actorId,createdAt:at,expiresAt:at+20*60000,codes,candidates,canApply:result.canApply});
  return {...result,id,expiresAt:at+20*60000,duplicates:input.codes.length-codes.length};
}
export async function applyCodeComparison(collection,input,actorId,now=Date.now){
  const {runId,operation,ids,confirmation}=input;
  if(!validId(runId)||!['delete','restrict'].includes(operation)||confirmation!=='TAM FORM LISTESI'||!Array.isArray(ids)||!ids.length||ids.length>50||ids.some(id=>!validId(id)))throw fail('Güncel karşılaştırma, tam liste onayı ve en çok 50 kullanıcı gerekli.');
  const selected=[...new Set(ids)],runRef=collection('sgmCodeComparisonRuns').doc(runId);
  return runRef.firestore.runTransaction(async tx=>{
    await assertNotFrozen(tx,collection);
    const at=now(),runSnap=await tx.get(runRef),run=runSnap.data();
    if(!runSnap.exists||run.actorId!==actorId||at>run.expiresAt||!run.canApply)throw fail('Karşılaştırma geçersiz veya süresi doldu. Yeniden karşılaştırın.',409);
    const candidates=new Map(run.candidates.map(x=>[x.id,x.code])),codes=new Set(run.codes);
    if(selected.some(id=>!candidates.has(id)))throw fail('Seçim karşılaştırmadaki güvenli hesap listesinde değil.',409);
    const deskRows=await tx.get(collection('sgmDesks')),desks=deskRows.docs.map(s=>s.data());
    if(new Set(deskRows.docs.map(s=>Number(s.id||s.data().id)).filter(n=>Number.isInteger(n)&&n>=1&&n<=35)).size!==35)throw fail('35 masa kaydı doğrulanamadı; güvenlik nedeniyle işlem yapılmadı.',409);
    // Read all affected documents (including backup and deletion markers) before writing.
    const records=await Promise.all(selected.map(async id=>{
      const uRef=collection('sgmUsers').doc(id),marker=collection('sgmDeletedUsers').doc(id),backup=collection('sgmCodeComparisonBackups').doc(runId+'-'+id);
      const [u,m,b]=await Promise.all([tx.get(uRef),tx.get(marker),tx.get(backup)]);
      return {id,uRef,marker,backup,u,m,b};
    }));
    const results=[];
    for(const {id,uRef,marker,backup,u,m,b} of records){
      const user=u.data();
      if(!u.exists||m.exists){results.push({id,ok:false,reason:'Hesap silinmiş veya bulunamadı.'});continue;}
      const code=String(user.specialCode||''),reason=protectionReason(user,id,desks,at);
      if(code!==candidates.get(id)||codes.has(code)||reason){results.push({id,ok:false,reason:reason||'GM kodu değişti veya artık eşleşiyor.'});continue;}
      if(operation==='restrict'&&user.blocked){results.push({id,ok:false,reason:'Hesap zaten kısıtlı.'});continue;}
      // The full original user document is committed atomically with deletion.
      // No desk, auth code, form submission, device lock or unrelated user is modified.
      if(operation==='delete'){
        if(b.exists){results.push({id,ok:false,reason:'Bu karşılaştırmada zaten bir silme yedeği var.'});continue;}
        tx.create(backup,{runId,userId:id,actorId,createdAt:at,user:{...user,id}});
        tx.set(marker,{id,deletedAt:at,reason:'form_code_comparison',backupId:backup.id});
        tx.delete(uRef);
      }else tx.update(uRef,{blocked:true,restrictionReason:'GM Özel Kod form karşılaştırmasında bulunamadı'});
      const eid='form-compare-'+runId+'-'+id+'-'+operation;
      tx.set(collection('sgmAudit').doc(eid),{id:eid,time:at,type:operation==='delete'?'ADMIN_FORM_KAYIT_SIL':'ADMIN_FORM_KAYIT_KISIT',userId:id,userInfo:`${user.name||''} (GM: ${code})`,specialCode:code,actorId,actorRole:'admin',message:operation==='delete'?'Form karşılaştırması: kullanıcı yedeklenerek silindi.':'Form karşılaştırması: kullanıcı kısıtlandı.',runId});
      results.push({id,ok:true});
    }
    if(operation==='delete'&&results.some(r=>r.ok))tx.update(runRef,{hasBackup:true,backupUpdatedAt:at,deletedCount:Number(run.deletedCount||0)+results.filter(r=>r.ok).length});
    return {results};
  });
}
export async function comparisonBackup(collection,input,actorId){
  if(!input.runId){
    const rows=await collection('sgmCodeComparisonRuns').where('hasBackup','==',true).limit(100).get();
    return {backups:rows.docs.map(s=>({id:s.id,time:s.data().backupUpdatedAt||0,count:s.data().deletedCount||0})).sort((a,b)=>b.time-a.time)};
  }
  if(!validId(input.runId))throw fail('Geçersiz yedek.');
  const run=await collection('sgmCodeComparisonRuns').doc(input.runId).get();
  if(!run.exists||!run.data().hasBackup)throw fail('Yedek bulunamadı.',404);
  const docs=await collection('sgmCodeComparisonBackups').where('runId','==',input.runId).get();
  return {users:docs.docs.map(s=>s.data().user),runId:input.runId};
}
