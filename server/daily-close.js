// Authenticated, penalty-free daily closing. Only called by cron, never from navigation.
// Printed QR codes, passwords, push tokens and historical violations are preserved.
import { dataCollection } from './firebase-admin.js';
import { deskNeedsClosing } from './desk-integrity.js';
import { allowedBreakCount } from '../src/break-policy.js';

import { closingDay, nextDay, istanbulClock } from '../src/closing-schedule.js';
export { closingDay, istanbulClock, afterClosing, outsideLibraryHours } from '../src/closing-schedule.js';

export function closingDesk(desk) {
  return {
    ...desk,
    status: desk.status === 'disabled' ? 'disabled' : 'available',
    occupant: null, ownerDeviceId: null, sessionStartTime: null,
    guestOccupant: null, guestSessionStartTime: null, guestBreakEndTime: null,
    guestReported: false, guestReportEndTime: null, guestReportIssuedAt: null,
    guestReportVerifiedAt: null,
    pendingOccupant: null, pendingDeskRole: null, pendingDeskDeadline: null,
    pendingDeviceId: null, breakEndTime: null, breakSessionId: null,
    breakStartedAt: null, breakType: null, breakOwnerId: null,
    breakDurationMinutes: null, activityId:null, activityExtraType:null, activityManaged:false, activityStartedAt:null, activityExtraMinutes:0, reportIssuedAt: null,
    reportEndTime: null, reportVerifiedAt: null
  };
}
export function closingUser(user) {
  return {
    ...user, activeDeskId: null, activeDeskRole: null,
    pendingDeskId: null, pendingDeskDeadline: null,
    adminDeskOverrideDeskId: null, adminDeskOverrideSessionStart: null
  };
}

export async function closeLibraryDay({ at: fixedAt, collection = dataCollection, force = false, settings } = {}) {
  const firestore = collection('sgmDesks').firestore;
  const settingsRef = collection('sgmConfig').doc('settings');
  const desksCol = collection('sgmDesks');
  const usersCol = collection('sgmUsers');
  return firestore.runTransaction(async tx => {
    const at = fixedAt ?? Date.now();
    // Saat ayarını aynı transaction içinde oku: yönetici saat değiştirirken
    // gecikmiş cron, yeni saatten önce aktif masaları boşaltamaz.
    const config = settings || (await tx.get(settingsRef)).data() || {};
    let day = closingDay(at, config);
    const maintenanceRef = collection('sgmConfig').doc('maintenance');
    const maintenance = (await tx.get(maintenanceRef)).data() || {};
    // If cron missed closing while frozen, no new sessions were allowed; safely recover it.
    if(!day && maintenance.frozen===true) {
      const clock=String(config.closeTime||'22:00');
      const today=Date.parse(`${istanbulClock(at).dayKey}T${clock}:00+03:00`);
      const last=at>=today?today:today-86400000;
      if(Number(maintenance.startedAt)>0 && last>=Number(maintenance.startedAt))day=closingDay(last,config);
    }
    if (!force && !day) return { closed: false, reason: 'before_close' };
    const closingKey = day || istanbulClock(at).dayKey;
    const nextKey = nextDay(closingKey);
    const nextMidday = Date.parse(`${nextKey}T12:00:00Z`);
    const marker = collection('sgmDailyClosures').doc(closingKey);
    const [previous, desks, users] = await Promise.all([
      tx.get(marker), tx.get(desksCol), tx.get(usersCol)
    ]);
    // All reads finish before any writes. No delete operations.
    const allDeskUpdates = desks.docs.filter(doc => deskNeedsClosing(doc.data()));
    const deskUpdates = allDeskUpdates.slice(0,100);
    const allUserDeskUpdates = users.docs.filter(doc => {
      const u = doc.data();
      return !!(u.activeDeskId || u.pendingDeskId || u.adminDeskOverrideDeskId);
    });
    const allBreakUpdates = users.docs.filter(doc => {
      const u = doc.data();
      return u.breaksResetDate !== nextKey || u.violationsResetDate !== nextKey || Number(u.strikes || 0) !== 0;
    });
    // Limit each atomic transaction; linked users first, then daily reset.
    // All chunks are executed only within the closing window (or the existing frozen recovery).
    const remainingDeskIds=new Set(allDeskUpdates.slice(deskUpdates.length).map(d=>String(d.id)));
    const eligibleUserDeskUpdates=allUserDeskUpdates.filter(d=>{
      const u=d.data();return ![u.activeDeskId,u.pendingDeskId,u.adminDeskOverrideDeskId].some(id=>remainingDeskIds.has(String(id)));
    });
    const budget=400-deskUpdates.length*2;
    const selectedUserIds=new Set(eligibleUserDeskUpdates.slice(0,budget).map(d=>d.id));
    for(const doc of allBreakUpdates){
      if(selectedUserIds.size>=budget&&!selectedUserIds.has(doc.id))continue;
      selectedUserIds.add(doc.id);
    }
    const userDeskUpdates=eligibleUserDeskUpdates.filter(d=>selectedUserIds.has(d.id));
    const breakUpdates=allBreakUpdates.filter(d=>selectedUserIds.has(d.id));
    const partial=deskUpdates.length<allDeskUpdates.length||userDeskUpdates.length<allUserDeskUpdates.length||breakUpdates.length<allBreakUpdates.length;
    if (previous.exists && previous.data()?.status==='completed' && !maintenance.frozen && !deskUpdates.length && !userDeskUpdates.length && !breakUpdates.length) {
      tx.set(marker,{lastCheckedAt:at},{merge:true});
      return { closed: false, reason: 'already_closed', day: closingKey, deskCount: 0, userCount: 0, breakUsersCount: 0 };
    }
    const userDeskIds = new Set(userDeskUpdates.map(doc => doc.id));
    const breakIds = new Set(breakUpdates.map(doc => doc.id));
    for (const doc of deskUpdates) tx.set(doc.ref, closingDesk(doc.data()));
    for (const doc of users.docs) {
      const u = doc.data();
      const patch = {};
      if (userDeskIds.has(doc.id)) Object.assign(patch, {
        activeDeskId: null, activeDeskRole: null, pendingDeskId: null, pendingDeskDeadline: null,
        adminDeskOverrideDeskId: null, adminDeskOverrideSessionStart: null
      });
      if (breakIds.has(doc.id)) Object.assign(patch, {
        breaks: { ...u.breaks,
          short: allowedBreakCount(config, 'short', nextMidday),
          long: allowedBreakCount(config, 'long', nextMidday),
          hourly: allowedBreakCount(config, 'hourly', nextMidday)
        },
        breaksResetDate: nextKey,
        violationsResetDate: nextKey,
        strikes: 0
      });
      if (Object.keys(patch).length) tx.set(doc.ref, patch, { merge: true });
    }
    for (const doc of deskUpdates) {
      const d = doc.data();
      const log = collection('sgmAudit').doc(`cron-close-${closingKey}-${doc.id}`);
      tx.set(log, {
        id: log.id, time: at, type: 'KAPANIS_MASA_OTOMATIK_BOSALTILDI',
        message: `Kapanışta Masa ${doc.id} cezasız otomatik boşaltıldı.`,
        deskId: Number(doc.id), userId: d.occupant || d.guestOccupant || d.pendingOccupant || null,
        actorId: 'SYSTEM', penaltyFree: true
      });
    }
    if(maintenance.frozen===true && !partial){
      tx.set(maintenanceRef,{frozen:false,endedAt:at,lastDurationMs:Math.max(0,at-Number(maintenance.startedAt||at))},{merge:true});
      const log=collection('sgmAudit').doc(`maintenance-close-${closingKey}`);
      tx.set(log,{id:log.id,time:at,type:'SISTEM_DONDURMA_KAPANIS',message:'Normal kapanış nedeniyle dondurma sona erdi.',actorId:'SYSTEM',actorRole:'system',penaltyFree:true});
    }
    const existing = previous.exists ? previous.data() : {};
    const deskCount = deskUpdates.length;
    const userCount = userDeskUpdates.length;
    const breakUsersCount = breakUpdates.length;
    tx.set(marker, {
      day: closingKey, closedAt: existing.closedAt || at,
      lastCheckedAt: at, deskCount: Number(existing.deskCount || 0) + deskCount,
      userCount: Number(existing.userCount || 0) + userCount,
      breakUsersCount: Number(existing.breakUsersCount || 0) + breakUsersCount,
      penaltyFree: true, status: partial?'partial':'completed',
      runCount: Number(existing.runCount || 0) + 1
    }, { merge: true });
    return { closed: true, partial, day: closingKey, deskCount, userCount, breakUsersCount, recovered: previous.exists };
  });
}
