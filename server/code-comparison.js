import { randomUUID, createHash } from 'node:crypto';
import { assertNotFrozen } from './maintenance-mode.js';
import { releaseUserFromDesk } from '../src/sync-core.js';

const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const CODES=/^\d{8}$/;
const validId=s=>typeof s==='string'&&!!s&&s.length<=180&&!s.includes('/');
const manual=u=>u.formGateEnabled===false||u.registrationFormStatus==='manual_review'||Number(u.adminManualActivatedAt||0)>0;
// Only privileged accounts are protected. Manual/form-verified students are
// eligible if absent from the full imported list, even with an active session.
export function protectionReason(u){
  if(['leader','admin'].includes(String(u.role||'').toLowerCase())||u.isAdmin===true||u.isLeader===true)return 'Yetkili hesap';
  return '';
}
function activeSession(u,id,desks){
  const links=desks.flatMap(d=>[
    ...(d.occupant===id?[{deskId:String(d.id),role:'Masa',session:d.sessionStartTime||null}]:[]),
    ...(d.guestOccupant===id?[{deskId:String(d.id),role:'Misafir',session:d.guestSessionStartTime||null}]:[]),
    ...(d.pendingOccupant===id?[{deskId:String(d.id),role:'Rezervasyon',session:d.pendingDeskDeadline||null}]:[])
  ]).sort((a,b)=>a.deskId.localeCompare(b.deskId)||a.role.localeCompare(b.role));
  if(!links.length&&!u.activeDeskId&&!u.pendingDeskId)return null;
  const details=links.map(l=>l.role+' '+l.deskId);
  if(u.activeDeskId&&!links.some(l=>l.role!=='Rezervasyon'&&l.deskId===String(u.activeDeskId)))details.push('Hesapta masa '+u.activeDeskId+' bağlantısı');
  if(u.pendingDeskId&&!links.some(l=>l.role==='Rezervasyon'&&l.deskId===String(u.pendingDeskId)))details.push('Hesapta rezervasyon '+u.pendingDeskId+' bağlantısı');
  const key=createHash('sha256').update(JSON.stringify([u.activeDeskId||null,u.activeDeskRole||null,u.pendingDeskId||null,u.pendingDeskDeadline||null,links])).digest('hex');
  return {details,key};
}
function accountWarnings(u,code,at){
  return [
    ...(manual(u)?['Manuel eklenen/etkinleştirilen hesap']:[]),
    ...(u.registrationFormStatus==='verified'||u.formSubmissionId||Number(u.formVerifiedAt||0)>0?['Sunucuda form doğrulaması var; listenin güncelliğini kontrol edin']:[]),
    ...(u.formGateEnabled!==true&&!manual(u)?['Eski kayıt; kaynağı belirsiz']:[]),
    ...(Number(u.createdAt||0)>at-30*60000?['Yeni kayıt (ilk 30 dakika)']:[]),
    ...(Number(u.lastActiveTime||0)>at-30*60000?['Yakın zamanda işlem yapan hesap']:[]),
    ...(!CODES.test(code)?['Geçersiz/eksik GM kodu']:[])
  ];
}
// Preserve the original document in the private backup. A downloadable
// recovery copy must not re-claim a desk or revive an expired break.
function recoveryUser(user){
  const next={...user,activeDeskId:null,activeDeskRole:null,pendingDeskId:null,pendingDeskDeadline:null,adminDeskOverrideDeskId:null,adminDeskOverrideSessionStart:null};
  if(next.lastBreakSession?.status==='active')next.lastBreakSession={...next.lastBreakSession,status:'cancelled'};
  return next;
}
function promoteGuest(desk,next,guest,at){
  const uid=desk.guestOccupant, guestBreak=guest.lastBreakSession;
  const breaking=Number(desk.guestBreakEndTime||0)>0;
  const reported=Boolean(desk.guestReported);
  // Close only the deleted owner's session; keep the guest's original
  // session, break and report deadlines, QR, and any independent reservation.
  return {...releaseUserFromDesk(next,uid),occupant:uid,
    status:reported?'reported':breaking?'on_break':desk.status==='disabled'?'disabled':'occupied',
    ownerDeviceId:guest.deviceId||null,sessionStartTime:desk.guestSessionStartTime||at,
    breakEndTime:breaking?desk.guestBreakEndTime:null,
    breakSessionId:breaking?guestBreak?.id||null:null,
    breakStartedAt:breaking?guestBreak?.startedAt||desk.guestSessionStartTime||null:null,
    breakType:breaking?guestBreak?.type||null:null,breakOwnerId:breaking?uid:null,
    breakDurationMinutes:breaking?Math.max(0,Math.ceil((Number(desk.guestBreakEndTime)-Number(guestBreak?.startedAt||desk.guestSessionStartTime||at))/60000)):null,
    reportEndTime:reported?desk.guestReportEndTime||null:null,
    reportIssuedAt:reported?desk.guestReportIssuedAt||null:null,
    reportVerifiedAt:reported?desk.guestReportVerifiedAt||null:null,reportReviewId:null,
    pendingOccupant:next.pendingOccupant??null,pendingDeskRole:next.pendingDeskRole??null,
    pendingDeskDeadline:next.pendingDeskDeadline??null,pendingDeviceId:next.pendingDeviceId??null};
}
export function normalizeComparisonCodes(values){
  if(!Array.isArray(values)||!values.length||values.length>10000||values.some(c=>typeof c!=='string'||!CODES.test(c)))throw fail('Geçerli, boş olmayan bir GM Özel Kod listesi gerekli (8 hane, en fazla 10.000 satır).');
  return [...new Set(values)];
}
export function compareCodes(users,desks,codes,at=Date.now()){
  const set=new Set(codes),system=new Set(users.map(u=>String(u.specialCode||'')));
  const rows=users.map(u=>{
    const code=String(u.specialCode||''),matched=set.has(code);
    const active=activeSession(u,u.id,desks);
    return {id:u.id,name:String(u.name||'Öğrenci'),code,matched,manual:manual(u),protection:protectionReason(u),active:Boolean(active),activeDetails:active?.details||[],activeKey:active?.key||null,warnings:accountWarnings(u,code,at)};
  });
  const counts={total:rows.length,matched:rows.filter(r=>r.matched).length,missing:rows.filter(r=>!r.matched).length,manual:rows.filter(r=>r.manual).length,protected:rows.filter(r=>!r.matched&&!!r.protection).length,active:rows.filter(r=>!r.matched&&!r.protection&&r.active).length};
  const onlyForm=codes.filter(c=>!system.has(c));
  // An unrelated/wrong export that matches no accounts cannot authorize a destructive action.
  return {rows,counts,onlyForm,canApply:counts.matched>0&&rows.some(r=>!r.matched&&!r.protection)};
}
export async function previewCodeComparison(collection,input,actorId,now=Date.now){
  const codes=normalizeComparisonCodes(input.codes),at=now();
  const [users,deskRows]=await Promise.all([collection('sgmUsers').get(),collection('sgmDesks').get()]);
  const result=compareCodes(users.docs.map(s=>({...s.data(),id:s.id})),deskRows.docs.map(s=>({...s.data(),id:s.id})),codes,at);
  const id=randomUUID(),candidates=result.rows.filter(r=>!r.matched&&!r.protection).map(r=>({id:r.id,code:r.code,activeKey:r.activeKey}));
  if(result.rows.length>10000||candidates.length>5000||Buffer.byteLength(JSON.stringify({codes,candidates}),'utf8')>700000)throw fail('Liste çok büyük; güvenli karşılaştırma sınırı aşıldı.');
  await collection('sgmCodeComparisonRuns').doc(id).create({actorId,createdAt:at,expiresAt:at+20*60000,codes,candidates,canApply:result.canApply});
  return {...result,id,expiresAt:at+20*60000,duplicates:input.codes.length-codes.length};
}
export async function applyCodeComparison(collection,input,actorId,now=Date.now){
  const {runId,operation,ids,confirmation,activeConfirmation,activeConfirmedIds=[]}=input;
  if(!validId(runId)||!['delete','restrict'].includes(operation)||confirmation!=='TAM FORM LISTESI'||!Array.isArray(ids)||!ids.length||ids.length>50||ids.some(id=>!validId(id)))throw fail('Güncel karşılaştırma, tam liste onayı ve en çok 50 kullanıcı gerekli.');
  if(!Array.isArray(activeConfirmedIds)||activeConfirmedIds.length>50||activeConfirmedIds.some(id=>!ids.includes(id)))throw fail('Aktif oturum onayı seçilen hesaplarla eşleşmiyor.');
  const confirmed=new Set(activeConfirmation==='AKTIF OTURUMLARI ONAYLIYORUM'?activeConfirmedIds:[]);
  const selected=[...new Set(ids)],runRef=collection('sgmCodeComparisonRuns').doc(runId);
  return runRef.firestore.runTransaction(async tx=>{
    await assertNotFrozen(tx,collection);
    const at=now(),runSnap=await tx.get(runRef),run=runSnap.data();
    if(!runSnap.exists||run.actorId!==actorId||at>run.expiresAt||!run.canApply)throw fail('Karşılaştırma geçersiz veya süresi doldu. Yeniden karşılaştırın.',409);
    const candidates=new Map(run.candidates.map(x=>[x.id,x])),codes=new Set(run.codes);
    if(selected.some(id=>!candidates.has(id)))throw fail('Seçim karşılaştırmadaki güvenli hesap listesinde değil.',409);
    const deskRows=await tx.get(collection('sgmDesks')),desks=deskRows.docs.map(s=>({...s.data(),id:s.id}));
    if(new Set(deskRows.docs.map(s=>Number(s.id||s.data().id)).filter(n=>Number.isInteger(n)&&n>=1&&n<=35)).size!==35)throw fail('35 masa kaydı doğrulanamadı; güvenlik nedeniyle işlem yapılmadı.',409);
    // Read all affected documents (including backup and deletion markers) before writing.
    const records=await Promise.all(selected.map(async id=>{
      const uRef=collection('sgmUsers').doc(id),marker=collection('sgmDeletedUsers').doc(id),backup=collection('sgmCodeComparisonBackups').doc(runId+'-'+id);
      const [u,m,b]=await Promise.all([tx.get(uRef),tx.get(marker),tx.get(backup)]);
      return {id,uRef,marker,backup,u,m,b};
    }));
    const results=[],eligible=new Map();
    for(const record of records){
      const {id,u,m,b}=record,user=u.data();
      if(!u.exists||m.exists){results.push({id,ok:false,reason:'Hesap silinmiş veya bulunamadı.'});continue;}
      const code=String(user.specialCode||''),reason=protectionReason(user);
      if(code!==candidates.get(id).code||codes.has(code)||reason){results.push({id,ok:false,reason:reason||'GM kodu değişti veya artık eşleşiyor.'});continue;}
      const active=activeSession(user,id,desks);
      if(active&&(!confirmed.has(id)||active.key!==candidates.get(id).activeKey)){
        results.push({id,ok:false,confirmationRequired:true,reason:'Aktif masa/rezervasyon var veya değişti. Yeniden karşılaştırıp uyarıyı onaylayın.'});continue;
      }
      if(operation==='restrict'&&user.blocked){results.push({id,ok:false,reason:'Hesap zaten kısıtlı.'});continue;}
      if(operation==='delete'&&b.exists){results.push({id,ok:false,reason:'Bu karşılaştırmada zaten bir silme yedeği var.'});continue;}
      eligible.set(id,{...record,user,code,active});
    }
    // Read legacy guest documents before any write. A guest not selected for
    // deletion must never lose their own seat, break, report or reservation.
    const guests=new Map();
    if(operation==='delete'){
      for(const d of desks){
        if(!eligible.has(d.occupant)||!d.guestOccupant||d.guestOccupant===d.occupant)continue;
        const uid=d.guestOccupant;
        if(!validId(uid))continue;
        if(!guests.has(uid)){
          const ref=collection('sgmUsers').doc(uid);
          const [snap,deleted]=await Promise.all([tx.get(ref),tx.get(collection('sgmDeletedUsers').doc(uid))]);
          guests.set(uid,{ref,user:snap.exists&&!deleted.exists?snap.data():null});
        }
      }
      // An inconsistent shared desk is a real data-integrity conflict, not an
      // active-account protection. Avoid overwriting another student's seat.
      let changed=true;
      while(changed){
        changed=false;
        for(const d of desks){
          if(!eligible.has(d.occupant)||!d.guestOccupant||eligible.has(d.guestOccupant))continue;
          const guest=guests.get(d.guestOccupant)?.user;
          if(!guest||String(guest.activeDeskId)!==String(d.id)||guest.activeDeskRole!=='guest'||desks.filter(x=>x.guestOccupant===d.guestOccupant||x.occupant===d.guestOccupant).length!==1){
            eligible.delete(d.occupant);changed=true;
            results.push({id:d.occupant,ok:false,reason:'Paylaşılan masada tutarsız misafir bağlantısı var. Önce masa-hesap bağlantısını kontrol edin.'});
          }
        }
      }
      for(const snap of deskRows.docs){
        const desk=snap.data();
        const removing=[...new Set([desk.occupant,desk.pendingOccupant,desk.guestOccupant].filter(id=>eligible.has(id)))];
        if(!removing.length)continue;
        let next=desk;
        for(const id of removing)next=releaseUserFromDesk(next,id);
        if(eligible.has(desk.occupant)){
          next={...next,reportReviewId:null};
          if(desk.guestOccupant&&!eligible.has(desk.guestOccupant)){
            const guest=guests.get(desk.guestOccupant);
            next=promoteGuest(desk,next,guest.user,at);
            tx.update(guest.ref,{activeDeskRole:'owner'});
          }
        }
        tx.set(snap.ref,next);
      }
    }
    for(const {id,uRef,marker,backup,user,code,active} of eligible.values()){
      if(operation==='delete'){
        const original={...user,id};
        tx.create(backup,{runId,userId:id,actorId,createdAt:at,user:original,...(active?{recoveryUser:recoveryUser(original),endedSessions:active.details}:{})});
        tx.set(marker,{id,deletedAt:at,reason:'form_code_comparison',backupId:backup.id});
        tx.delete(uRef);
      }else tx.update(uRef,{blocked:true,restrictionReason:'GM Özel Kod form karşılaştırmasında bulunamadı'});
      const eid='form-compare-'+runId+'-'+id+'-'+operation;
      tx.set(collection('sgmAudit').doc(eid),{id:eid,time:at,type:operation==='delete'?'ADMIN_FORM_KAYIT_SIL':'ADMIN_FORM_KAYIT_KISIT',userId:id,userInfo:`${user.name||''} (GM: ${code})`,specialCode:code,actorId,actorRole:'admin',message:operation==='delete'?'Form karşılaştırması: kullanıcı yedeklenerek silindi.'+(active?' Onaylanan masa/rezervasyon bağlantısı sonlandırıldı: '+active.details.join(', '):''):'Form karşılaştırması: kullanıcı kısıtlandı.',runId});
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
  return {users:docs.docs.map(s=>s.data().recoveryUser||s.data().user),runId:input.runId};
}
