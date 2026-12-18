import { activeReportEntries, addReportEntry } from '../src/report-tracking.js';
import { violationPolicyPatch, reportDeskWaitPatch } from '../src/restriction-policy.js';
import { releaseUserFromDesk } from '../src/sync-core.js';
import { istanbulDayKey } from '../src/break-policy.js';
import { lastConfiguredClosingAt } from '../src/closing-visibility.js';
import { hasCurrentOwnerSession } from '../src/desk-day-safety.js';
import { outsideLibraryHours } from '../src/closing-schedule.js';
import { assertNotFrozen } from './maintenance-mode.js';

const exists = s => typeof s?.exists === 'function' ? s.exists() : s?.exists === true;
const data = s => exists(s) ? s.data() : null;
const fail = (message,status=409) => Object.assign(new Error(message),{status});
const validId = value => typeof value === 'string' && !!value && value.length <= 180 && !value.includes('/');
const TRACK='sgmReportTracking', REVIEW='sgmReportReviews';
const penaltyFields=['strikes','violationsResetDate','violationHistory','restrictedUntil','restrictionReason','lostDeskDate','lostDeskIds','reportDeskWaitUntil','deskReclaimDeskId','deskReclaimAllowedAt','deskReleasedAt'];
const snapshotFields = user => Object.fromEntries(penaltyFields.map(k=>[k,user[k] ?? null]));
const info = u => ({name:String(u?.name||'Öğrenci'),code:String(u?.specialCode||'')});
const cutoff = (at,settings,maintenance,user) => Math.max(lastConfiguredClosingAt(at,settings.closeTime||'22:00'),Number(maintenance?.startedAt||0),Number(user?.restrictionClearedAt||0));
const notify = (tx,ref,id,userId,at,reason,kind) => {
  tx.set(ref('sgmViolationNotices',id),{id,userId,time:at,type:'IHBAR_TAKIP_BILDIRIMI',reason,message:reason,kind});
  tx.set(ref('sgmBreakPushOutbox',id),{eventId:id,userId,deskId:0,releasedAt:at,status:'pending',attempts:0,leaseUntil:0,nextAttemptAt:at,customTitle:'İhbar bilgilendirmesi',customBody:reason});
};

// All reads must happen before the calling transaction starts writing.
export async function prepareTrackedReport({tx,ref,event,desk,target,reporter,settings,at,supportsImmediate=true}) {
  const targetId=event.userId;
  const [track,config,m] = await Promise.all([tx.get(ref(TRACK,targetId)),tx.get(ref('sgmConfig','settings')),tx.get(ref('sgmConfig','maintenance'))]);
  const effective=data(config)||settings;
  if(outsideLibraryHours(at,effective.openTime||'07:00',effective.closeTime||'22:00'))throw fail('Kütüphane şu anda kapalı.');
  if(!hasCurrentOwnerSession(desk,at,effective.closeTime||'22:00',effective.openTime||'07:00'))throw fail('Masa durumu değişti veya oturum tarihi doğrulanamadı.');
  const plan=addReportEntry(data(track),{id:event.id,kind:'received',at,settings:effective,cutoff:cutoff(at,effective,data(m),target)});
  if(plan.repeated&&!supportsImmediate)throw fail('Bu ekran eski sürümde. İkinci ihbar henüz uygulanmadı. Çıkış yapmadan, uygun zamanda sayfayı yenileyip tekrar deneyin.');
  const predecessor=plan.triggerIds.length===1?data(await tx.get(ref(REVIEW,plan.triggerIds[0]))):null;
  let release=null;
  if(plan.repeated)release=await preparePenalty({tx,ref,userId:targetId,user:target,desk,settings:effective,at});
  const review={id:event.id,time:at,deskId:Number(event.deskId),targetId,reporterId:reporter?.id||null,
    reporterRole:reporter?'student':'admin',target:info(target),reporter:reporter?info(reporter):{name:'Yönetici',code:''},status:'pending',version:1,
    sessionStartTime:Number(desk.sessionStartTime||0),entry:plan.entry,triggerIds:plan.triggerIds,immediate:plan.repeated,penalty:release?.penalty||null};
  return {plan,review,release,predecessor};
}

export async function preparePenalty({tx,ref,userId,user,desk,settings,at}) {
  const deskId=Number(desk?.id||user.activeDeskId||0);
  const hasDesk=Boolean(desk && (desk.occupant===userId || desk.guestOccupant===userId) && Number(user.activeDeskId)===deskId);
  const pendingId=Number(user.pendingDeskId||0);
  const pending = pendingId && pendingId!==deskId ? data(await tx.get(ref('sgmDesks',pendingId))) : null;
  // Preserve an unrelated legacy guest rather than remove their existing session.
  const guestId=hasDesk && desk.occupant===userId && desk.guestOccupant && desk.guestOccupant!==userId ? desk.guestOccupant : null;
  const guest=guestId ? data(await tx.get(ref('sgmUsers',guestId))) : null;
  const activityId=hasDesk && desk.occupant===userId && desk.activityId && String(desk.breakSessionId||'').startsWith('activity-') ? String(desk.breakSessionId).slice(9) : null;
  const activity=activityId ? data(await tx.get(ref('sgmActivityApplications',activityId))) : null;
  const day=istanbulDayKey(at);
  const userPatch={
    ...(hasDesk ? {activeDeskId:null,activeDeskRole:null,adminDeskOverrideDeskId:null,adminDeskOverrideSessionStart:null,
      deskReleasedAt:at,deskReclaimDeskId:deskId,deskReclaimAllowedAt:Math.max(at+1800000,Number(user.deskReclaimAllowedAt||0))}:{}),
    ...(pendingId ? {pendingDeskId:null,pendingDeskDeadline:null}:{}),
    strikes:(user.violationsResetDate===day?Number(user.strikes||0):0)+1,violationsResetDate:day,
    ...violationPolicyPatch(user,hasDesk?deskId:0,at,()=>day),
    ...reportDeskWaitPatch(user,at,settings)
  };
  if(!hasDesk){delete userPatch.lostDeskDate;delete userPatch.lostDeskIds;}
  if(hasDesk && user.lastBreakSession?.status==='active' && Number(user.lastBreakSession.deskId)===deskId)userPatch.lastBreakSession={...user.lastBreakSession,status:'auto_expired',autoExpiredAt:at};
  const nextUser={...user,...userPatch};
  let nextDesk=hasDesk?releaseUserFromDesk(desk,userId):null;
  if(nextDesk && guest && Number(guest.activeDeskId)===deskId){
    const ongoing=Number(desk.guestBreakEndTime||0)>at;
    const b=guest.lastBreakSession||{};
    nextDesk={...nextDesk,occupant:guestId,ownerDeviceId:guest.deviceId||null,sessionStartTime:desk.guestSessionStartTime||at,status:ongoing?'on_break':'occupied',
      breakEndTime:ongoing?desk.guestBreakEndTime:null,breakSessionId:ongoing?b.id||null:null,breakStartedAt:ongoing?b.startedAt||desk.guestSessionStartTime||at:null,
      breakType:ongoing?b.type||null:null,breakOwnerId:ongoing?guestId:null,breakDurationMinutes:ongoing?Math.max(0,Math.ceil((Number(desk.guestBreakEndTime)-Number(b.startedAt||desk.guestSessionStartTime||at))/60000)):null,
      guestOccupant:null,guestSessionStartTime:null,guestBreakEndTime:null,guestReported:false,guestReportEndTime:null,guestReportIssuedAt:null,guestReportVerifiedAt:null};
  }
  return {userId,deskId,hasDesk,nextDesk,nextUser,userPatch,pendingId,pending,guestId,guest,activityId,activity,penalty:{userId,before:snapshotFields(user),after:snapshotFields(nextUser),at}};
}
export function applyPenalty({tx,ref,release,id,at,reason}) {
  const {userId,deskId,nextDesk,userPatch,pending,pendingId,guestId,guest,activityId,activity}=release;
  tx.update(ref('sgmUsers',userId),userPatch);
  if(nextDesk)tx.set(ref('sgmDesks',deskId),nextDesk);
  if(pending && pending.pendingOccupant===userId)tx.set(ref('sgmDesks',pendingId),releaseUserFromDesk(pending,userId));
  if(nextDesk && guestId && guest && nextDesk.occupant===guestId)tx.update(ref('sgmUsers',guestId),{activeDeskRole:'owner'});
  if(activityId && activity?.userId===userId)tx.set(ref('sgmActivityApplications',activityId),{releasedAt:at,outcome:'report_released'},{merge:true});
  const audit={id,time:at,type:'IHLAL_IHBAR_TAKIP',message:reason,deskId:deskId||null,userId,actorId:'SYSTEM',actorRole:'system'};
  tx.set(ref('sgmAudit',id),audit);tx.set(ref('sgmViolations','VIOL-'+id),{...audit,id:'VIOL-'+id,sourceLogId:id});
  notify(tx,ref,id,userId,at,reason,'penalty');
}
export function writeTrackedReport({tx,ref,prepared,event,at}) {
  const {review,plan,release,predecessor}=prepared;
  tx.set(ref(TRACK,review.targetId),{entries:plan.entries});
  if(release){
    const reason='Belirlenen takip süresi içerisinde ikinci ihbar aldığınız için masa kullanımınız sonlandırılmıştır.';
    applyPenalty({tx,ref,release,id:event.id+'-penalty',at,reason});
    event.immediate=true;event.notificationTitle='Masa kullanımınız sonlandırıldı';event.notificationBody=reason;event.message+=' · İkinci ihbar: masa doğrudan boşaltıldı.';
  }
  tx.create(ref(REVIEW,event.id),review);
  if(release&&predecessor)tx.update(ref(REVIEW,predecessor.id),{dependentReportIds:[...new Set([...(predecessor.dependentReportIds||[]),review.id])]});
}

// Save a timeout's own penalty snapshot so a later proven-false report can
// reverse just those fields if no unrelated later decision changed them.
export async function readLinkedReview(tx,ref,desk,uid) {
  if(!desk.reportReviewId)return null;
  const r=data(await tx.get(ref(REVIEW,desk.reportReviewId)));
  return r && r.targetId===uid && r.time===Number(desk.reportIssuedAt) && !['false','cancelled'].includes(r.status) ? r:null;
}
export function recordReportTimeout(tx,ref,review,before,after,at) {
  if(!review||!before||!after)return;
  tx.update(ref(REVIEW,review.id),{penalty:{userId:review.targetId,before:snapshotFields(before),after:snapshotFields(after),at}});
}
export async function cancelLinkedReport(tx,ref,desk,at) {
  const review=await readLinkedReview(tx,ref,desk,desk.occupant);
  if(!review)return;
  const track=data(await tx.get(ref(TRACK,review.targetId)));
  tx.set(ref(TRACK,review.targetId),{entries:activeReportEntries(track,at).filter(e=>e.id!==review.id)});
  tx.update(ref(REVIEW,review.id),{status:'cancelled',version:review.version+1,reviewedAt:at,reason:'Yetkili tarafından ihbar iptal edildi.'});
}

const equal=(a,b)=>JSON.stringify(a??null)===JSON.stringify(b??null);
function rollbackPatch(user,penalty) {
  if(!user||!penalty||!penaltyFields.every(k=>equal(user[k],penalty.after[k])))return null;
  // Null is a safe fallback for previously absent optional fields; never restore desk ownership.
  return {...penalty.before};
}
export async function listReportReviews(collection,input={}) {
  let q=collection(REVIEW).orderBy('time','desc');
  if(input.cursor){if(!validId(input.cursor))throw fail('Geçersiz sayfa.',400);const s=await collection(REVIEW).doc(input.cursor).get();if(s.exists)q=q.startAfter(s);}
  const [snap,config,m]=await Promise.all([q.limit(50).get(),collection('sgmConfig').doc('settings').get(),collection('sgmConfig').doc('maintenance').get()]);
  const at=Date.now(),baseline=cutoff(at,data(config)||{},data(m),null);
  const rows=await Promise.all(snap.docs.map(async s=>{
    const r=s.data(), [t,p]=await Promise.all([collection(TRACK).doc(r.targetId).get(),r.reporterId?collection(TRACK).doc(r.reporterId).get():Promise.resolve(null)]);
    const until=(s,id)=>activeReportEntries(data(s),at,baseline).find(e=>e.id===id)?.until||0;
    const {penalty,transferPenalty, ...safe}=r;
    return {...safe, targetUntil:until(t,r.id), reporterUntil:until(p,r.id)};
  }));
  return {rows,cursor:snap.docs.length===50?snap.docs.at(-1).id:null};
}

export async function reviewReport({collection,input,actor,now=Date.now}) {
  const {id,decision,version}=input;
  const reason=typeof input.reason==='string'?input.reason.trim():'';
  if(!validId(id)||!['valid','false','undo'].includes(decision)||!Number.isSafeInteger(version)||!reason||reason.length>300)throw fail('Geçerli işlem, güncel kayıt ve gerekçe gerekli.',400);
  const ref=(b,i)=>collection(b).doc(String(i));
  return ref(REVIEW,id).firestore.runTransaction(async tx=>{
    await assertNotFrozen(tx,collection);
    const at=now(),r=data(await tx.get(ref(REVIEW,id)));
    if(!r||r.version!==version)throw fail('İhbar başka bir yetkili tarafından güncellendi; listeyi yenileyin.');
    if(r.status==='cancelled'||(decision==='undo'?r.status==='pending':r.status!=='pending'))throw fail('Bu karar için önce mevcut değerlendirmeyi geri alın.');
    const [target,reporter,targetTrack,reporterTrack,config,maintenance,desk,targetDeleted,reporterDeleted]=await Promise.all([
      tx.get(ref('sgmUsers',r.targetId)),r.reporterId?tx.get(ref('sgmUsers',r.reporterId)):null,tx.get(ref(TRACK,r.targetId)),r.reporterId?tx.get(ref(TRACK,r.reporterId)):null,
      tx.get(ref('sgmConfig','settings')),tx.get(ref('sgmConfig','maintenance')),tx.get(ref('sgmDesks',r.deskId)),tx.get(ref('sgmDeletedUsers',r.targetId)),r.reporterId?tx.get(ref('sgmDeletedUsers',r.reporterId)):null]);
    const t=exists(targetDeleted)?null:data(target), p=exists(reporterDeleted)?null:data(reporter), cfg=data(config)||{}, m=data(maintenance)||{};
    const targetEntries=activeReportEntries(data(targetTrack),at,cutoff(at,cfg,m,t));
    const reporterEntries=activeReportEntries(data(reporterTrack),at,cutoff(at,cfg,m,p));
    let transfer=null,release=null,reversed=false,needsManual=false,transferPredecessor=null;
    const affectedId=decision==='false'?r.targetId:decision==='undo'&&r.status==='false'?r.reporterId:null;
    const dependentRows=affectedId?await Promise.all((r.dependentReportIds||[]).slice(0,25).map(x=>tx.get(ref(REVIEW,x)))):[];
    const reversalCandidates=dependentRows.map(data).filter(Boolean).flatMap(x=>{
      const candidates=[];
      if(x.targetId===affectedId&&x.triggerIds?.length===1&&x.triggerIds[0]===id&&x.penalty&&!x.penaltyReversed&&x.status!=='false')candidates.push({row:x,penalty:x.penalty,field:'penaltyReversed'});
      if(x.reporterId===affectedId&&x.transferTriggerIds?.length===1&&x.transferTriggerIds[0]===id&&x.transferPenalty&&!x.transferPenaltyReversed&&x.status==='false')candidates.push({row:x,penalty:x.transferPenalty,field:'transferPenaltyReversed'});
      return candidates;
    }).sort((a,b)=>b.penalty.at-a.penalty.at);
    // No retrospective ejection on undo; restore the original still-live tracking entry only.
    if(decision==='false' && p){
      transfer=addReportEntry({entries:reporterEntries},{id,kind:'false',at,settings:cfg,cutoff:cutoff(at,cfg,m,p)});
      if(transfer.repeated){
        if(transfer.triggerIds.length===1)transferPredecessor=data(await tx.get(ref(REVIEW,transfer.triggerIds[0])));
        const pd=p.activeDeskId?data(await tx.get(ref('sgmDesks',p.activeDeskId))):null;
        release=await preparePenalty({tx,ref,userId:r.reporterId,user:p,desk:pd,settings:cfg,at});
      }
    }
    const undoPenalty=decision==='false'&&!r.penaltyReversed?r.penalty:decision==='undo'&&r.status==='false'&&!r.transferPenaltyReversed?r.transferPenalty:null;
    let virtual=decision==='false'?t:p,rollback=null;const reversedDependent=[];
    for(const dependent of reversalCandidates){
      const patch=rollbackPatch(virtual,dependent.penalty);
      if(!patch){needsManual=true;continue;}
      rollback=patch;virtual={...virtual,...patch};reversedDependent.push(dependent);
    }
    if(undoPenalty){
      const patch=rollbackPatch(virtual,undoPenalty);
      if(patch){rollback=patch;virtual={...virtual,...patch};}
      else needsManual=true;
    }
    const d=data(desk); const eventId='report-review-'+id+'-'+(version+1);
    if(decision==='false'){
      tx.set(ref(TRACK,r.targetId),{entries:targetEntries.filter(e=>e.id!==id)});
      if(t && d?.status==='reported' && d.occupant===r.targetId && d.reportReviewId===id && Number(d.reportIssuedAt)===r.time && Number(d.sessionStartTime||0)===r.sessionStartTime)
        tx.update(ref('sgmDesks',r.deskId),{status:'occupied',reportEndTime:null,reportIssuedAt:null,reportVerifiedAt:null,reportReviewId:null});
      if(p&&transfer){
        tx.set(ref(TRACK,r.reporterId),{entries:transfer.entries});
        if(release)applyPenalty({tx,ref,release,id:eventId+'-penalty',at,reason:'Takip süresi içinde yeniden asılsız ihbar yaptığınız için '+(release.hasDesk?'masa kullanımınız sonlandırılmıştır.':'masa alma kısıtı uygulanmıştır.')+' Gerekçe: '+reason});
        notify(tx,ref,eventId+'-reporter',r.reporterId,at,'İhbarınız asılsız olarak değerlendirildi. Takip süresi başlatıldı. Gerekçe: '+reason,'false');
      }
      if(t)notify(tx,ref,eventId+'-target',r.targetId,at,'Hakkınızdaki ihbar asılsız olarak değerlendirildi; ilgili takip kaldırıldı. Gerekçe: '+reason,'cancelled');
    }
    if(decision==='undo'&&r.status==='false'){
      if(t&&r.entry.until>at&&r.entry.startedAt>cutoff(at,cfg,m,t))tx.set(ref(TRACK,r.targetId),{entries:[...targetEntries.filter(e=>e.id!==id),r.entry]});
      if(p)tx.set(ref(TRACK,r.reporterId),{entries:reporterEntries.filter(e=>e.id!==id)});
      if(t)notify(tx,ref,eventId+'-target',r.targetId,at,'İhbar değerlendirmesi geri alındı. Gerekçe: '+reason,'undo');
      if(p)notify(tx,ref,eventId+'-reporter',r.reporterId,at,'Asılsız ihbar değerlendirmesi geri alındı. Gerekçe: '+reason,'undo');
    }
    if(rollback){tx.update(ref('sgmUsers',decision==='false'?r.targetId:r.reporterId),rollback);reversed=true;}
    for(const dep of reversedDependent)tx.update(ref(REVIEW,dep.row.id),{[dep.field]:true,version:dep.row.version+1,reversalReason:'Önceki takip kaydı yetkili incelemesiyle kaldırıldı.'});
    if(release&&transferPredecessor)tx.update(ref(REVIEW,transferPredecessor.id),{dependentReportIds:[...new Set([...(transferPredecessor.dependentReportIds||[]),r.id])]});
    const status=decision==='undo'?'pending':decision;
    tx.update(ref(REVIEW,id),{status,version:version+1,reason,reviewedAt:at,reviewerId:actor.id,reviewerName:actor.name,reviewerRole:actor.role,transferPenalty:decision==='false'?release?.penalty||null:decision==='undo'?null:r.transferPenalty||null,transferTriggerIds:decision==='false'?transfer?.triggerIds||[]:decision==='undo'?[]:r.transferTriggerIds||[],transferPenaltyReversed:decision==='false'||decision==='undo'?false:r.transferPenaltyReversed===true,needsManual,penaltyReversed:r.penaltyReversed===true||(decision==='false'&&!!undoPenalty&&reversed&&!needsManual)});
    tx.create(ref('sgmAudit',eventId),{id:eventId,time:at,type:'IHBAR_DEGERLENDIRME',message:`${decision==='undo'?'İhbar değerlendirmesi geri alındı':decision==='false'?'Asılsız ihbar tespit edildi':'İhbar geçerli olarak değerlendirildi'}: ${reason}`,deskId:r.deskId,userId:r.targetId,userInfo:`${r.target.name} (GM: ${r.target.code})`,actorId:actor.id,actorRole:actor.role,actorInfo:actor.name,reporterId:r.reporterId,reportId:id,previousStatus:r.status,status,needsManual,penaltyReversed:reversed});
    return {status,reversed,needsManual,reviewId:id};
  });
}
