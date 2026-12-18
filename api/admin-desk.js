import { prepareTrackedReport, writeTrackedReport, cancelLinkedReport } from '../server/report-review.js';
import { assertNotFrozen } from '../server/maintenance-mode.js';
import { recordServerOperation } from '../server/management-v2.js';
import { getAuth } from 'firebase-admin/auth';
import { adminApp, dataCollection } from '../server/firebase-admin.js';
import { requireActiveAdmin } from '../server/admin-session.js';
import { outsideLibraryHours, closingDesk, closeLibraryDay } from '../server/daily-close.js';
import { userLinkPatch, releasedDeskUserPatch, publicUser, deskNeedsClosing } from '../server/desk-integrity.js';
import { createCloudActions } from '../src/cloud-transactions.js';
import { getIstanbulDayKey } from '../server/student-desk.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  const { action, deskId, userId, expectedOccupant, expectedSessionStartTime } = req.body || {};
  if (!['release', 'assign', 'repair', 'close_day', 'disable', 'enable', 'cancel_report', 'report'].includes(action) ||
      (!['repair', 'close_day'].includes(action) && (!Number.isInteger(deskId) || deskId < 1 || deskId > 35)) ||
      (action === 'assign' && (typeof userId !== 'string' || !userId || userId.includes('/') || userId.length > 180))) {
    return res.status(400).json({ ok: false, error: 'invalid_request' });
  }
  try {
    const token = /^Bearer\s+(.+)$/i.exec(req.headers?.authorization || '')?.[1];
    if (!token) return res.status(401).json({ ok: false });
    const admin = await getAuth(adminApp()).verifyIdToken(token);
    await requireActiveAdmin(admin);
    if (action === 'close_day') {
      // Admin onaylı manuel gün sonu işlemi de yalnızca yerel state'i değil,
      // masa ve öğrenci belgelerini tek Firestore transaction içinde temizler.
      const result = await closeLibraryDay({ force: true });
      if(result.closed)await recordServerOperation(dataCollection,{action,actorId:admin.uid,actorRole:'admin',reference:result.day});
      return res.status(200).json({ ok: true, result });
    }
    if (action === 'repair') {
      // Yalnızca boşa düşmüş bağlantılar; gerçek ana kullanıcı ve misafirler kalır.
      const firestore = dataCollection('sgmDesks').firestore;
      const result = await firestore.runTransaction(async tx => {
        await assertNotFrozen(tx,dataCollection);
        const [desks, users] = await Promise.all([
          tx.get(dataCollection('sgmDesks')), tx.get(dataCollection('sgmUsers'))
        ]);
        const deskMap = new Map(desks.docs.map(row => [String(row.id), row.data()]));
        const repaired = [];
        const at = Date.now();
        for (const row of users.docs) {
          const patch = userLinkPatch(row.data(), row.id, deskMap, at);
          if (!Object.keys(patch).length) continue;
          tx.set(row.ref, patch, { merge: true });
          repaired.push(publicUser({ ...row.data(), ...patch }, row.id));
        }
        if (repaired.length) {
          const auditRef = dataCollection('sgmAudit').doc(`admin-repair-${at}`);
          tx.create(auditRef, {
            id: auditRef.id, time: at, type: 'ADMIN_MASA_HESAP_ONARIMI',
            message: `${repaired.length} öğrencinin geçersiz masa/rezervasyon bağlantısı onarıldı.`,
            actorId: 'ADMIN', actorFirebaseUid: admin.uid, actorSessionId: admin.adminSessionId,
            repairedCount: repaired.length, penaltyFree: true
          });
        }
        return { repairedCount: repaired.length, users: repaired };
      });
      return res.status(200).json({ ok: true, ...result });
    }
    if (action === 'report') {
      const deskRef = dataCollection('sgmDesks').doc(String(deskId));
      const firestore = deskRef.firestore;
      const result = await firestore.runTransaction(async tx => {
        await assertNotFrozen(tx,dataCollection);
        const snap = await tx.get(deskRef);
        const desk = snap.data();
        if (!snap.exists || !desk?.occupant || desk.status !== 'occupied')
          throw Object.assign(new Error('Yalnızca normal dolu masalar ihbar edilebilir; mola ve faaliyet masaları korunur.'),{status:409});
        if (String(desk.occupant) !== String(expectedOccupant || '') ||
            Number(desk.sessionStartTime || 0) !== Number(expectedSessionStartTime || 0))
          throw Object.assign(new Error('Masa oturumu değişti. Listeyi yenileyin.'),{status:409});
        const userSnap = await tx.get(dataCollection('sgmUsers').doc(desk.occupant));
        const deletedSnap = await tx.get(dataCollection('sgmDeletedUsers').doc(desk.occupant));
        if (!userSnap.exists || deletedSnap.exists || Number(userSnap.data().activeDeskId)!==deskId)
          throw Object.assign(new Error('Aktif kullanıcıyla masa eşleşmiyor.'),{status:409});
        const at = Date.now(), eventId = `admin-report-${deskId}-${at}-${Math.random().toString(36).slice(2,10)}`;
        const event={id:eventId,time:at,type:'İHBAR',deskId,userId:desk.occupant,
          message:`Masa ${deskId} için yetkili yönetici boş masa ihbarı başlattı.`,
          actorId:'ADMIN',actorFirebaseUid:admin.uid,actorSessionId:admin.adminSessionId,actorInfo:'Yönetici'};
        const ref=(b,i)=>dataCollection(b).doc(String(i));
        const prepared=await prepareTrackedReport({tx,ref,event,desk:{...desk,id:deskId},target:userSnap.data(),reporter:null,settings:{},at,supportsImmediate:req.body?.supportsImmediate===true});
        const nextDesk=prepared.release?.nextDesk||{...desk,status:'reported',reportIssuedAt:at,reportVerifiedAt:null,reportEndTime:at+300000,reportReviewId:eventId};
        writeTrackedReport({tx,ref,prepared,event,at});
        if(!prepared.release)tx.update(deskRef,{status:'reported',reportIssuedAt:at,reportVerifiedAt:null,reportEndTime:at+300000,reportReviewId:eventId});
        tx.create(ref('sgmAudit',eventId),event);
        return {desks:[{...nextDesk,id:deskId}],targetUserId:desk.occupant,eventId,waitMinutes:5,immediate:prepared.plan.repeated};
      });
      return res.status(200).json({ok:true,...result});
    }
    if (action === 'assign') {
      const settingsSnapshot = await dataCollection('sgmConfig').doc('settings').get();
      const settings = settingsSnapshot.data() || {};
      if (outsideLibraryHours(Date.now(), settings.openTime || '07:00', settings.closeTime || '22:00')) return res.status(409).json({ ok: false, message: 'Kütüphane kapalıyken masa atanamaz.' });
      const firestore = dataCollection('sgmDesks').firestore;
      const actions = createCloudActions({
        db: firestore, runTransaction: (_db, callback) => firestore.runTransaction(async tx=>{await assertNotFrozen(tx,dataCollection);return callback(tx);}),
        ref: (bucket, id) => dataCollection(bucket).doc(String(id)),
        settings: () => settings, dayKey: () => getIstanbulDayKey(),
        isRestricted: user => user.formInfoRestricted || user.blocked || user.pendingApproval || Number(user.restrictedUntil || 0) > Date.now(),
        lostDeskToday: () => false, applyViolationPolicy: () => ({})
      });
      const assigned = await actions.assign({ userId, deskId });
      if(!assigned.alreadyApplied)await recordServerOperation(dataCollection,{action,actorId:admin.uid,actorRole:'admin',userId,deskId,reference:assigned.at||assigned.desk?.sessionStartTime});
      return res.status(200).json({ ok: true, ...assigned });
    }
    const deskRef = dataCollection('sgmDesks').doc(String(deskId));
    const result = await deskRef.firestore.runTransaction(async tx => {
        await assertNotFrozen(tx,dataCollection);
      // Masa zaten boş olsa bile ona bağlı eski öğrenci belgelerini ara.
      const [deskSnap, allUsers] = await Promise.all([
        tx.get(deskRef), tx.get(dataCollection('sgmUsers'))
      ]);
      if (!deskSnap.exists) throw Object.assign(new Error('Masa bulunamadı.'), { status: 404 });
      const desk = deskSnap.data();
      // Yeni atama araya girdiyse gecikmiş YP işlemi yeni kullanıcıyı çıkaramaz.
      if (expectedSessionStartTime !== undefined &&
          Number(desk.sessionStartTime || 0) !== Number(expectedSessionStartTime || 0) ||
          expectedOccupant !== undefined &&
          String(desk.occupant || '') !== String(expectedOccupant || '')) {
        throw Object.assign(new Error('Masa oturumu değişti. Güncel listeyi yenileyip yeniden deneyin.'), { status: 409 });
      }
      if (action === 'enable') {
        if (desk.occupant || desk.pendingOccupant || desk.guestOccupant)
          throw Object.assign(new Error('Dolu masa tekrar açılamaz.'), { status: 409 });
        const nextDesk = { ...desk, status: 'available' };
        tx.set(deskRef, nextDesk);
        return { desks: [nextDesk], users: [] };
      }
      if (action === 'cancel_report') {
        if (desk.status !== 'reported' || !desk.occupant)
          throw Object.assign(new Error('Güncel masada iptal edilecek ihbar yok.'), { status: 409 });
        await cancelLinkedReport(tx,(b,i)=>dataCollection(b).doc(String(i)),desk,Date.now());
        const nextDesk = { ...desk, status: 'occupied', reportEndTime: null,
          reportIssuedAt: null, reportVerifiedAt: null, reportReviewId:null };
        tx.set(deskRef, nextDesk);
        return { desks: [nextDesk], users: [] };
      }
      const updates = [];
      for (const snap of allUsers.docs) {
        const patch = releasedDeskUserPatch(snap.data(), deskId);
        if (Object.keys(patch).length) updates.push({ snap, patch });
      }
      const occupied = deskNeedsClosing(desk);
      if (action === 'disable' && desk.status === 'disabled' && !occupied && !updates.length) return { desks: [desk], users: [], alreadyApplied: true };
      if (action !== 'disable' && !occupied && !updates.length) {
        return { desks: [desk], users: [], user: null, alreadyApplied: true };
      }
      const at = Date.now();
      const nextDesk = { ...closingDesk(desk), ...(action === 'disable' ? { status: 'disabled' } : {}) };
      const users = [];
      for (const { snap, patch } of updates) {
        tx.set(snap.ref, patch, { merge: true });
        users.push(publicUser({ ...snap.data(), ...patch }, snap.id));
      }
      const auditRef = dataCollection('sgmAudit').doc(`admin-${action}-${deskId}-${at}`);
      if (occupied || action === 'disable') tx.set(deskRef, nextDesk);
      tx.create(auditRef, {
        id: auditRef.id, time: at, type: action === 'disable' ? 'ADMIN_MASA_KAPATMA' : 'ADMIN_MASA_BOSALTMA',
        message: `Masa ${deskId} yönetici onayıyla ${action === 'disable' ? 'kapatıldı' : 'cezasız boşaltıldı'}; ${updates.length} kullanıcı bağlantısı temizlendi.`,
        deskId, userId: desk.occupant || null,
        actorId: 'ADMIN', actorFirebaseUid: admin.uid,
        actorSessionId: admin.adminSessionId, penaltyFree: true
      });
      return { desks: [nextDesk], users, user: users[0] || null };
    });
    if(['enable','cancel_report'].includes(action)&&!result.alreadyApplied)await recordServerOperation(dataCollection,{action,actorId:admin.uid,actorRole:'admin',deskId});
    return res.status(200).json({ ok: true, ...result });
  } catch (error) {
    return res.status(error.status || (error.code?.startsWith('auth/') ? 401 : 503))
      .json({ ok: false, message: error.status ? error.message : 'Masa işlemi doğrulanamadı veya kaydedilemedi.' });
  }
}
