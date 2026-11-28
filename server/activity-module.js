import {queueNotice} from './activity-notifications.js';
import {outsideLibraryHours} from '../src/closing-schedule.js';
// Faaliyetler yeni koleksiyonlarda tutulur. Mevcut QR, ihbar ve kullanıcı belgeleri silinmez.
// Masa koruması mevcut on_break + breakEndTime altyapısını kullanır.
import { randomUUID } from 'node:crypto';
import { getIstanbulDayKey } from './student-desk.js';
import { allowedBreakDuration, dailyBreakState } from '../src/break-policy.js';

const fail = (message, status = 409) => Object.assign(new Error(message), { status });
const validId = id => typeof id === 'string' && /^[\w-]{1,160}$/.test(id);
const safeUser = user => ({ name: String(user?.name || 'Öğrenci').slice(0, 120), specialCode: String(user?.specialCode || '') });
const eligible = (user, at) => user && !user.blocked && !user.pendingApproval && !user.formInfoRestricted && Number(user.restrictedUntil || 0) <= at;
const publicActivity = (id, a) => ({ id, title:a.title, leaderId:a.leaderId, leaderName:a.leaderName,
  day:a.day, startTime:a.startTime, status:a.status, pendingCount:a.pendingCount || 0,
  approvedCount:a.approvedCount || 0, rejectedCount:a.rejectedCount || 0, closedAt:a.closedAt || null, removalRequest:a.removalRequest || null, removedAt:a.removedAt || null, removedBy:a.removedBy || null, lifecycleVersion:a.lifecycleVersion || 1, createdAt:a.createdAt || null, startedAt:a.startedAt || null, endedAt:a.endedAt || null, endedBy:a.endedBy || null });
const publicApplication = (id, a) => a ? ({ id, activityId:a.activityId, title:a.title, leaderName:a.leaderName,
  status:a.status, deskId:a.deskId, submittedAt:a.submittedAt, decidedAt:a.decidedAt || null,
  decidedBy:a.decidedBy || null,
  startedAt:a.startedAt || null, endAt:a.endAt || null, extraBreakType:a.extraBreakType || null,
  extraMinutes:a.extraMinutes || 0, remainingExtraMs:a.remainingExtraMs ?? null, returnedAt:a.returnedAt || null, releasedAt:a.releasedAt || null, studentName:a.studentName, studentCode:a.studentCode, userId:a.userId, leaderId:a.leaderId }) : null;

export function createActivityService({collection, now=Date.now, dayKey=()=>getIstanbulDayKey(new Date(now())), lifecycleEnabled=process.env.SGM_ACTIVITY_V2 === 'true'}) {
  const activities = collection('sgmActivities'), applications = collection('sgmActivityApplications'), audit = collection('sgmActivityAudit');
  const systemAudit = collection('sgmAudit'); // YP Sistem Kayıtları; mevcut faaliyet arşivi de korunur.
  const users = collection('sgmUsers'), desks = collection('sgmDesks');
  const currentDay = () => dayKey();
  const appRef = uid => applications.doc(`${currentDay()}_${uid}`);
  const activityMessages = {
    application_created: 'Öğrenci faaliyete başvurdu; lider onayı bekleniyor.',
    application_approved: 'Lider faaliyet başvurusunu onayladı; eski akışta 60 dakikalık özel faaliyet molası başladı.',
    application_approved_waiting: 'Lider başvuruyu onayladı; ortak faaliyet başlangıcı bekleniyor.',
    application_rejected: 'Lider faaliyet başvurusunu reddetti; öğrencinin mola hakkı etkilenmedi.',
    activity_break_appended: 'Öğrenci faaliyetine normal mola ekledi; bir birleştirme hakkı kullanıldı.',
    applications_closed: 'Lider faaliyet için yeni başvuruları kapattı.',
    activity_removed_by_authorized_leader: 'Yetkili lider faaliyeti arşivledi.',
    activity_removal_requested: 'Lider faaliyet kaldırma talebi gönderdi.',
    activity_removal_approved: 'Ana yönetici faaliyet kaldırma talebini onayladı.',
    activity_removal_rejected: 'Ana yönetici faaliyet kaldırma talebini reddetti.',
    activity_removed_by_admin: 'Ana yönetici faaliyeti arşivledi.'
  };
  // Aynı Firestore işlemi içinde hem faaliyet hem genel YP geçmişine ekleme.
  // Kullanıcı/masa/QR belgelerine ilave yazma yapılmaz; başarısız işlem log oluşturmaz.
  const log = (tx, action, data, at) => {
    const id = randomUUID();
    tx.create(audit.doc(id), { action, at, ...data });
    const extra = action === 'activity_break_appended'
      ? ` Eklenen: ${Number(data.duration)} dakika (${data.breakType === 'long' ? 'yarım saat' : '15 dakika'}).`
      : '';
    tx.create(systemAudit.doc(`activity-${id}`), {
      id: `activity-${id}`, time: at, type: `FAALIYET_${action.toUpperCase()}`,
      message: `${activityMessages[action] || 'Faaliyet işlemi kaydedildi.'}${extra}`,
      userId: data.userId || null, userInfo: data.studentCode ? `GM: ${data.studentCode}` : '',
      deskId: data.deskId ?? null, activityId: data.activityId || null,
      leaderId: data.leaderId || null, actorId: data.actorId || (['application_created','activity_break_appended'].includes(action)?data.userId:data.leaderId) || 'ADMIN', actorRole:data.actorRole || (['application_created','activity_break_appended'].includes(action)?'student':action.startsWith('activity_removal_approved')||action.startsWith('activity_removal_rejected')||action==='activity_removed_by_admin'?'admin':'leader'),
      durationMinutes: data.duration ?? null, breakType: data.breakType || null,
      detail: action, source: 'sgmActivityAudit', sourceId: id
    });
  };
  const getTodayActivities = async () => {
    const snap = await activities.where('day', '==', currentDay()).limit(100).get();
    return snap.docs.map(d => publicActivity(d.id, d.data())).sort((a,b) => a.startTime.localeCompare(b.startTime));
  };
  // V2 is opt-in for newly created activities only; no migration of live desks.
  const participants = id => applications.where('activityId','==',id).limit(501);
  const transition = async (actor,input,operation) => {
    if(!validId(input.activityId)) throw fail('Geçersiz faaliyet.',400);
    const ref=activities.doc(input.activityId), at=now();
    const isAdmin=actor.role==='admin';
    return activities.firestore.runTransaction(async tx=>{
      const snap=await tx.get(ref), a=snap.data();
      if(!snap.exists || (!isAdmin && a.leaderId!==actor.username)) throw fail('Faaliyet bulunamadı veya yetkiniz yok.',403);
      if(a.lifecycleVersion!==2) throw fail('Eski faaliyet oturumları mevcut kurallarıyla tamamlanmalıdır.');
      if(operation==='start' && a.startedAt) return {alreadyStarted:true};
      if(operation!=='start' && a.endedAt && (operation!=='remove'||a.status==='removed')) return {alreadyEnded:true};
      if(a.status==='removed') throw fail('Faaliyet arşivlenmiş.');
      if(operation==='start' && (a.day!==currentDay() || !['open','closed'].includes(a.status))) throw fail('Faaliyet bugün başlatılabilir.');
      if(Number(a.pendingCount||0)>0) throw fail('Önce bekleyen başvuruları sonuçlandırın.');
      const rows=await tx.get(participants(ref.id));
      if(rows.docs.length>500) throw fail('Katılımcı sınırı aşıldı.');
      const approved=rows.docs.filter(d=>d.data().status==='approved');
      if(approved.length>35)throw fail('Aktif masa kapasitesi aşıldı.');
      // All reads precede any writes; only matching current desk sessions are touched.
      const entries=await Promise.all(approved.map(async doc=>{
        const app=doc.data(), uRef=users.doc(app.userId), dRef=desks.doc(String(app.deskId));
        const [u,d,deleted]=await Promise.all([tx.get(uRef),tx.get(dRef),tx.get(collection('sgmDeletedUsers').doc(app.userId))]);
        return {doc,app,uRef,dRef,u:u.data(),d:d.data(),valid:u.exists&&d.exists&&!deleted.exists};
      }));
      const actorId=actor.username || actor.uid || 'ana-yonetici';
      if(operation==='start') {
        if(!approved.length) throw fail('En az bir onaylı öğrenci gerekli.');
        for(const e of entries) if(!e.valid || !eligible(e.u,at) || e.u.activityUsedDay===a.day || Number(e.u.activeDeskId)!==Number(e.app.deskId) || e.d.occupant!==e.app.userId || e.d.status!=='occupied' || Number(e.d.sessionStartTime)!==Number(e.app.deskSessionStartAt)) throw fail('Onaylı öğrencilerden birinin masa oturumu değişti. Başvuruyu kontrol edin.');
        const config=(await tx.get(collection('sgmConfig').doc('settings'))).data()||{};
        if(outsideLibraryHours(at,config.openTime||'07:00',config.closeTime||'22:00')) throw fail('Kütüphane kapalı.');
        const endAt=at+60*60000;
        for(const e of entries){
          const sessionId=`activity-${e.doc.id}`;
          tx.update(e.dRef,{status:'on_break',breakEndTime:at+86400000,breakStartedAt:at,breakType:'activity',breakOwnerId:e.app.userId,breakSessionId:sessionId,breakDurationMinutes:60,activityId:ref.id,activityExtraType:null,activityLifecycle:'running',breakGraceMs:null});
          tx.update(e.uRef,{activityUsedDay:a.day,lastBreakSession:{id:sessionId,deskId:e.app.deskId,type:'activity',startedAt:at,endAt:at+86400000,status:'active'}});
          tx.update(e.doc.ref,{startedAt:at,endAt});
        }
        tx.update(ref,{status:'closed',closedAt:a.closedAt||at,startedAt:at,startedBy:actorId});
        for(const [minute,body] of [[50,'Faaliyetin bitmesine 10 dakika kaldı.'],[55,'Faaliyetin bitmesine 5 dakika kaldı.'],[60,'Faaliyet süresi doldu.'],[70,'Faaliyet 10 dakika uzadı.']]) queueNotice(tx,collection,`${ref.id}-leader-${minute}`,{activityId:ref.id,role:'leader',recipient:a.leaderId,dueAt:at+minute*60000,expiresAt:at+(minute+5)*60000,title:'Faaliyet hatırlatması',body});
        log(tx,'activity_started',{activityId:ref.id,leaderId:a.leaderId,actorId,actorRole:isAdmin?'admin':'leader'},at);
        return {started:true};
      }
      const reason=String(input.reason||'').trim();
      if(operation==='remove' && (reason.length<5||reason.length>350)) throw fail('Kaldırma gerekçesi 5–350 karakter olmalıdır.',400);
      if(!a.endedAt) for(const e of entries){
        if(!a.startedAt) {tx.update(e.doc.ref,{status:'cancelled',cancelledAt:at});continue;}
        const sessionId=`activity-${e.doc.id}`;
        if(!e.valid || e.d.occupant!==e.app.userId || e.d.status!=='on_break' || e.d.breakSessionId!==sessionId || e.d.activityLifecycle!=='running' || Number(e.u.activeDeskId)!==Number(e.app.deskId)) continue;
        const remaining=Math.max(0,Number(e.app.extraMinutes||0)*60000-Math.max(0,at-Number(a.startedAt)-3600000));
        const endAt=at+(remaining||300000), type=remaining?e.app.extraBreakType:'activity_return';
        tx.update(e.dRef,{breakEndTime:endAt,breakType:type,activityLifecycle:remaining?'extra':'return',breakGraceMs:remaining?10000:null,breakDurationMinutes:remaining?Math.ceil(remaining/60000):5});
        tx.update(e.uRef,{lastBreakSession:{...e.u.lastBreakSession,endAt,type}});
        tx.update(e.doc.ref,{activityEndedAt:at,remainingExtraMs:remaining,endAt,returnMode:remaining?'extra':'return'});
        queueNotice(tx,collection,`${ref.id}-${e.doc.id}-finish`,{activityId:ref.id,role:'student',recipient:e.app.userId,dueAt:at,expiresAt:endAt,title:'Faaliyet sona erdi',body:remaining?'Kalan ek molanızı uygulamadan takip ediniz.':'5 dakika içerisinde QR ile masanıza dönünüz.'});
        log(tx,'activity_student_transition',{activityId:ref.id,userId:e.app.userId,deskId:e.app.deskId,actorId,actorRole:isAdmin?'admin':'leader',remainingExtraMs:remaining},at);
      }
      tx.update(ref,{status:operation==='remove'?'removed':'completed',endedAt:a.endedAt||at,endedBy:a.endedBy||actorId,...(operation==='remove'?{removedAt:at,removedBy:actorId,removalReason:reason}: {})});
      log(tx,operation==='remove'?'activity_archived':'activity_finished',{activityId:ref.id,leaderId:a.leaderId,actorId,actorRole:isAdmin?'admin':'leader'},at);
      return {ended:true,removed:operation==='remove'};
    });
  };
  return {
    start:(actor,input)=>transition(actor,input,'start'),
    finish:(actor,input)=>transition(actor,input,'finish'),
    async history(input={}) {
      const day=String(input.day||currentDay()),end=String(input.endDay||day);
      if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||!/^\d{4}-\d{2}-\d{2}$/.test(end)||end<day) throw fail('Geçersiz tarih aralığı.',400);
      const range=col=>day===end?col.where('day','==',day):col.where('day','>=',day).where('day','<=',end);
      const [rows,apps]=await Promise.all([range(activities).limit(501).get(),range(applications).limit(1001).get()]);
      return {activities:rows.docs.slice(0,500).map(d=>publicActivity(d.id,d.data())),applications:apps.docs.slice(0,1000).map(d=>publicApplication(d.id,d.data())),truncated:rows.docs.length>500||apps.docs.length>1000};
    },
    async studentList(uid) {
      const [rows, application] = await Promise.all([getTodayActivities(), appRef(uid).get()]);
      return { activities: rows.filter(row=>row.status==='open' && row.removalRequest?.status!=='pending'),
        application: application.exists ? publicApplication(application.id, application.data()) : null };
    },
    async leaderList(leader) {
      const [rows, appRows] = await Promise.all([getTodayActivities(), applications.where('day','==',currentDay()).limit(500).get()]);
      const mine = rows.filter(a=>a.leaderId===leader.username);
      return {canRemoveActivities:leader.canRemoveActivities===true,activities:mine, applications:appRows.docs.map(d=>publicApplication(d.id,d.data()))
        .filter(a=>a.leaderId===leader.username).sort((a,b)=>b.submittedAt-a.submittedAt)};
    },
    async adminList() {
      const [rows, appRows, history] = await Promise.all([
        getTodayActivities(), applications.where('day','==',currentDay()).limit(500).get(),
        audit.orderBy('at','desc').limit(100).get()]);
      return { activities:rows, applications:appRows.docs.map(d=>publicApplication(d.id,d.data())),
        history:history.docs.map(d=>({id:d.id,...d.data()})) };
    },
    async create(leader, input) {
      const title = String(input.title || '').trim();
      const startTime = String(input.startTime || '');
      if (title.length < 3 || title.length > 100 || !/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime)) throw fail('Faaliyet adı (3–100 karakter) ve saat giriniz.',400);
      const id=randomUUID(), at=now(), day=currentDay();
      const data={title, startTime, day, leaderId:leader.username, leaderName:leader.name,
        status:'open', pendingCount:0, approvedCount:0, rejectedCount:0, createdAt:at};
      if(lifecycleEnabled) {data.lifecycleVersion=2; await activities.firestore.runTransaction(async tx=>{tx.create(activities.doc(id),data);log(tx,'activity_created',{activityId:id,leaderId:leader.username,actorRole:'leader'},at);});} else await activities.doc(id).create(data);
      return {activity:publicActivity(id,data)};
    },
    async apply(uid, input) {
      if (!validId(input.activityId)) throw fail('Faaliyet seçiniz.',400);
      const at=now(), day=currentDay(), ref=appRef(uid), activityRef=activities.doc(input.activityId);
      return applications.firestore.runTransaction(async tx=>{
        const [aSnap,oldSnap,uSnap,deleted]=await Promise.all([
          tx.get(activityRef),tx.get(ref),tx.get(users.doc(uid)),tx.get(collection('sgmDeletedUsers').doc(uid))]);
        const a=aSnap.data(), u=uSnap.data();
        if (!aSnap.exists || a.day!==day || (a.status!=='open' || a.removalRequest?.status==='pending')) throw fail('Faaliyet başvuruları kapalı veya kaldırma onayı bekleniyor.');
        if (!uSnap.exists || deleted.exists || !eligible(u,at)) throw fail('Hesabınız faaliyet başvurusuna uygun değil.');
        if (u.activityUsedDay===day || ['pending','approved'].includes(oldSnap.data()?.status)) throw fail('Bugünkü faaliyet hakkınız veya başvurunuz zaten mevcut.');
        const deskId=Number(u.activeDeskId);
        if (!Number.isInteger(deskId) || deskId<1 || deskId>35) throw fail('Başvuru için aktif masanız olmalı.');
        const dSnap=await tx.get(desks.doc(String(deskId))), desk=dSnap.data();
        if (!dSnap.exists || desk.occupant!==uid || desk.status!=='occupied') throw fail('Başvuru için masanız aktif olmalı.');
        const data={day,activityId:activityRef.id,title:a.title,leaderId:a.leaderId,leaderName:a.leaderName,
          userId:uid,studentName:safeUser(u).name,studentCode:safeUser(u).specialCode,deskId,
          status:'pending',deskSessionStartAt:desk.sessionStartTime || null,submittedAt:at,decidedAt:null,startedAt:null,endAt:null,extraBreakType:null};
        if(a.lifecycleVersion===2&&oldSnap.exists&&['rejected','cancelled'].includes(oldSnap.data()?.status)) tx.create(applications.doc(`archive-${randomUUID()}`),{...oldSnap.data(),originalApplicationId:ref.id});
        tx.set(ref,data);tx.update(activityRef,{pendingCount:Number(a.pendingCount||0)+1});
        log(tx,'application_created',{userId:uid,studentCode:safeUser(u).specialCode,activityId:activityRef.id,leaderId:a.leaderId,deskId},at);
        return {application:publicApplication(ref.id,data)};
      });
    },
    async decide(leader, input, decision) {
      if (!validId(input.applicationId) || !['approve','reject'].includes(decision)) throw fail('Geçersiz başvuru.',400);
      const ref=applications.doc(input.applicationId), at=now(), day=currentDay();
      return applications.firestore.runTransaction(async tx=>{
        const appSnap=await tx.get(ref), app=appSnap.data();
        if (!appSnap.exists || app.day!==day || app.status!=='pending' || app.leaderId!==leader.username) throw fail('Bu başvuru beklemede değil veya yetkiniz yok.');
        const aRef=activities.doc(app.activityId), uRef=users.doc(app.userId), dRef=desks.doc(String(app.deskId));
        const [aSnap,uSnap,dSnap,deleted]=await Promise.all([tx.get(aRef),tx.get(uRef),tx.get(dRef),tx.get(collection('sgmDeletedUsers').doc(app.userId))]);
        const a=aSnap.data(), u=uSnap.data(), d=dSnap.data();
        if (!aSnap.exists || a.status!=='open' || a.leaderId!==leader.username) throw fail('Faaliyet artık başvuru kabul etmiyor.');
        if (!uSnap.exists || deleted.exists) throw fail('Öğrenci hesabı artık mevcut değil.');
        const approved=decision==='approve';
        if (approved && (!eligible(u,at) || u.activityUsedDay===day || Number(u.activeDeskId)!==Number(app.deskId) ||
          !dSnap.exists || d.occupant!==app.userId || d.status!=='occupied')) throw fail('Öğrencinin aktif masası veya faaliyet hakkı uygun değil. Onay verilmedi.');
        const deferred=a.lifecycleVersion===2;
        const endAt=approved && !deferred ? at+60*60000 : null;
        const next={...app,status:approved?'approved':'rejected',decidedAt:at,decidedBy:leader.username,
          startedAt:approved&&!deferred?at:null,endAt};
        tx.update(ref,{status:next.status,decidedAt:at,decidedBy:leader.username,startedAt:next.startedAt,endAt});
        tx.update(aRef,{pendingCount:Math.max(0,Number(a.pendingCount||0)-1),
          [approved?'approvedCount':'rejectedCount']:Number(a[approved?'approvedCount':'rejectedCount']||0)+1});
        if (approved && !deferred) {
          const sessionId=`activity-${ref.id}`;
          tx.update(dRef,{status:'on_break',breakEndTime:endAt,breakStartedAt:at,breakType:'activity',
            breakOwnerId:app.userId,breakSessionId:sessionId,breakDurationMinutes:60,
            activityId:app.activityId,activityExtraType:null});
          tx.update(uRef,{activityUsedDay:day,lastBreakSession:{id:sessionId,deskId:app.deskId,type:'activity',startedAt:at,endAt,status:'active'}});
        }
        log(tx,approved?(deferred?'application_approved_waiting':'application_approved'):'application_rejected',{userId:app.userId,studentCode:app.studentCode,activityId:app.activityId,
          leaderId:leader.username,deskId:app.deskId},at);
        return {application:publicApplication(ref.id,next)};
      });
    },
    async close(leader, input) {
      if (!validId(input.activityId)) throw fail('Geçersiz faaliyet.',400);
      const ref=activities.doc(input.activityId), at=now();
      return activities.firestore.runTransaction(async tx=>{
        const snap=await tx.get(ref), a=snap.data();
        if (!snap.exists || a.leaderId!==leader.username || a.day!==currentDay()) throw fail('Bu faaliyet sizin değil.');
        if (a.status==='completed'||a.status==='removed') throw fail('Faaliyet sona ermiş.');
        if (a.status==='closed') return {closed:true,alreadyClosed:true};
        if (Number(a.pendingCount||0)>0) throw fail('Önce bekleyen başvuruları onaylayın veya reddedin.');
        tx.update(ref,{status:'closed',closedAt:at,closedBy:leader.username});
        log(tx,'applications_closed',{activityId:ref.id,leaderId:leader.username},at);
        return {closed:true};
      });
    },
    // Yalnızca YP tarafından yetkilendirilmiş lider kendi faaliyetini arşivleyebilir.
    async leaderRemove(leader, input) {
      if(validId(input.activityId)){const snap=await activities.doc(input.activityId).get();if(snap.data()?.lifecycleVersion===2)return transition(leader,input,'remove');}
      if (!leader.canRemoveActivities) throw fail('Ana yönetici faaliyet kaldırma yetkisi vermemiş.',403);
      if (!validId(input.activityId)) throw fail('Geçersiz faaliyet.',400);
      const reason=String(input.reason||'').trim();
      if(reason.length<5||reason.length>350) throw fail('Kaldırma gerekçesi 5–350 karakter olmalıdır.',400);
      const ref=activities.doc(input.activityId),at=now();
      return activities.firestore.runTransaction(async tx=>{
        const snap=await tx.get(ref),a=snap.data();
        if (!snap.exists || a.leaderId!==leader.username || a.day!==currentDay()) throw fail('Bu faaliyet size ait değil.',403);
        if(a.status==='removed') return {removed:true,alreadyRemoved:true};
        if(Number(a.pendingCount||0)>0) throw fail('Önce bekleyen öğrenci başvurularını sonuçlandırın.');
        tx.update(ref,{status:'removed',removedAt:at,removedBy:leader.username,removalReason:reason,
          ...(a.removalRequest?.status==='pending'?{removalRequest:{...a.removalRequest,status:'approved',decidedBy:leader.username,decidedAt:at}}:{})});
        log(tx,'activity_removed_by_authorized_leader',{activityId:ref.id,leaderId:leader.username,reason},at);
        return {removed:true};
      });
    },
    // Leaders can request archiving, but only an active administrator can approve it.
    // Never delete documents: approved students keep their timed activity sessions.
    async requestRemoval(leader, input) {
      if (!validId(input.activityId)) throw fail('Geçersiz faaliyet.',400);
      const reason=String(input.reason||'').trim();
      if (reason.length<5 || reason.length>350) throw fail('Kaldırma gerekçesi 5–350 karakter olmalıdır.',400);
      const ref=activities.doc(input.activityId),at=now();
      return activities.firestore.runTransaction(async tx=>{
        const snap=await tx.get(ref),a=snap.data();
        if (!snap.exists || a.leaderId!==leader.username || a.day!==currentDay()) throw fail('Bu faaliyeti kaldırma yetkiniz yok.',403);
        if (a.status==='removed') throw fail('Faaliyet zaten kaldırılmış.');
        if(a.lifecycleVersion===2) throw fail('Yeni faaliyetler doğrudan kaldırılabilir.');
        if (a.removalRequest?.status==='pending') return {requested:true,alreadyRequested:true};
        const request={status:'pending',at,leaderId:leader.username,leaderName:leader.name,reason};
        tx.update(ref,{removalRequest:request});
        log(tx,'activity_removal_requested',{activityId:ref.id,leaderId:leader.username,reason},at);
        return {requested:true};
      });
    },
    async resolveRemoval(admin, input) {
      if (!validId(input.activityId)) throw fail('Geçersiz faaliyet.',400);
      const decision=String(input.decision||'');
      if (!['approve','reject'].includes(decision)) throw fail('Geçersiz karar.',400);
      const ref=activities.doc(input.activityId),at=now();
      return activities.firestore.runTransaction(async tx=>{
        const snap=await tx.get(ref),a=snap.data();
        if (!snap.exists || a.removalRequest?.status!=='pending') throw fail('Bekleyen kaldırma talebi bulunamadı.');
        if (decision==='approve' && Number(a.pendingCount||0)>0) throw fail('Önce bekleyen öğrenci başvurularını sonuçlandırın.');
        const patch={removalRequest:{...a.removalRequest,status:decision==='approve'?'approved':'rejected',decidedAt:at,decidedBy:'ana-yonetici'}};
        if (decision==='approve') Object.assign(patch,{status:'removed',removedAt:at,removedBy:'ana-yonetici'});
        tx.update(ref,patch);
        log(tx,decision==='approve'?'activity_removal_approved':'activity_removal_rejected',
          {activityId:ref.id,leaderId:a.leaderId,requestedBy:a.removalRequest.leaderId,reason:a.removalRequest.reason},at);
        return {approved:decision==='approve'};
      });
    },
    async adminRemove(input, actor={role:'admin',username:'ana-yonetici'}) {
      if(validId(input.activityId)){const snap=await activities.doc(input.activityId).get();if(snap.data()?.lifecycleVersion===2)return transition(actor,input,'remove');}
      if (!validId(input.activityId)) throw fail('Geçersiz faaliyet.',400);
      const reason=String(input.reason||'').trim();
      if (reason.length<5||reason.length>350) throw fail('Kaldırma gerekçesi 5–350 karakter olmalıdır.',400);
      const ref=activities.doc(input.activityId),at=now();
      return activities.firestore.runTransaction(async tx=>{
        const snap=await tx.get(ref),a=snap.data();
        if (!snap.exists) throw fail('Faaliyet bulunamadı.',404);
        if (a.status==='removed') return {removed:true,alreadyRemoved:true};
        if (Number(a.pendingCount||0)>0) throw fail('Önce bekleyen öğrenci başvurularını sonuçlandırın.');
        tx.update(ref,{status:'removed',removedAt:at,removedBy:'ana-yonetici',removalReason:reason,
          ...(a.removalRequest?.status==='pending'?{removalRequest:{...a.removalRequest,status:'approved',decidedBy:'ana-yonetici',decidedAt:at}}:{})});
        log(tx,'activity_removed_by_admin',{activityId:ref.id,leaderId:a.leaderId,reason},at);
        return {removed:true};
      });
    },
    async appendBreak(uid, input) {
      const type=input.type;
      if (!['short','long'].includes(type)) throw fail('Faaliyete yalnızca 15 veya 30 dakikalık normal mola eklenebilir.',400);
      const at=now(),day=currentDay(),ref=appRef(uid);
      const config=(await collection('sgmConfig').doc('settings').get()).data() || {};
      const duration=allowedBreakDuration(config,type);
      if (duration==null) throw fail('Mola ayarı geçersiz.');
      return applications.firestore.runTransaction(async tx=>{
        const [appSnap,uSnap,deleted]=await Promise.all([tx.get(ref),tx.get(users.doc(uid)),tx.get(collection('sgmDeletedUsers').doc(uid))]);
        const a=appSnap.data(),u=uSnap.data();
        if (!appSnap.exists || a.status!=='approved' || a.day!==day || !uSnap.exists || deleted.exists || !eligible(u,at)) throw fail('Aktif ve onaylı faaliyet bulunamadı.');
        if (a.extraBreakType) throw fail('Bu faaliyete zaten bir mola eklendi. İkinci mola peş peşe eklenemez.');
        if (Number(a.endAt)<=at) throw fail('Faaliyet süresi sona ermiş; ek mola eklenemez.');
        const count=u.mergeDay===day?Number(u.mergeCount||0):0;
        const daily=dailyBreakState(u,config,at,day);
        if (count>=2) throw fail('Günlük iki birleştirme hakkınız doldu.');
        if (Number(daily.breaks?.[type]||0)<=0) throw fail('Bu normal mola hakkınız kalmadı.');
        const dRef=desks.doc(String(a.deskId)),dSnap=await tx.get(dRef),d=dSnap.data();
        if (!dSnap.exists || d.occupant!==uid || d.status!=='on_break' || d.breakType!=='activity' ||
            d.breakSessionId!==`activity-${ref.id}` || Number(u.activeDeskId)!==Number(a.deskId)) throw fail('Faaliyet masası artık aktif değil.');
        const v2=d.activityLifecycle==='running';
        const endAt=v2?Number(a.endAt)+duration*60000:Number(d.breakEndTime)+duration*60000;
        tx.update(dRef,{breakEndTime:v2?d.breakEndTime:endAt,breakDurationMinutes:60+duration,activityExtraType:type});
        tx.update(users.doc(uid),{breaks:{...daily.breaks,[type]:Number(daily.breaks[type])-1},
          breaksResetDate:daily.breaksResetDate,mergeDay:day,mergeCount:count+1,
          lastBreakSession:{...u.lastBreakSession,endAt:v2?d.breakEndTime:endAt}});
        tx.update(ref,{extraBreakType:type,extraMinutes:duration,endAt});
        log(tx,'activity_break_appended',{userId:uid,studentCode:a.studentCode,activityId:a.activityId,deskId:a.deskId,breakType:type,duration},at);
        return {endAt,mergeRemaining:1-count,extraBreakType:type};
      });
    }
  };
}
