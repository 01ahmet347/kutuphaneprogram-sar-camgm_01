import { recoverPreviousDayDesks } from '../server/morning-recovery.js';
import { prepareTrackedReport, writeTrackedReport, readLinkedReview, recordReportTimeout } from '../server/report-review.js';
import { assertNotFrozen, maintenanceRef } from '../server/maintenance-mode.js';
import { recordServerOperation } from '../server/management-v2.js';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { adminApp, dataCollection } from '../server/firebase-admin.js';
import { createStudentDeskHandler, getIstanbulDayKey } from '../server/student-desk.js';
import { createCloudActions } from '../src/cloud-transactions.js';
import { outsideLibraryHours } from '../server/daily-close.js';
import { violationPolicyPatch } from '../src/restriction-policy.js';
import { releaseExpiredBreaksForDesk } from '../server/break-auto-release.js';

const handler = createStudentDeskHandler({
  recordOperation: data=>recordServerOperation(dataCollection,data),
  autoReleaseBreak: deskId => releaseExpiredBreaksForDesk({ deskId, collection: dataCollection }),
  async authenticateStudent(req) {
    const token = /^Bearer\s+(.+)$/i.exec(
      req.headers?.authorization || ''
    )?.[1];

    if (!token) return null;

    const decoded = await getAuth(adminApp()).verifyIdToken(token);

    return decoded.role === 'student' ? decoded.uid : null;
  },

  async createActions() {
    const app = adminApp();
    const firestore = getFirestore(app);

    const settingsSnapshot = await dataCollection('sgmConfig')
      .doc('settings')
      .get();

    const settings = settingsSnapshot.data() || {};
    const maintenance = (await maintenanceRef(dataCollection).get()).data() || {};

    const ref = (bucket, id) =>
      dataCollection(bucket).doc(String(id));

    const dayKey = at =>
      getIstanbulDayKey(at ? new Date(at) : new Date());

    // Arayüz ve sunucu aynı hesap kısıtlarını kontrol eder.
    const isRestricted = (user, at = Date.now()) =>
      user?.formInfoRestricted === true ||
      user?.blocked === true ||
      user?.pendingApproval === true ||
      Number(user?.restrictedUntil || 0) > at;

    const lostDeskToday = (user, deskId) =>
      user?.lostDeskDate === dayKey() &&
      (user?.lostDeskIds || []).includes(Number(deskId));

    const applyViolationPolicy = (user, deskId, at) =>
      violationPolicyPatch(user, deskId, at, dayKey);

    const actions = createCloudActions({
      db: firestore,
      runTransaction: (_db, callback) =>
        firestore.runTransaction(async tx => { await assertNotFrozen(tx,dataCollection); return callback(tx); }),
      reservationControl: true,
      reportTracking:{prepare:prepareTrackedReport,write:writeTrackedReport,readLinked:readLinkedReview,recordTimeout:recordReportTimeout},
      ref,
      settings: () => settings,
      dayKey,
      isRestricted,
      lostDeskToday,
      applyViolationPolicy
    });

    return {
      ...actions,
      recoverStale: ({userId}) => recoverPreviousDayDesks({collection:dataCollection,userId}),
      frozenNow: () => maintenance.frozen === true,
      closedNow: () => outsideLibraryHours(Date.now(), settings.openTime || '07:00', settings.closeTime || '22:00'),

      cancel: ({ userId, deskId, closingOnly = false, expectedDeadline }) =>
        firestore.runTransaction(async tx => {
          await assertNotFrozen(tx,dataCollection);
          const userRef = ref('sgmUsers', userId);
          const deskRef = ref('sgmDesks', deskId);

          const [userSnapshot, deskSnapshot, configSnapshot] = await Promise.all([
            tx.get(userRef),
            tx.get(deskRef),
            ...(closingOnly ? [tx.get(ref('sgmConfig', 'settings'))] : [])
          ]);
          if (closingOnly) {
            const config = configSnapshot?.data() || {};
            if (!outsideLibraryHours(Date.now(), config.openTime || '07:00', config.closeTime || '22:00')) return null;
          }

          if (!userSnapshot.exists || !deskSnapshot.exists) {
            throw new Error('Rezervasyon bulunamadı.');
          }

          const user = userSnapshot.data();
          const desk = deskSnapshot.data();
          // Gecikmiş otomatik kapanış isteği daha yeni bir rezervasyonu iptal edemez.
          if (closingOnly && (!Number(expectedDeadline) || Number(desk.pendingDeskDeadline) !== Number(expectedDeadline) ||
              Number(user.pendingDeskDeadline) !== Number(expectedDeadline))) return null;

          if (
            desk.pendingOccupant !== userId ||
            Number(user.pendingDeskId) !== Number(deskId)
          ) {
            throw new Error(
              'Bu masa için iptal edilebilir rezervasyonunuz yok.'
            );
          }

          if(dayKey(Number(desk.pendingDeskDeadline)-300000)===dayKey()) {
            const counterRef=ref('sgmReservationCounters',userId), saved=(await tx.get(counterRef)).data()||{};
            const counts=saved.day===dayKey()?{...saved.counts}:{};
            if(!counts[String(deskId)])tx.set(counterRef,{day:dayKey(),counts:{...counts,[String(deskId)]:1}});
          }
          const nextDesk = {
            ...desk,
            pendingOccupant: null,
            pendingDeskRole: null,
            pendingDeskDeadline: null,
            pendingDeviceId: null
          };

          const nextUser = {
            ...user,
            pendingDeskId: null,
            pendingDeskDeadline: null
          };

          tx.set(deskRef, nextDesk);
          tx.set(userRef, nextUser);

          return {
            desk: nextDesk,
            user: nextUser
          };
        })
    };
  }
});

export default handler;