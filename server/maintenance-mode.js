import { randomUUID } from 'node:crypto';
import { ACTIVITY_HOLD_UNTIL } from '../src/activity-lifecycle.js';
import { outsideLibraryHours, istanbulClock } from '../src/closing-schedule.js';
import { lastConfiguredClosingAt } from '../src/closing-visibility.js';

export const maintenanceRef = collection => collection('sgmConfig').doc('maintenance');
export const reservationPolicyRef = collection => collection('sgmConfig').doc('reservationPolicy');
export const reservationLimit = value => Number.isSafeInteger(value) && value >= 1 && value <= 100 ? value : 3;
export const frozenError = () => Object.assign(new Error('Sistem geçici olarak donduruldu. Lütfen daha sonra tekrar deneyin.'), {status:409,code:'library_frozen',publicMessage:'Sistem geçici olarak donduruldu. Lütfen daha sonra tekrar deneyin.'});
export async function readMaintenance(tx, collection) { return (await tx.get(maintenanceRef(collection))).data() || {}; }
export async function assertNotFrozen(tx, collection) { if ((await readMaintenance(tx,collection)).frozen === true) throw frozenError(); }
const shift = (v, start, delta) => Number(v)>start && Number(v)<ACTIVITY_HOLD_UNTIL ? Number(v)+delta : v;
// Expired before the freeze is not resurrected; grace-period deadlines retain remaining grace.
export function shiftDesk(d, start, delta) {
  const p={};
  for(const key of ['pendingDeskDeadline','breakEndTime','guestBreakEndTime']) {
    const v=Number(d[key]);
    if((key==='pendingDeskDeadline'?d.pendingOccupant:key==='breakEndTime'?d.occupant&&d.status==='on_break':d.guestOccupant) && v>0 && v<ACTIVITY_HOLD_UNTIL && (key==='pendingDeskDeadline'?v>start:v+ (key==='breakEndTime'&&d.breakType==='activity_return'?0:10000)>start)) p[key]=v+delta;
  }
  if(d.status==='on_break' && d.occupant && d.activityManaged && Number(d.activityStartedAt)>0) p.activityStartedAt=Number(d.activityStartedAt)+delta;
  return p;
}
export function shiftUser(u,start,delta,deskPatch={}) {
  const p={};
  if(u.pendingDeskId && Number(u.pendingDeskDeadline)>start) p.pendingDeskDeadline=shift(u.pendingDeskDeadline,start,delta);
  if(Number(u.deskReclaimAllowedAt)>start) p.deskReclaimAllowedAt=shift(u.deskReclaimAllowedAt,start,delta);
  if(u.activeDeskId && Number(u.lastActiveTime)>0 && Number(u.lastActiveTime)<start && u.lastBreakSession?.activityCooldownExempt!==true) p.maintenanceWorkPause={anchor:Number(u.lastActiveTime),ms:(Number(u.maintenanceWorkPause?.anchor)===Number(u.lastActiveTime)?Number(u.maintenanceWorkPause?.ms)||0:0)+delta};
  if(u.lastBreakSession?.status==='active' && u.activeDeskId) {
    const s=u.lastBreakSession; const patch={};
    const key=u.activeDeskRole==='guest'?'guestBreakEndTime':'breakEndTime';
    if(deskPatch[key]!=null && Number(s.endAt)>0 && Number(s.endAt)<ACTIVITY_HOLD_UNTIL) patch.endAt=deskPatch[key];
    if(deskPatch.activityStartedAt && Number(s.startedAt)>0) patch.startedAt=Number(s.startedAt)+delta;
    if(Object.keys(patch).length) p.lastBreakSession={...s,...patch};
  }
  return p;
}
export async function maintenanceStatus(collection, admin=false) {
  const snap=await maintenanceRef(collection).get(); const m=snap.data()||{};
  const result={frozen:m.frozen===true,startedAt:m.startedAt||null,reason:m.reason||'',actorLabel:m.actorLabel||''};
  if(admin) result.limit=reservationLimit((await reservationPolicyRef(collection).get()).data()?.limit);
  return result;
}
export async function changeMaintenance({collection,action,input,actor,now=Date.now}) {
  const ref=maintenanceRef(collection), policy=reservationPolicyRef(collection);
  const eventId=`maintenance-${randomUUID()}`;
  return ref.firestore.runTransaction(async tx=>{
    const at=now(), m=await readMaintenance(tx,collection);
    if(action==='limit') {
      if(actor.role!=='admin'||!Number.isSafeInteger(input.limit)||input.limit<1||input.limit>100) throw Object.assign(new Error('1–100 arasında bir tam sayı giriniz.'),{status:400});
      const old=reservationLimit((await tx.get(policy)).data()?.limit);
      tx.set(policy,{limit:input.limit},{merge:true});
      tx.create(collection('sgmAudit').doc(eventId),{id:eventId,time:at,type:'REZERVASYON_LIMIT_AYARI',message:`Rezervasyon sınırı ${old} → ${input.limit}.`,actorId:actor.id,actorRole:actor.role});
      return {limit:input.limit};
    }
    if(action==='freeze' && m.frozen===true || action==='resume' && m.frozen!==true) return {alreadyApplied:true};
    const config=(await tx.get(collection('sgmConfig').doc('settings'))).data()||{};
    if(outsideLibraryHours(at,config.openTime||'07:00',config.closeTime||'22:00')) throw Object.assign(new Error('Kütüphane kapalı. Normal kapanış işlemi geçerlidir.'),{status:409});
    const desks=await tx.get(collection('sgmDesks'));
    if(action==='freeze') {
      const reason=String(input.reason||'').trim();
      if(!reason||reason.length>200) throw Object.assign(new Error('Dondurma nedeni giriniz (en fazla 200 karakter).'),{status:400});
      for(const row of desks.docs){const d=row.data(),p={};if(d.status==='reported'){Object.assign(p,{status:d.occupant?'occupied':'available',reportEndTime:null,reportIssuedAt:null,reportVerifiedAt:null});}if(d.guestReported){Object.assign(p,{guestReported:false,guestReportEndTime:null,guestReportIssuedAt:null,guestReportVerifiedAt:null});}if(Object.keys(p).length){tx.update(row.ref,p);const id=`${eventId}-${row.id}`;tx.create(collection('sgmAudit').doc(id),{id,time:at,type:'IHBAR_DONDURMA_IPTAL',message:`Masa ${row.id}: aktif ihbar sistem dondurulduğu için cezasız iptal edildi.`,deskId:Number(row.id),userId:d.status==='reported'?d.occupant||null:d.guestOccupant||null,actorId:actor.id,actorRole:actor.role,penaltyFree:true,previousReportEndTime:d.reportEndTime||null,previousGuestReportEndTime:d.guestReportEndTime||null});}}
      tx.set(ref,{frozen:true,startedAt:at,reason,actorLabel:actor.label,freezeId:eventId},{merge:true});
    } else if(action==='resume') {
      const start=Number(m.startedAt); if(!Number.isFinite(start)||start<=0||start>at) throw new Error('Geçersiz dondurma başlangıcı; işlem yapılmadı.');
      if(lastConfiguredClosingAt(at,config.closeTime||'22:00')>=start) throw Object.assign(new Error('Dondurma sırasında kapanış saati geçti. Normal kapanış tamamlanana kadar sistem açılamaz.'),{status:409});
      const delta=at-start;
      const day=istanbulClock(start).dayKey;
      const [users,locks,activities,apps]=await Promise.all([tx.get(collection('sgmUsers')),tx.get(collection('sgmDeviceLocks').where('deadline','>',start)),tx.get(collection('sgmActivities').where('day','==',day)),tx.get(collection('sgmActivityApplications').where('day','==',day))]);
      const writes=[]; const deskPatches=new Map();
      for(const row of desks.docs){const p=shiftDesk(row.data(),start,delta);deskPatches.set(String(row.id),p);if(Object.keys(p).length)writes.push([row.ref,p]);}
      for(const row of users.docs){const u=row.data(),p=shiftUser(u,start,delta,deskPatches.get(String(u.activeDeskId))||{});if(Object.keys(p).length)writes.push([row.ref,p]);}
      for(const row of locks.docs){const l=row.data();if(Number(l.deadline)>start)writes.push([row.ref,{deadline:shift(l.deadline,start,delta)}]);}
      const activeIds=new Set();
      for(const row of activities.docs){const a=row.data();if(a.startedAt&&!a.finishedAt&&a.status==='closed'){activeIds.add(row.id);writes.push([row.ref,{startedAt:Number(a.startedAt)+delta}]);}}
      for(const row of apps.docs){const a=row.data();if(a.status!=='approved'||a.returnedAt||a.releasedAt||row.id!==`${a.day}_${a.userId}`)continue; const linked=desks.docs.find(d=>String(d.id)===String(a.deskId))?.data();if(linked?.occupant!==a.userId||linked?.activityId!==a.activityId||linked?.breakSessionId!==`activity-${row.id}`)continue;const p={};if(activeIds.has(a.activityId)&&a.startedAt&&!a.finishedAt)p.startedAt=Number(a.startedAt)+delta;if(Number(a.endAt)>start&&Number(a.endAt)<ACTIVITY_HOLD_UNTIL)p.endAt=Number(a.endAt)+delta;if(Object.keys(p).length)writes.push([row.ref,p]);}
      if(writes.length+2>450)throw Object.assign(new Error('Çok fazla aktif kayıt var. Hiçbir veri değiştirilmedi; yönetici kontrolü gerekli.'),{status:409});
      for(const [r,p] of writes)tx.update(r,p);
      tx.set(ref,{frozen:false,endedAt:at,lastDurationMs:delta},{merge:true});
    } else throw Object.assign(new Error('Geçersiz işlem.'),{status:400});
    tx.create(collection('sgmAudit').doc(eventId),{id:eventId,time:at,type:action==='freeze'?'SISTEM_DONDURULDU':'SISTEM_AKTIF_EDILDI',message:action==='freeze'?`Sistem donduruldu: ${String(input.reason).trim()}`:`Sistem açıldı. Dondurma süresi: ${Math.round((at-Number(m.startedAt))/1000)} saniye.`,actorId:actor.id,actorRole:actor.role});
    return {frozen:action==='freeze'};
  });
}
