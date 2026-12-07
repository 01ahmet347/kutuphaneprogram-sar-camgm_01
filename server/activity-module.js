import { assertNotFrozen } from './maintenance-mode.js';
// Faaliyetler yeni koleksiyonlarda tutulur. Mevcut QR, ihbar ve kullanıcı belgeleri silinmez.
// Masa koruması mevcut on_break + breakEndTime altyapısını kullanır.
import { activityFinishPlan, ACTIVITY_HOLD_UNTIL } from '../src/activity-lifecycle.js';
import { randomUUID } from 'node:crypto';
import { getIstanbulDayKey } from './student-desk.js';
import { allowedBreakDuration, dailyBreakState } from '../src/break-policy.js';

const fail = (message, status = 409) => Object.assign(new Error(message), { status });
const validId = id => typeof id === 'string' && /^[\w-]{1,160}$/.test(id);
const safeUser = user => ({ name: String(user?.name || 'Öğrenci').slice(0, 120), specialCode: String(user?.specialCode || '') });
const eligible = (user, at) => user && !user.blocked && !user.pendingApproval && !user.formInfoRestricted && Number(user.restrictedUntil || 0) <= at;
const publicActivity = (id, a) => ({ id, title:a.title, leaderId:a.leaderId, leaderName:a.leaderName,
  day:a.day, startTime:a.startTime, status:a.status, lifecycleVersion:a.lifecycleVersion || 1, createdAt:a.createdAt || null, startedAt:a.startedAt || null, finishedAt:a.finishedAt || null, finishedBy:a.finishedBy || null, pendingCount:a.pendingCount || 0,
  approvedCount:a.approvedCount || 0, rejectedCount:a.rejectedCount || 0, closedAt:a.closedAt || null, removalRequest:a.removalRequest || null, removedAt:a.removedAt || null, removedBy:a.removedBy || null });
const publicApplication = (id, a) => a ? ({ id, activityId:a.activityId, title:a.title, leaderName:a.leaderName,
  status:a.status, deskId:a.deskId, submittedAt:a.submittedAt, decidedAt:a.decidedAt || null,
  decidedBy:a.decidedBy || null,
  startedAt:a.startedAt || null, endAt:a.endAt===ACTIVITY_HOLD_UNTIL?null:a.endAt || null, extraBreakType:a.extraBreakType || null,
  studentName:a.studentName, studentCode:a.studentCode, userId:a.userId, leaderId:a.leaderId, extraMinutes:a.extraMinutes || 0, remainingExtraMinutes:a.remainingExtraMinutes ?? null, returnedAt:a.returnedAt || null, releasedAt:a.releasedAt || null, outcome:a.outcome || null, finishedAt:a.finishedAt || null }) : null;

export function createActivityService({collection, now=Date.now, dayKey=()=>getIstanbulDayKey(new Date(now())), maintenanceGuard=false}) {
  const activities = collection('sgmActivities'), applications = collection('sgmActivityApplications'), audit = collection('sgmActivityAudit');
  const systemAudit = collection('sgmAudit'); // YP Sistem Kayıtları; mevcut faaliyet arşivi de korunur.
  const users = collection('sgmUsers'), desks = collection('sgmDesks');
  const currentDay = () => dayKey();
  const appRef = uid => applications.doc(`${currentDay()}_${uid}`);
  const activityMessages = {
    activity_created:'Lider faaliyet oluşturdu.', activity_start:'Ortak faaliyet sayacı başlatıldı.', activity_finish:'Faaliyet bitirildi; kalan mola veya dönüş süreleri başlatıldı.', activity_remove:'Faaliyet kayıtları korunarak arşivlendi.', activity_removed:'Tamamlanan faaliyet arşivlendi.',
    application_created: 'Öğrenci faaliyete başvurdu; lider onayı bekleniyor.',
    application_approved: 'Lider faaliyet başvurusunu onayladı.',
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
      leaderId: data.leaderId || null, actorId: data.actorId || (['application_created','activity_break_appended'].includes(action) ? data.userId : data.leaderId || 'ADMIN'), actorRole: data.actorRole || (['application_created','activity_break_appended'].includes(action) ? 'student' : action.includes('admin') ? 'admin' : 'leader'),
      durationMinutes: data.duration ?? null, breakType: data.breakType || null,
      detail: action, success:true, affected:data.affected??null, source: 'sgmActivityAudit', sourceId: id
    });
  };
  const getTodayActivities = async () => {
    const snap = await activities.where('day', '==', currentDay()).limit(100).get();
    return snap.docs.map(d => publicActivity(d.id, d.data())).sort((a,b) => a.startTime.localeCompare(b.startTime));
  };
  async function transition(leader,input,kind) {
    if(!validId(input.activityId)) throw fail('Geçersiz faaliyet.',400);
    const at=now(), ref=activities.doc(input.activityId), actor=leader?.username || 'ana-yonetici';
    const reason=String(input.reason||'').trim();
    if(kind==='remove' && (reason.length<5||reason.length>350)) throw fail('Kaldırma gerekçesi 5–350 karakter olmalıdır.',400);
    return activities.firestore.runTransaction(async tx=>{if(maintenanceGuard)await assertNotFrozen(tx,collection);
      const snap=await tx.get(ref), a=snap.data();
      if(!snap.exists || (leader && a.leaderId!==leader.username)) throw fail('Faaliyet bulunamadı veya yetkiniz yok.',403);
      if(input.requirePendingRemoval&&a.removalRequest?.status!=='pending')throw fail('Bekleyen kaldırma talebi bulunamadı.');
      if(a.status==='removed' || (kind==='finish'&&a.finishedAt) || (kind==='start'&&a.startedAt)) return {alreadyApplied:true};
      if(kind==='start' && (a.lifecycleVersion!==2 || a.finishedAt || a.removalRequest?.status==='pending' || a.day!==currentDay() || !['open','closed'].includes(a.status))) throw fail('Bu faaliyet başlatılamaz.');
      if(Number(a.pendingCount||0)>0) throw fail('Önce bekleyen başvuruları sonuçlandırın.');
      if(kind==='remove'&&a.finishedAt){tx.update(ref,{status:'removed',removedAt:at,removedBy:actor,removalReason:reason});log(tx,'activity_removed',{activityId:ref.id,actorId:actor,actorRole:leader?'leader':'admin',leaderId:a.leaderId,reason},at);return {removed:true};}
      const rows=await tx.get(applications.where('activityId','==',ref.id));
      const approved=rows.docs.filter(d=>d.data().status==='approved');
      const sessions=await Promise.all(approved.map(async row=>{const app=row.data(),dRef=desks.doc(String(app.deskId)),uRef=users.doc(app.userId);const [d,u,deleted]=await Promise.all([tx.get(dRef),tx.get(uRef),tx.get(collection('sgmDeletedUsers').doc(app.userId))]);return {row,app,dRef,uRef,d:d.data(),u:u.data(),deleted:deleted.exists};}));
      let affected=0;
      for(const {row,app,dRef,uRef,d,u,deleted} of sessions){
        if(deleted||!u||!d||d.occupant!==app.userId||d.status!=='on_break'||d.breakType!=='activity'||d.activityId!==ref.id||d.breakSessionId!==`activity-${row.id}`||Number(u.activeDeskId)!==Number(app.deskId))continue;
        const appDoc=applications.doc(row.id);
        if(kind==='start'){
          tx.update(dRef,{activityStartedAt:at,breakStartedAt:at});
          tx.update(uRef,{lastBreakSession:{...u.lastBreakSession,startedAt:at}});
          tx.update(appDoc,{startedAt:at});
        }else{
          const plan=activityFinishPlan({startedAt:a.startedAt||app.startedAt||at,extraMinutes:app.extraMinutes||0,at});
          const type=plan.remainingMs>0?app.extraBreakType:'activity_return';
          tx.update(dRef,{activityManaged:false,activityStartedAt:null,breakType:type,breakEndTime:plan.endAt,breakStartedAt:at,breakDurationMinutes:Math.ceil((plan.endAt-at)/60000),activityExtraMinutes:app.extraMinutes||0});
          tx.update(uRef,{lastBreakSession:{...u.lastBreakSession,type,endAt:plan.endAt,activityId:ref.id,activityCombined:Boolean(app.extraBreakType)}});
          tx.update(appDoc,{finishedAt:at,remainingExtraMinutes:plan.remainingMs/60000,endAt:plan.endAt,outcome:plan.remainingMs>0?'extra_break':'return_pending'});
          const jobId=`activity-end-${row.id}-${ref.id}`;
          tx.create(collection('sgmBreakPushOutbox').doc(jobId),{eventId:jobId,userId:app.userId,deskId:app.deskId,releasedAt:at,breakEndAt:plan.endAt,status:'pending',attempts:0,leaseUntil:0,nextAttemptAt:at,expiresAt:plan.endAt,customTitle:'Faaliyetiniz sona erdi',customBody:plan.remainingMs>0?'Ek mola süreniz devam ediyor.':'5 dakika içinde masanıza dönüp QR okutunuz.'});
        }
        affected++;
      }
      const patch=kind==='start'?{status:'closed',closedAt:a.closedAt||at,startedAt:at,startedBy:actor}:{status:kind==='remove'?'removed':'finished',finishedAt:at,finishedBy:actor,...(kind==='remove'?{removedAt:at,removedBy:actor,removalReason:reason}:{}),...(a.removalRequest?.status==='pending'?{removalRequest:{...a.removalRequest,status:'approved',decidedAt:at,decidedBy:actor}}:{})};
      tx.update(ref,patch);log(tx,input.requirePendingRemoval?'activity_removal_approved':`activity_${kind}`,{activityId:ref.id,leaderId:a.leaderId,actorId:actor,actorRole:leader?'leader':'admin',affected,reason},at);
      return {affected,started:kind==='start',finished:kind!=='start',removed:kind==='remove'};
    });
  }
  return {
    async studentList(uid) {
      const [rows, application] = await Promise.all([getTodayActivities(), appRef(uid).get()]);
      return { activities: rows.filter(row=>row.status==='open' && row.removalRequest?.status!=='pending'),
        application: application.exists ? publicApplication(application.id, application.data()) : null };
    },
    async leaderList(leader) {
      const [rows, appRows] = await Promise.all([getTodayActivities(), applications.where('day','==',currentDay()).limit(500).get()]);
      const mine = rows.filter(a=>a.leaderId===leader.username);
      return {canRemoveActivities:true,activities:mine, applications:appRows.docs.map(d=>publicApplication(d.id,d.data()))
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
        status:'open', lifecycleVersion:2, pendingCount:0, approvedCount:0, rejectedCount:0, createdAt:at};
      await activities.firestore.runTransaction(async tx=>{if(maintenanceGuard)await assertNotFrozen(tx,collection);tx.create(activities.doc(id),data);log(tx,'activity_created',{activityId:id,leaderId:leader.username},at);});
      return {activity:publicActivity(id,data)};
    },
    async apply(uid, input) {
      if (!validId(input.activityId)) throw fail('Faaliyet seçiniz.',400);
      const at=now(), day=currentDay(), ref=appRef(uid), activityRef=activities.doc(input.activityId);
      return applications.firestore.runTransaction(async tx=>{if(maintenanceGuard)await assertNotFrozen(tx,collection);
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
          status:'pending',submittedAt:at,decidedAt:null,startedAt:null,endAt:null,extraBreakType:null};
        if(oldSnap.exists) tx.create(applications.doc(`archive-${randomUUID()}`),{...oldSnap.data(),archivedFrom:ref.id});
        tx.set(ref,data);tx.update(activityRef,{pendingCount:Number(a.pendingCount||0)+1});
        log(tx,'application_created',{userId:uid,studentCode:safeUser(u).specialCode,activityId:activityRef.id,leaderId:a.leaderId,deskId},at);
        return {application:publicApplication(ref.id,data)};
      });
    },
    async decide(leader, input, decision) {
      if (!validId(input.applicationId) || !['approve','reject'].includes(decision)) throw fail('Geçersiz başvuru.',400);
      const ref=applications.doc(input.applicationId), at=now(), day=currentDay();
      return applications.firestore.runTransaction(async tx=>{if(maintenanceGuard)await assertNotFrozen(tx,collection);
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
        const managed=a.lifecycleVersion===2;
        const endAt=approved ? (managed?ACTIVITY_HOLD_UNTIL:at+60*60000) : null;
        const next={...app,status:approved?'approved':'rejected',decidedAt:at,decidedBy:leader.username,
          startedAt:approved&&!managed?at:null,endAt};
        tx.update(ref,{status:next.status,decidedAt:at,decidedBy:leader.username,startedAt:next.startedAt,endAt});
        tx.update(aRef,{pendingCount:Math.max(0,Number(a.pendingCount||0)-1),
          [approved?'approvedCount':'rejectedCount']:Number(a[approved?'approvedCount':'rejectedCount']||0)+1});
        if (approved) {
          const sessionId=`activity-${ref.id}`;
          tx.update(dRef,{status:'on_break',breakEndTime:endAt,breakStartedAt:at,breakType:'activity',
            breakOwnerId:app.userId,breakSessionId:sessionId,breakDurationMinutes:60,
            activityId:app.activityId,activityExtraType:null,activityManaged:managed,activityStartedAt:null,activityExtraMinutes:0});
          tx.update(uRef,{activityUsedDay:day,lastBreakSession:{id:sessionId,deskId:app.deskId,type:'activity',startedAt:at,endAt,status:'active'}});
        }
        log(tx,approved?'application_approved':'application_rejected',{userId:app.userId,studentCode:app.studentCode,activityId:app.activityId,
          leaderId:leader.username,deskId:app.deskId},at);
        return {application:publicApplication(ref.id,next)};
      });
    },
    async close(leader, input) {
      if (!validId(input.activityId)) throw fail('Geçersiz faaliyet.',400);
      const ref=activities.doc(input.activityId), at=now();
      return activities.firestore.runTransaction(async tx=>{if(maintenanceGuard)await assertNotFrozen(tx,collection);
        const snap=await tx.get(ref), a=snap.data();
        if (!snap.exists || a.leaderId!==leader.username || a.day!==currentDay()) throw fail('Bu faaliyet sizin değil.');
        if (!['open','closed'].includes(a.status)) throw fail('Faaliyet artık kapalı.');
        if (a.status==='closed') return {closed:true,alreadyClosed:true};
        if (Number(a.pendingCount||0)>0) throw fail('Önce bekleyen başvuruları onaylayın veya reddedin.');
        tx.update(ref,{status:'closed',closedAt:at,closedBy:leader.username});
        log(tx,'applications_closed',{activityId:ref.id,leaderId:leader.username},at);
        return {closed:true};
      });
    },
    // Yalnızca YP tarafından yetkilendirilmiş lider kendi faaliyetini arşivleyebilir.
    async leaderRemove(leader,input) { return transition(leader,input,'remove'); },
    // Leaders can request archiving, but only an active administrator can approve it.
    // Never delete documents: approved students keep their timed activity sessions.
    async requestRemoval(leader, input) {
      if (!validId(input.activityId)) throw fail('Geçersiz faaliyet.',400);
      const reason=String(input.reason||'').trim();
      if (reason.length<5 || reason.length>350) throw fail('Kaldırma gerekçesi 5–350 karakter olmalıdır.',400);
      const ref=activities.doc(input.activityId),at=now();
      return activities.firestore.runTransaction(async tx=>{if(maintenanceGuard)await assertNotFrozen(tx,collection);
        const snap=await tx.get(ref),a=snap.data();
        if (!snap.exists || a.leaderId!==leader.username || a.day!==currentDay()) throw fail('Bu faaliyeti kaldırma yetkiniz yok.',403);
        if (a.status==='removed') throw fail('Faaliyet zaten kaldırılmış.');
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
      if(decision==='approve'){const row=await ref.get();if(row.data()?.removalRequest?.status!=='pending')throw fail('Bekleyen kaldırma talebi bulunamadı.');return transition(null,{...input,reason:row.data().removalRequest.reason,requirePendingRemoval:true},'remove');}
      return activities.firestore.runTransaction(async tx=>{if(maintenanceGuard)await assertNotFrozen(tx,collection);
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
    async adminRemove(input) { return transition(null,input,'remove'); },
    async start(leader,input) { return transition(leader,input,'start'); },
    async finish(leader,input) { return transition(leader,input,'finish'); },
    async adminHistory(input={}) {
      const limit=50; let q=activities.orderBy('day','desc');
      if(/^\d{4}-\d{2}-\d{2}$/.test(input.from||''))q=q.where('day','>=',input.from);
      if(/^\d{4}-\d{2}-\d{2}$/.test(input.to||''))q=q.where('day','<=',input.to);
      if(input.cursor){if(!validId(input.cursor))throw fail('Geçersiz sayfa.',400);const c=await activities.doc(input.cursor).get();if(c.exists)q=q.startAfter(c);}
      const snap=await q.limit(limit).get();return {activities:snap.docs.map(d=>publicActivity(d.id,d.data())),cursor:snap.docs.length===limit?snap.docs.at(-1).id:null};
    },
    async studentHistory(input={}){const key=String(input.student||'').trim();if(!key||key.length>120)throw fail('Öğrenci adı veya GM kodu giriniz.',400);const field=/^\d{8}$/.test(key)?'studentCode':'studentName';const rows=await applications.where(field,'==',key).limit(500).get();const apps=rows.docs.map(d=>({day:d.data().day,...publicApplication(d.id,d.data())}));return {applications:apps.sort((a,b)=>String(b.day).localeCompare(String(a.day))),limited:rows.docs.length===500};},
    async adminDetail(input) {if(!validId(input.activityId))throw fail('Geçersiz faaliyet.',400);const a=await activities.doc(input.activityId).get();if(!a.exists)throw fail('Faaliyet bulunamadı.',404);const rows=await applications.where('activityId','==',input.activityId).get();return {activity:publicActivity(a.id,a.data()),applications:rows.docs.map(d=>publicApplication(d.id,d.data()))};},
    async appendBreak(uid, input) {
      const type=input.type;
      if (!['short','long'].includes(type)) throw fail('Faaliyete yalnızca 15 veya 30 dakikalık normal mola eklenebilir.',400);
      const at=now(),day=currentDay(),ref=appRef(uid);
      const config=(await collection('sgmConfig').doc('settings').get()).data() || {};
      const duration=allowedBreakDuration(config,type);
      if (duration==null) throw fail('Mola ayarı geçersiz.');
      return applications.firestore.runTransaction(async tx=>{if(maintenanceGuard)await assertNotFrozen(tx,collection);
        const [appSnap,uSnap,deleted]=await Promise.all([tx.get(ref),tx.get(users.doc(uid)),tx.get(collection('sgmDeletedUsers').doc(uid))]);
        const a=appSnap.data(),u=uSnap.data();
        if (!appSnap.exists || a.status!=='approved' || a.day!==day || !uSnap.exists || deleted.exists || !eligible(u,at)) throw fail('Aktif ve onaylı faaliyet bulunamadı.');
        if (a.extraBreakType) throw fail('Bu faaliyete zaten bir mola eklendi. İkinci mola peş peşe eklenemez.');
        if (a.finishedAt || (a.startedAt && at>=Number(a.startedAt)+60*60000) || Number(a.endAt)<=at) throw fail('Faaliyet süresi sona ermiş; ek mola eklenemez.');
        const count=u.mergeDay===day?Number(u.mergeCount||0):0;
        const daily=dailyBreakState(u,config,at,day);
        if (count>=2) throw fail('Günlük iki birleştirme hakkınız doldu.');
        if (Number(daily.breaks?.[type]||0)<=0) throw fail('Bu normal mola hakkınız kalmadı.');
        const dRef=desks.doc(String(a.deskId)),dSnap=await tx.get(dRef),d=dSnap.data();
        if (!dSnap.exists || d.occupant!==uid || d.status!=='on_break' || d.breakType!=='activity' ||
            d.breakSessionId!==`activity-${ref.id}` || Number(u.activeDeskId)!==Number(a.deskId)) throw fail('Faaliyet masası artık aktif değil.');
        const endAt=d.activityManaged?ACTIVITY_HOLD_UNTIL:Number(d.breakEndTime)+duration*60000;
        tx.update(dRef,{breakEndTime:endAt,breakDurationMinutes:60+duration,activityExtraType:type,activityExtraMinutes:duration});
        tx.update(users.doc(uid),{breaks:{...daily.breaks,[type]:Number(daily.breaks[type])-1},
          breaksResetDate:daily.breaksResetDate,mergeDay:day,mergeCount:count+1,
          lastBreakSession:{...u.lastBreakSession,endAt}});
        tx.update(ref,{extraBreakType:type,extraMinutes:duration,endAt});
        log(tx,'activity_break_appended',{userId:uid,studentCode:a.studentCode,activityId:a.activityId,deskId:a.deskId,breakType:type,duration},at);
        return {endAt:d.activityManaged?(a.startedAt?Number(a.startedAt)+(60+duration)*60000:null):endAt,mergeRemaining:1-count,extraBreakType:type};
      });
    }
  };
}
