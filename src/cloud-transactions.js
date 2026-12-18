import { hasCurrentOwnerSession, lastIstanbulClosingAt } from './desk-day-safety.js';
import { assertReportDeskAccess, reportDeskWaitPatch } from './restriction-policy.js';
import { activityCooldownExempt, breakGraceMs } from './activity-lifecycle.js';
import { releaseUserFromDesk, json } from './sync-core.js';
import { allowedBreakDuration, dailyBreakState, isHourlyBreakAvailable } from './break-policy.js';

// Web SDK: exists()
// Admin SDK: exists
const snapshotExists = snapshot =>
  typeof snapshot?.exists === 'function'
    ? snapshot.exists()
    : snapshot?.exists === true;

export function createCloudActions({
  db,
  runTransaction,
  ref,
  settings,
  dayKey,
  isRestricted,
  lostDeskToday,
  applyViolationPolicy,
  now = Date.now,
  reservationControl = false,
  reportTracking = null
}) {
  const userRef = id => ref('sgmUsers', id);
  const deskRef = id => ref('sgmDesks', id);
  const deletedRef = id => ref('sgmDeletedUsers', id);
  // Turkey has used UTC+03:00 year-round since 2016. No violation may be
  // created for an unresolved report after that day's 22:00 closing.
  const lastClosingAt = at => settings().openTime===settings().closeTime&&settings().openTime ? 0 : lastIstanbulClosingAt(at, settings().closeTime || '22:00');

  const requireUser = (snap, deleted) => {
    if (snapshotExists(deleted) || !snapshotExists(snap)) {
      throw new Error('Bu kullanıcı hesabı silinmiş.');
    }

    const user = snap.data();

    if (user.blocked || isRestricted(user, now())) {
      throw new Error('Hesabınız kısıtlı.');
    }

    return user;
  };

  const requireExistingUser = (snap, deleted) => {
    if (snapshotExists(deleted) || !snapshotExists(snap)) {
      throw new Error('Bu kullanıcı hesabı silinmiş.');
    }

    return snap.data();
  };

  const refreshDailyFields = user => {
    const today = dayKey();
    let next = user;

    const freshBreakState = dailyBreakState(user, settings(), now(), today);
    if (user.breaksResetDate !== today || (user.breaks?.hourly == null || !Number.isFinite(Number(user.breaks.hourly)))) {
      next = { ...next, ...freshBreakState };
    }

    if (user.violationsResetDate !== today) {
      next = {
        ...next,
        strikes: 0,
        violationsResetDate: today,
        dailyAccessVerifiedDate:
          user.dailyAccessVerifiedDate === today ? today : ''
      };
    }

    return next;
  };

  const checkDeskAccess = (user, id) => {
    assertReportDeskAccess(user, now());
    if (lostDeskToday(user, id)) {
      throw new Error(
        'İhlal nedeniyle kaybettiğiniz masayı bugün tekrar alamazsınız.'
      );
    }

    if (Number(user.deskReclaimDeskId || 0) === Number(id) && Number(user.deskReclaimAllowedAt || 0) > now()) {
      throw new Error(
        'Masa bırakma sonrası 30 dakikalık bekleme süreniz devam ediyor.'
      );
    }

  };

  const reserveOrClaim = (
    mode,
    { userId, deskId, deviceId, qrCode }
  ) =>
    runTransaction(db, async tx => {
      const lockRef = ref('sgmDeviceLocks', deviceId);

      const [uSnap, dSnap, tombstone, lockSnap] = await Promise.all([
        tx.get(userRef(userId)),
        tx.get(deskRef(deskId)),
        tx.get(deletedRef(userId)),
        tx.get(lockRef)
      ]);

      let user = refreshDailyFields(requireUser(uSnap, tombstone));
      checkDeskAccess(user, deskId);

      if (!snapshotExists(dSnap)) {
        throw new Error('Masa bulunamadı.');
      }

      const desk = dSnap.data();

      // Gün sonu/önceki sürüm kaynaklı yalnızca kullanıcı tarafında kalan
      // eski masa bağlantısı, yeni günün rezervasyonunu engellememeli.
      // GERÇEK bir masa oturumu varsa (ana kullanıcı veya misafir) korunur.
      if (user.activeDeskId) {
        const oldDeskSnap = Number(user.activeDeskId) === Number(deskId)
          ? dSnap
          : await tx.get(deskRef(user.activeDeskId));
        const oldDesk = snapshotExists(oldDeskSnap) ? oldDeskSnap.data() : null;
        if (oldDesk?.occupant !== userId && oldDesk?.guestOccupant !== userId) {
          user = {
            ...user,
            activeDeskId: null,
            activeDeskRole: null,
            adminDeskOverrideDeskId: null,
            adminDeskOverrideSessionStart: null
          };
        }
      }

      if (desk.status === 'disabled') {
        throw new Error('Bu masa kullanıma kapalı.');
      }

      if (mode === 'claim' && desk.qrCode !== qrCode) {
        throw new Error(
          'Bu masanın güncel QR kodunu okutmalısınız.'
        );
      }

      const lock = snapshotExists(lockSnap) ? lockSnap.data() : null;

      // Eski cihaz kilidi yerine bağlı masanın gerçek durumunu kontrol et.
      if (lock?.deskId && Number(lock.deskId) !== Number(deskId)) {
        const other = await tx.get(deskRef(lock.deskId));
        const value = snapshotExists(other) ? other.data() : null;

        if (
          (value?.ownerDeviceId === deviceId && value?.occupant) ||
          (
            value?.pendingDeviceId === deviceId &&
            value?.pendingOccupant &&
            Number(value.pendingDeskDeadline) > now()
          )
        ) {
          throw new Error(
            'Bu cihazda başka bir masa veya aktif rezervasyon var.'
          );
        }
      }

      if (
        user.activeDeskId &&
        Number(user.activeDeskId) !== Number(deskId)
      ) {
        throw new Error('Zaten aktif bir masanız var.');
      }

      if (
        user.pendingDeskId &&
        Number(user.pendingDeskId) !== Number(deskId) &&
        Number(user.pendingDeskDeadline) > now()
      ) {
        throw new Error(
          'Önce mevcut rezervasyonunuzu tamamlayın veya iptal edin.'
        );
      }

      if (
        mode === 'claim' &&
        desk.occupant === userId &&
        desk.ownerDeviceId === deviceId &&
        Number(user.activeDeskId) === Number(deskId)
      ) {
        if (json(user) !== json(uSnap.data())) {
          tx.set(userRef(userId), user);
        }

        return { desk, user, alreadyApplied: true };
      }

      if (desk.status !== 'available' || desk.occupant) {
        throw new Error('Masa başka bir kullanıcı tarafından alındı.');
      }

      if (
        desk.pendingOccupant &&
        desk.pendingOccupant !== userId &&
        Number(desk.pendingDeskDeadline) > now()
      ) {
        throw new Error('Masa başka bir öğrenci için rezerve edildi.');
      }

      let counterRef, counterPatch;
      if (reservationControl) {
        counterRef = ref('sgmReservationCounters', userId);
        const [counterSnap, policySnap] = await Promise.all([tx.get(counterRef), tx.get(ref('sgmConfig','reservationPolicy'))]);
        const saved = snapshotExists(counterSnap) ? counterSnap.data() : {};
        const counts = saved.day === dayKey() ? {...saved.counts} : {};
        const key = String(deskId);
        const rawLimit = policySnap.data()?.limit;
        const limit = Number.isSafeInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 100 ? rawLimit : 3;
        const existing = desk.pendingOccupant === userId && Number(desk.pendingDeskDeadline)>now();
        const legacy = desk.pendingOccupant === userId && Number(desk.pendingDeskDeadline)>0 && dayKey(new Date(Number(desk.pendingDeskDeadline)-300000))===dayKey();
        if (mode === 'reserve') {
          // Legacy active reservation is counted when first observed, without changing its deadline.
          const count = Math.max(0, Number(counts[key]) || 0, existing || legacy ? 1 : 0);
          if (!existing && count >= limit) {
            // Denied request and its audit event commit together; no student/desk writes.
            const at=now(), id=`reservation-limit-${userId}-${deskId}-${Math.floor(at/60000)}`;
            tx.set(ref('sgmAudit',id),{id,time:at,type:'REZERVASYON_LIMITI_ASILDI',message:`Masa ${deskId}: rezervasyon sınırı aşıldı (${count}/${limit}). İhlal uygulanmadı.`,actorId:userId,actorRole:'student',userId,deskId:Number(deskId),success:false,penaltyFree:true,detail:`${count}/${limit}`},{merge:true});
            return {reservationRejected:true};
          }
          counts[key] = existing ? count : count+1;
          counterPatch = {day:dayKey(),counts};
        } else counterPatch = {day:dayKey(),counts:{}};
      }
      let deadline = Number(desk.pendingDeskDeadline || 0);
      let nextDesk;
      let nextUser;

      if (mode === 'reserve') {
        if (desk.pendingOccupant !== userId || deadline <= now()) {
          deadline = now() + 5 * 60 * 1000;
        }

        nextDesk = {
          ...desk,
          pendingOccupant: userId,
          pendingDeskRole: 'owner',
          pendingDeskDeadline: deadline,
          pendingDeviceId: deviceId
        };

        nextUser = {
          ...user,
          pendingDeskId: Number(deskId),
          pendingDeskDeadline: deadline
        };
      } else {
        if (desk.pendingOccupant === userId && deadline > 0 && deadline <= now()) {
          throw new Error('Masa rezervasyonunuz sona ermiş. Masayı tekrar seçin.');
        }
        if (desk.pendingOccupant !== userId || !Number.isFinite(deadline) || deadline <= 0 ||
            Number(user.pendingDeskId) !== Number(deskId)) {
          throw new Error('Masa rezervasyon kaydınız bulunamadı veya iptal edilmiş. Masayı tekrar seçin.');
        }

        nextDesk = {
          ...desk,
          status: 'occupied',
          occupant: userId,
          ownerDeviceId: deviceId,
          sessionStartTime: now(),
          pendingOccupant: null,
          pendingDeskRole: null,
          pendingDeskDeadline: null,
          pendingDeviceId: null
        };

        nextUser = {
          ...user,
          activeDeskId: Number(deskId),
          activeDeskRole: 'owner',
          deviceId,
          lastActiveTime: now(),
          pendingDeskId: null,
          pendingDeskDeadline: null
        };
      }

      if (json(nextDesk) !== json(desk)) {
        tx.set(deskRef(deskId), nextDesk);
      }

      if (json(nextUser) !== json(user)) {
        tx.set(userRef(userId), nextUser);
      }

      if (counterRef && counterPatch) tx.set(counterRef,counterPatch);
      tx.set(lockRef, {
        userId,
        deskId: Number(deskId),
        day: dayKey(),
        deadline: mode === 'reserve' ? deadline : null
      });

      return { desk: nextDesk, user: nextUser, deadline, at: now() };
    });

  return {
    reserve: async input => { const result=await reserveOrClaim('reserve',input); if(result?.reservationRejected)throw Object.assign(new Error('Şu anda bu masaya rezervasyon yapamazsınız. Lütfen başka bir masa seçiniz.'),{code:'reservation_limit'});return result; },

    claim: input => reserveOrClaim('claim', input),

    startBreak: ({ userId, deskId, type, secondType, requestId }) =>
      runTransaction(db, async tx => {
        const [uSnap, dSnap, tombstone] = await Promise.all([
          tx.get(userRef(userId)),
          tx.get(deskRef(deskId)),
          tx.get(deletedRef(userId))
        ]);

        const user = refreshDailyFields(requireExistingUser(uSnap, tombstone));

        if (!snapshotExists(dSnap)) {
          throw new Error('Masa bulunamadı.');
        }

        const desk = dSnap.data();
        const at = now();
        const breakCount = Number(user.breaks?.[type] || 0);
        // Aynı HTTP isteğinin yanıtı kaybolursa tekrar denemek hakkı ikinci kez düşürmez.
        if (requestId && desk.status === 'on_break' && desk.occupant === userId &&
            Number(user.activeDeskId) === Number(deskId) &&
            desk.breakSessionId === requestId) {
          return { desk, user, at: now(), alreadyApplied: true };
        }
        const privilegedDesk = Number(user.adminDeskOverrideDeskId) === Number(deskId) &&
          Number(user.adminDeskOverrideSessionStart) === Number(desk.sessionStartTime);
        if ((user.blocked || isRestricted(user, at)) && !privilegedDesk) {
          throw new Error('Hesabınız kısıtlı.');
        }

        if (
          Number(user.activeDeskId) !== Number(deskId) ||
          desk.occupant !== userId ||
          desk.status !== 'occupied'
        ) {
          throw new Error(
            'Mola başlatmak için masanızda aktif olmalısınız.'
          );
        }

        if (!['short', 'long', 'hourly'].includes(type) || breakCount <= 0 ||
            (type === 'hourly' && !isHourlyBreakAvailable(settings(), at))) {
          throw new Error('Bu mola hakkınız tükenmiş.');
        }

        const requiredWorkMs =
          Math.max(30, Number(settings().breakCooldown) || 30) *
          60 *
          1000;

        if (!activityCooldownExempt(user,deskId) && at - Number(user.lastActiveTime || 0) - (Number(user.maintenanceWorkPause?.anchor)===Number(user.lastActiveTime)?Number(user.maintenanceWorkPause?.ms)||0:0) < requiredWorkMs) {
          throw new Error(
            'Mola kullanabilmek için gerekli aktif çalışma süresi dolmadı.'
          );
        }

        const duration = allowedBreakDuration(settings(), type);

        if (duration === null) {
          throw new Error('Mola süresi ayarı geçersiz.');
        }
        // İki normal molayı tek işlemde birleştir; eski tekli mola akışı aynen korunur.
        const merging = secondType != null;
        const today = dayKey();
        const usedMerges = user.mergeDay === today ? Number(user.mergeCount || 0) : 0;
        if (merging && (!['short', 'long'].includes(type) || !['short', 'long'].includes(secondType) ||
            usedMerges >= 2 || Number(user.breaks?.[secondType] || 0) < (secondType === type ? 2 : 1))) {
          throw new Error('Günlük birleştirme hakkı veya normal mola bakiyesi yetersiz.');
        }
        const extraDuration = merging ? allowedBreakDuration(settings(), secondType) : 0;
        if (extraDuration === null) throw new Error('İkinci mola süresi ayarı geçersiz.');
        const totalDuration = duration + extraDuration;

        const nextDesk = {
          ...desk,
          status: 'on_break',
          breakEndTime: at + totalDuration * 60 * 1000, activityId:null, activityExtraType:null, activityManaged:false, activityStartedAt:null, activityExtraMinutes:0,
          breakStartedAt: at,
          breakType: type,
          breakOwnerId: userId,
          breakSessionId: requestId || `break-${deskId}-${at}`,
          breakDurationMinutes: totalDuration,
          breakMergedType: merging ? secondType : null
        };

        const nextUser = {
          ...user,
          breaks: {
            ...user.breaks,
            [type]: breakCount - 1 - (merging && secondType === type ? 1 : 0),
            ...(merging && secondType !== type ? {[secondType]: Number(user.breaks[secondType]) - 1} : {})
          },
          ...(merging ? {mergeDay:today,mergeCount:usedMerges+1} : {}),
          lastBreakSession: {
            id: nextDesk.breakSessionId, deskId: Number(deskId), type,
            mergedWith: merging ? secondType : null,
            startedAt: at, endAt: nextDesk.breakEndTime, status: 'active'
          }
        };

        tx.set(deskRef(deskId), nextDesk);
        tx.set(userRef(userId), nextUser);
        const log = ref('sgmAudit', `break-start-${nextDesk.breakSessionId}`);
        tx.set(log, { id: `break-start-${nextDesk.breakSessionId}`, time: at,
          type: 'MOLA_BASLATILDI_SUNUCU', deskId: Number(deskId), userId,
          actorId: userId, actorRole: 'student', success: true, verified: true,
          userInfo: String(user.name || '') + ' GM: ' + String(user.specialCode || ''),
          sessionId: nextDesk.breakSessionId, breakType: type, durationMinutes: totalDuration,
          mergedWith: merging ? secondType : null });

        return { desk: nextDesk, user: nextUser, at };
      }),

    // Sadece doğrulanabilir erken sistem kopmaları için tek seferlik iade.
    // QR dönüşü ve süre bitimi iade sebebi değildir.
    repairInterruptedBreak: ({ userId, deskId }) =>
      runTransaction(db, async tx => {
        const [uSnap, dSnap, deleted] = await Promise.all([
          tx.get(userRef(userId)), tx.get(deskRef(deskId)), tx.get(deletedRef(userId))
        ]);
        const user = requireExistingUser(uSnap, deleted);
        if (!snapshotExists(dSnap)) throw new Error('Masa bulunamadı.');
        const desk = dSnap.data();
        const last = user.lastBreakSession;
        const at = now();
        if (!last || last.status === 'refunded') return { desk, user, at, alreadyApplied: true };
        const sameSession = Number(user.activeDeskId) === Number(deskId) &&
          desk.occupant === userId && Number(last.deskId) === Number(deskId) &&
          (desk.breakSessionId === last.id || desk.breakSessionId == null) &&
          Number(last.startedAt) >= Number(desk.sessionStartTime || 0);
        const interruptedEarly = Number(last.endAt) > at &&
          (desk.status === 'occupied' ||
           desk.status === 'on_break' &&
             (!Number.isFinite(Number(desk.breakEndTime)) ||
              Number(desk.breakEndTime) < Number(last.startedAt) ||
              Math.abs(Number(desk.breakEndTime) - Number(last.endAt)) > 1000));
        if (!sameSession || !interruptedEarly || last.status !== 'active' ||
            user.breaksResetDate !== dayKey() ||
            !['short', 'long', 'hourly'].includes(last.type)) {
          throw new Error('Otomatik iade için doğrulanmış erken sistem hatası bulunamadı.');
        }
        const afterDesk = {
          ...desk, status: 'occupied', breakEndTime: null,
          breakSessionId: null, breakStartedAt: null, breakType: null,
          breakOwnerId: null, breakDurationMinutes: null, breakMergedType:null, activityId:null, activityExtraType:null
        };
        const afterUser = {
          ...user,
          breaks: { ...user.breaks,
            [last.type]: Number(user.breaks?.[last.type] || 0) + 1 + (last.mergedWith === last.type ? 1 : 0),
            ...(last.mergedWith && last.mergedWith !== last.type
              ? {[last.mergedWith]: Number(user.breaks?.[last.mergedWith] || 0) + 1} : {}) },
          ...(last.mergedWith && user.mergeDay === dayKey()
            ? {mergeCount:Math.max(0,Number(user.mergeCount||0)-1)} : {}),
          lastBreakSession: { ...last, status: 'refunded', refundedAt: at, refundReason: 'verified_early_interruption' }
        };
        tx.set(deskRef(deskId), afterDesk);
        tx.set(userRef(userId), afterUser);
        const log = ref('sgmAudit', `break-refund-${last.id}`);
        tx.set(log, { id: `break-refund-${last.id}`, time: at,
          type: 'MOLA_HATA_IADE_SUNUCU', deskId: Number(deskId), userId,
          sessionId: last.id, breakType: last.type, penaltyFree: true });
        return { desk: afterDesk, user: afterUser, at, refunded: true };
      }),

    endBreak: ({ userId, deskId, qrCode }) =>
      runTransaction(db, async tx => {
        const [uSnap, dSnap, tombstone] = await Promise.all([
          tx.get(userRef(userId)),
          tx.get(deskRef(deskId)),
          tx.get(deletedRef(userId))
        ]);

        const user = refreshDailyFields(
          requireExistingUser(uSnap, tombstone)
        );

        if (!snapshotExists(dSnap)) {
          throw new Error('Masa bulunamadı.');
        }

        const desk = dSnap.data();

        if (
          Number(user.activeDeskId) !== Number(deskId) ||
          desk.occupant !== userId ||
          desk.status !== 'on_break' ||
          desk.qrCode !== qrCode
        ) {
          throw new Error(
            'Moladan dönmek için kendi masanızın güncel QR kodunu okutmalısınız.'
          );
        }

        const at = now();
        if (!Number.isFinite(Number(desk.breakEndTime)) || Number(desk.breakEndTime||0)<=0 || Number(desk.breakEndTime || 0) + breakGraceMs(desk) <= at) {
          throw new Error('Mola süreniz doldu. Masanız otomatik boşaltma işlemine alındı.');
        }

        const activityAppId = desk.activityId && String(desk.breakSessionId||'').startsWith('activity-') ? String(desk.breakSessionId).slice(9) : null;
        const activityAppRef = activityAppId ? ref('sgmActivityApplications',activityAppId) : null;
        const activityApp = activityAppRef ? await tx.get(activityAppRef) : null;
        const isActivityReturn = Boolean(activityAppId && (desk.breakType==='activity'||desk.breakType==='activity_return'||desk.activityExtraType));
        const nextDesk = {
          ...desk,
          activityId:null,activityExtraType:null,activityManaged:false,activityStartedAt:null,activityExtraMinutes:0,
          status: 'occupied',
          breakEndTime: null,
          breakSessionId: null,
          breakStartedAt: null,
          breakType: null,
          breakOwnerId: null,
          breakDurationMinutes: null
        };

        const nextUser = {
          ...user,
          lastActiveTime: at,
          lastBreakSession: user.lastBreakSession?.id === desk.breakSessionId
            ? { ...user.lastBreakSession, status: 'returned', returnedAt: at, ...(isActivityReturn?{activityCooldownExempt:!desk.activityExtraType}: {}) }
            : user.lastBreakSession
        };

        tx.set(deskRef(deskId), nextDesk);
        tx.set(userRef(userId), nextUser);
        if(activityAppRef && snapshotExists(activityApp) && activityApp.data().userId===userId && activityApp.data().activityId===desk.activityId){
          tx.set(activityAppRef,{returnedAt:at,outcome:'returned'},{merge:true});
          const eventId=`activity-return-${desk.breakSessionId}`;
          tx.set(ref('sgmAudit',eventId),{id:eventId,time:at,type:'FAALIYET_QR_DONUS',actorId:userId,actorRole:'student',userId,deskId:Number(deskId),activityId:desk.activityId,userInfo:String(user.name||'')+' GM: '+String(user.specialCode||''),message:'Faaliyet oturumu QR ile sonlandırıldı.'});
        }
        return { desk: nextDesk, user: nextUser, at };
      }),

    reportDesk: ({ userId, deskId, targetUserId, supportsImmediate = true }) =>
      runTransaction(db, async tx => {
        const [
          reporterSnap,
          deskSnap,
          reporterDeleted,
          targetSnap,
          targetDeleted
        ] = await Promise.all([
          tx.get(userRef(userId)),
          tx.get(deskRef(deskId)),
          tx.get(deletedRef(userId)),
          tx.get(userRef(targetUserId)),
          tx.get(deletedRef(targetUserId))
        ]);

        const reporter = requireUser(reporterSnap, reporterDeleted);

        if (
          !settings().reportsEnabled ||
          reporter.canReport === false
        ) {
          throw new Error('İhbar etme yetkiniz kapalıdır.');
        }

        if (
          !snapshotExists(deskSnap) ||
          !snapshotExists(targetSnap) ||
          snapshotExists(targetDeleted)
        ) {
          throw new Error('Masa veya hedef kullanıcı bulunamadı.');
        }

        const desk = deskSnap.data();
        const target = targetSnap.data();
        const at = now();

        if (
          userId === targetUserId ||
          desk.occupant !== targetUserId ||
          desk.status !== 'occupied' ||
          !hasCurrentOwnerSession(desk, at, settings().closeTime || '22:00', settings().openTime || '07:00') ||
          Number(reporter.activeDeskId || 0) === Number(deskId) ||
          Number(target.activeDeskId || 0) !== Number(deskId)
        ) {
          throw new Error(
            'Masa durumu değişti veya bu kullanıcı için ihbar uygun değil.'
          );
        }

        const waitMinutes = 5; // Kesin kural: ihbar sonrası beş dakika.

        const eventId =
          `report-${deskId}-${at}-${Math.random().toString(36).slice(2, 9)}`;

        let nextDesk = {
          ...desk,
          status: 'reported',
          reportIssuedAt: at,
          reportVerifiedAt: null,
          reportEndTime: at + waitMinutes * 60 * 1000
        };

        const event = {
          id: eventId,
          time: at,
          type: 'İHBAR',
          message:
            `Masa ${deskId} ana kullanıcısı masada bulunmadığı gerekçesiyle ihbar edildi. Bildiren: ${String(reporter.name || '')} (${String(reporter.specialCode || '')})`,
          deskId: Number(deskId),
          userId: targetUserId,
          userInfo:
            `${String(target.name || '')}${target.specialCode ? ` (GM: ${target.specialCode})` : ''}`,
          actorFirebaseUid: userId,
          actorId: userId,
          actorInfo: String(reporter.specialCode || 'Öğrenci'),
          deviceInfo: String(reporter.deviceId || '')
        };

        const prepared = reportTracking ? await reportTracking.prepare({tx,ref,event,desk,target,reporter:{...reporter,id:userId},settings:settings(),at,supportsImmediate}) : null;
        if(prepared){
          if(prepared.release) nextDesk=prepared.release.nextDesk;
          else nextDesk={...nextDesk,reportReviewId:eventId};
          reportTracking.write({tx,ref,prepared,event,at});
        }
        if(!prepared?.release) tx.set(deskRef(deskId), nextDesk);
        tx.create(ref('sgmAudit', eventId), event);

        return {
          desk: nextDesk,
          user: prepared?.release?.nextUser || target,
          immediate: prepared?.plan.repeated === true,
          eventId,
          at,
          waitMinutes
        };
      }),

    verifyPresence: ({ userId, deskId, qrCode }) =>
      runTransaction(db, async tx => {
        const [uSnap, dSnap, tombstone] = await Promise.all([
          tx.get(userRef(userId)),
          tx.get(deskRef(deskId)),
          tx.get(deletedRef(userId))
        ]);

        const user = refreshDailyFields(
          requireExistingUser(uSnap, tombstone)
        );

        if (!snapshotExists(dSnap)) {
          throw new Error('Masa bulunamadı.');
        }

        const desk = dSnap.data();

        if (
          Number(user.activeDeskId) !== Number(deskId) ||
          desk.occupant !== userId ||
          desk.status !== 'reported' ||
          Number(desk.reportEndTime || 0) <= now() ||
          desk.qrCode !== qrCode
        ) {
          throw new Error(
            'Yalnızca kendi ihbar edilmiş masanızı QR ile doğrulayabilirsiniz.'
          );
        }

        const at = now();

        const nextDesk = {
          ...desk,
          status: 'occupied',
          reportEndTime: null,
          reportVerifiedAt: at
        };

        const nextUser = {
          ...user,
          lastActiveTime: at
        };

        tx.set(deskRef(deskId), nextDesk);
        tx.set(userRef(userId), nextUser);

        return { desk: nextDesk, user: nextUser, at };
      }),

    leaveDesk: ({ userId, deskId, penaltyFree = false }) =>
      runTransaction(db, async tx => {
        const [uSnap, dSnap, tombstone] = await Promise.all([
          tx.get(userRef(userId)),
          tx.get(deskRef(deskId)),
          tx.get(deletedRef(userId))
        ]);

        const user = refreshDailyFields(requireExistingUser(uSnap, tombstone));
        const desk = snapshotExists(dSnap) ? dSnap.data() : null;
        const at = now();
        const isOwner = desk?.occupant === userId;
        const isGuest = desk?.guestOccupant === userId;
        const linkedToRequestedDesk = Number(user.activeDeskId) === Number(deskId);
        const preserveNewerAssignment = Boolean(user.activeDeskId) && !linkedToRequestedDesk;

        if (!isOwner && !isGuest) {
          // 22:00 kapanışı, başka cihaz veya yeni gün nedeniyle masa artık
          // kullanıcıya ait değil. Başkasının masasına ASLA dokunma.
          if (!linkedToRequestedDesk) {
            return { desk, user, at, mode: 'already_not_here', alreadyApplied: true };
          }
          // Sadece hesapta kalmış eski referansı temizle; bu işlem gerçek masa
          // bırakma olmadığı için 30 dakikalık yeni bekleme süresi oluşturma.
          const nextUser = {
            ...user,
            activeDeskId: null,
            activeDeskRole: null,
            adminDeskOverrideDeskId: null,
            adminDeskOverrideSessionStart: null
          };
          tx.set(userRef(userId), nextUser);
          return { desk, user: nextUser, at, mode: 'stale_session_cleared', alreadyApplied: true };
        }

        if (
          isOwner && desk.status === 'reported' &&
          Number(desk.reportEndTime || 0) <= at
        ) {
          throw new Error(
            'Süreniz dolduğu için masa otomatik işlem bekliyor. Biraz sonra durumu yenileyin.'
          );
        }

        const pendingSnap =
          !preserveNewerAssignment && user.pendingDeskId &&
          Number(user.pendingDeskId) !== Number(deskId)
            ? await tx.get(deskRef(user.pendingDeskId))
            : null;

        let nextDesk;
        let promotedUser = null;
        let mode;

        if (isGuest) {
          // Mevcut/önceki sürümlerde oluşturulmuş misafir oturumu.
          // Ana kullanıcı ve onun masa oturumu aynen kalır.
          nextDesk = releaseUserFromDesk(desk, userId);
          mode = 'guest_left';
        } else if (desk.guestOccupant) {
          const guestSnap = await tx.get(userRef(desk.guestOccupant));
          promotedUser = snapshotExists(guestSnap) ? guestSnap.data() : null;

          if (promotedUser) {
            nextDesk = {
              ...desk,
              occupant: desk.guestOccupant,
              ownerDeviceId: promotedUser.deviceId || null,
              sessionStartTime: desk.guestSessionStartTime || at,
              status: 'occupied',
              breakEndTime: null,
              reportEndTime: null,
              reportIssuedAt: null,
              reportVerifiedAt: null,
              guestOccupant: null,
              guestSessionStartTime: null,
              guestBreakEndTime: null,
              guestReported: false,
              guestReportEndTime: null,
              guestReportIssuedAt: null,
              guestReportVerifiedAt: null,
              pendingOccupant: null,
              pendingDeskRole: null,
              pendingDeskDeadline: null,
              pendingDeviceId: null
            };
            mode = 'owner_promoted_guest';
          }
        }

        if (!nextDesk) {
          nextDesk = {
            ...desk,
            status: desk.status === 'disabled' ? 'disabled' : 'available',
            occupant: null,
            ownerDeviceId: null,
            sessionStartTime: null,
            breakEndTime: null,
            reportEndTime: null,
            reportIssuedAt: null,
            reportVerifiedAt: null,
            guestOccupant: null,
            guestSessionStartTime: null,
            guestBreakEndTime: null,
            guestReported: false,
            guestReportEndTime: null,
            guestReportIssuedAt: null,
            guestReportVerifiedAt: null,
            pendingOccupant: null,
            pendingDeskRole: null,
            pendingDeskDeadline: null,
            pendingDeviceId: null
          };
          mode = 'desk_empty';
        }

        const nextUser = {
          ...user,
          // Eski bir masanın kalıntısı kapatılıyorsa yeni masadaki aktif
          // oturuma ve yönetici istisnasına dokunma.
          activeDeskId: linkedToRequestedDesk ? null : user.activeDeskId,
          activeDeskRole: linkedToRequestedDesk ? null : user.activeDeskRole,
          adminDeskOverrideDeskId: linkedToRequestedDesk ? null : user.adminDeskOverrideDeskId,
          adminDeskOverrideSessionStart: linkedToRequestedDesk ? null : user.adminDeskOverrideSessionStart,
          pendingDeskId: preserveNewerAssignment ? user.pendingDeskId : null,
          pendingDeskDeadline: preserveNewerAssignment ? user.pendingDeskDeadline : null,
          lastActiveTime: preserveNewerAssignment || penaltyFree ? user.lastActiveTime : at,
          deskReleasedAt: penaltyFree ? user.deskReleasedAt || null : at,
          deskReclaimAllowedAt: penaltyFree ? user.deskReclaimAllowedAt || 0 : at + 30 * 60 * 1000,
          deskReclaimDeskId: penaltyFree ? user.deskReclaimDeskId || null : Number(deskId),
          gmDeskAccessAt: preserveNewerAssignment || penaltyFree ? user.gmDeskAccessAt : at
        };

        tx.set(deskRef(deskId), nextDesk);
        tx.set(userRef(userId), nextUser);

        if (promotedUser) {
          tx.set(userRef(desk.guestOccupant), {
            ...promotedUser,
            activeDeskId: Number(deskId),
            activeDeskRole: 'owner',
            lastActiveTime: at
          });
        }

        const changedDesks = [nextDesk];

        if (
          snapshotExists(pendingSnap) &&
          pendingSnap.data().pendingOccupant === userId
        ) {
          const cleanPending = {
            ...pendingSnap.data(),
            pendingOccupant: null,
            pendingDeskRole: null,
            pendingDeskDeadline: null,
            pendingDeviceId: null
          };
          tx.set(pendingSnap.ref, cleanPending);
          changedDesks.push(cleanPending);
        }

        return { desk: nextDesk, user: nextUser, desks: changedDesks, at, mode, penaltyFree };
      }),

    assign: ({ userId, deskId }) =>
      runTransaction(db, async tx => {
        const [u, d, tombstone] = await Promise.all([
          tx.get(userRef(userId)),
          tx.get(deskRef(deskId)),
          tx.get(deletedRef(userId))
        ]);

        // Yönetici gerçek hesabı atar; ceza geçmişini ve kısıtını silmez.
        const user = refreshDailyFields(requireExistingUser(u, tombstone));
        if (user.pendingApproval || user.formInfoRestricted) throw new Error('Hesabınız kısıtlı.');

        if (!snapshotExists(d)) {
          throw new Error('Masa bulunamadı.');
        }

        const desk = d.data();
        const at = now();

        // A successful assignment may have reached Firestore even if the HTTP reply was lost.
        if (Number(user.activeDeskId) === Number(deskId) && desk.occupant === userId) {
          return { user, desks: [desk], alreadyApplied: true };
        }

        assertReportDeskAccess(user, at);

        if (
          desk.status !== 'available' ||
          desk.occupant ||
          (
            desk.pendingOccupant &&
            desk.pendingOccupant !== userId &&
            Number(desk.pendingDeskDeadline) > at
          )
        ) {
          throw new Error(
            'Masa başka bir kullanıcı tarafından alındı veya rezerve edildi.'
          );
        }

        if (user.activeDeskId) {
          throw new Error('Kullanıcının aktif masası var.');
        }

        const oldPending =
          user.pendingDeskId &&
          Number(user.pendingDeskId) !== Number(deskId)
            ? await tx.get(deskRef(user.pendingDeskId))
            : null;

        const deviceLock = user.deviceId
          ? await tx.get(ref('sgmDeviceLocks', user.deviceId))
          : null;

        if (
          snapshotExists(deviceLock) &&
          Number(deviceLock.data().deskId) !== Number(deskId)
        ) {
          const other = await tx.get(
            deskRef(deviceLock.data().deskId)
          );

          const value = other.data();

          if (
            snapshotExists(other) &&
            (
              (
                value.occupant &&
                value.occupant !== userId &&
                value.ownerDeviceId === user.deviceId
              ) ||
              (
                value.pendingOccupant &&
                value.pendingOccupant !== userId &&
                value.pendingDeviceId === user.deviceId &&
                Number(value.pendingDeskDeadline) > at
              )
            )
          ) {
            throw new Error('Bu cihazda başka bir masa var.');
          }
        }

        const afterDesk = {
          ...desk,
          status: 'occupied',
          occupant: userId,
          ownerDeviceId: user.deviceId || null,
          sessionStartTime: at,
          pendingOccupant: null,
          pendingDeskRole: null,
          pendingDeskDeadline: null,
          pendingDeviceId: null,
          breakEndTime: null,
          reportEndTime: null,
          reportIssuedAt: null,
          reportVerifiedAt: null
        };

        const afterUser = {
          ...user,
          activeDeskId: Number(deskId),
          activeDeskRole: 'owner',
          pendingDeskId: null,
          pendingDeskDeadline: null,
          lastActiveTime: at,
          // Eski masa bırakma kuralını başka masalar için koru.
          adminDeskOverrideDeskId: Number(deskId),
          adminDeskOverrideSessionStart: at,
          gmDeskAccessAt:
            Math.max(at, Number(user.gmDeskAccessAt || 0) + 1)
        };

        const changedDesks = [afterDesk];

        if (
          snapshotExists(oldPending) &&
          oldPending.data().pendingOccupant === userId
        ) {
          const cleaned = {
            ...oldPending.data(),
            pendingOccupant: null,
            pendingDeskRole: null,
            pendingDeskDeadline: null,
            pendingDeviceId: null
          };

          tx.set(oldPending.ref, cleaned);
          changedDesks.push(cleaned);
        }

        tx.set(deskRef(deskId), afterDesk);
        tx.set(userRef(userId), afterUser);

        if (user.deviceId) {
          tx.set(ref('sgmDeviceLocks', user.deviceId), {
            userId,
            deskId: Number(deskId),
            day: dayKey(),
            deadline: null
          });
        }

        return { user: afterUser, desks: changedDesks };
      }),

    deleteUser: (userId, localDesks = []) =>
      runTransaction(db, async tx => {
        const [u, marker] = await Promise.all([
          tx.get(userRef(userId)),
          tx.get(deletedRef(userId))
        ]);

        const user = snapshotExists(u) ? u.data() : {};

        const ids = new Set(
          localDesks
            .filter(d =>
              [d.occupant, d.pendingOccupant, d.guestOccupant]
                .includes(userId)
            )
            .map(d => d.id)
        );

        [user.activeDeskId, user.pendingDeskId]
          .filter(Boolean)
          .forEach(id => ids.add(id));

        const snapshots = await Promise.all(
          Array.from(ids, id => tx.get(deskRef(id)))
        );

        const desks = [];

        snapshots.forEach(snap => {
          if (!snapshotExists(snap)) return;

          const before = snap.data();
          const after = releaseUserFromDesk(before, userId);

          if (json(before) !== json(after)) {
            tx.set(snap.ref, after);
            desks.push(after);
          }
        });

        if (!snapshotExists(marker)) {
          tx.set(deletedRef(userId), {
            id: userId,
            deletedAt: now()
          });
        }

        if (snapshotExists(u)) {
          tx.delete(userRef(userId));
        }

        return { userId, desks };
      }),

    expireDesk: deskId =>
      runTransaction(db, async tx => {
        const snap = await tx.get(deskRef(deskId));

        if (!snapshotExists(snap)) return null;

        const desk = snap.data();
        const at = now();

        let mode = null;
        let deadline = 0;
        let userId = null;

        if (
          desk.pendingOccupant &&
          Number(desk.pendingDeskDeadline) > 0 &&
          Number(desk.pendingDeskDeadline) <= at
        ) {
          mode = 'reservation';
          deadline = desk.pendingDeskDeadline;
          userId = desk.pendingOccupant;
        } else if (
          desk.status === 'reported' &&
          Number(desk.reportEndTime) > 0 &&
          Number(desk.reportEndTime) <= at
        ) {
          if (
            desk.reportIssuedAt &&
            Number(desk.reportVerifiedAt || 0) >=
              Number(desk.reportIssuedAt)
          ) {
            const after = {
              ...desk,
              status: 'occupied',
              reportEndTime: null,
              reportIssuedAt: null
            };

            tx.set(deskRef(deskId), after);

            return { desk: after, verified: true };
          }

          mode = 'report_timeout';
          deadline = desk.reportEndTime;
          userId = desk.occupant;
        }

        if (!mode || !userId) return null;

        const u = await tx.get(userRef(userId));
        let legacyCounter;
        if(reservationControl && mode==='reservation' && snapshotExists(u) && dayKey(new Date(Number(deadline)-300000))===dayKey()) {
          const counterRef=ref('sgmReservationCounters',userId), saved=(await tx.get(counterRef)).data()||{};
          const counts=saved.day===dayKey()?{...saved.counts}:{};
          if(!counts[String(deskId)]) legacyCounter={ref:counterRef,patch:{day:dayKey(),counts:{...counts,[String(deskId)]:1}}};
        }

        // Yönetici onayından ÖNCE başlatılan gecikmiş ihbar, onaydan sonra
        // ceza verip yeni/aktif masa oturumunu düşüremez.
        if (mode === 'report_timeout' && snapshotExists(u) &&
            Number(u.data().restrictionClearedAt || 0) > 0 &&
            Number(desk.reportIssuedAt || Number(deadline) - 300000) <= Number(u.data().restrictionClearedAt)) {
          const after = { ...desk, status: 'occupied', reportEndTime: null,
            reportIssuedAt: null, reportVerifiedAt: null };
          tx.set(deskRef(deskId), after);
          return { desk: after, user: u.data(), verified: true, mode: 'approval_grace', at };
        }

        const sessionStart = Number(desk.sessionStartTime || 0);
        const priorSession = Number.isFinite(sessionStart) && sessionStart > 0 && sessionStart <= lastClosingAt(at);
        if (mode === 'report_timeout' &&
            (priorSession || Number(desk.reportIssuedAt || Number(deadline) - 300000) < lastClosingAt(at))) {
          if (desk.guestOccupant && desk.guestOccupant !== userId) {
            // Do not evict or overwrite an independent legacy guest on a stale report.
            const after = {...desk,status:'occupied',reportEndTime:null,reportIssuedAt:null,reportVerifiedAt:null,reportReviewId:null};
            tx.set(deskRef(deskId),after);
            return {desk:after,user:snapshotExists(u)?u.data():null,mode:'closing_grace',at};
          }
          // A late cleanup must not convert a report cancelled at closing into a penalty.
          const after = {...releaseUserFromDesk(desk, userId),reportReviewId:null};
          const current = snapshotExists(u) ? u.data() : null;
          const next = current && Number(current.activeDeskId) === Number(deskId)
            ? { ...current, activeDeskId: null, activeDeskRole: null,
                adminDeskOverrideDeskId: null, adminDeskOverrideSessionStart: null }
            : current;
          tx.set(deskRef(deskId), after);
          if (current && json(next) !== json(current)) tx.set(userRef(userId), next);
          return { desk: after, user: next, mode: 'closing_grace', at };
        }

        const linkedReview = mode==='report_timeout' && reportTracking ? await reportTracking.readLinked(tx,ref,desk,userId) : null;
        let nextDesk = releaseUserFromDesk(desk, userId);
        let nextUser = snapshotExists(u)
          ? refreshDailyFields(u.data())
          : null;

        // Rezervasyon bitişi farklı bir aktif masa sahibini çıkarmamalı.
        if (mode === 'reservation') {
          nextDesk = {
            ...desk,
            pendingOccupant: null,
            pendingDeskRole: null,
            pendingDeskDeadline: null,
            pendingDeviceId: null
          };

          if (
            nextUser &&
            Number(nextUser.pendingDeskId) === Number(deskId)
          ) {
            nextUser = {
              ...nextUser,
              pendingDeskId: null,
              pendingDeskDeadline: null
            };
          }
        } else if (nextUser) {
          nextUser = {
            ...nextUser,
            activeDeskId: null,
            activeDeskRole: null,
            adminDeskOverrideDeskId: null,
            adminDeskOverrideSessionStart: null,
            strikes: Number(nextUser.strikes || 0) + 1,
            ...applyViolationPolicy(nextUser, deskId, at),
            ...reportDeskWaitPatch(nextUser, at, settings())
          };
        }

        if(linkedReview && nextUser)reportTracking.recordTimeout(tx,ref,linkedReview,u.data(),nextUser,at);
        if(legacyCounter)tx.set(legacyCounter.ref,legacyCounter.patch);
        tx.set(deskRef(deskId), nextDesk);

        if (nextUser && json(nextUser) !== json(u.data())) {
          tx.set(userRef(userId), nextUser);
        }

        if (mode !== 'reservation') {
          const message =
            `Masa ${deskId} ihbar QR ile doğrulanmadığı için boşaltıldı. Toplam ihlal: ${nextUser?.strikes || 0}`;

          const userInfo = nextUser
            ? `${String(nextUser.name || '')}${nextUser.specialCode ? ` (GM: ${nextUser.specialCode})` : ''}`
            : 'Kullanıcı bulunamadı';

          const audit = {
            id: `timeout-${deskId}-${mode}-${deadline}`,
            time: at,
            type: 'IHLAL',
            message,
            deskId: Number(deskId),
            userId,
            userInfo,
            actorId: 'SYSTEM',
            actorInfo: 'Sistem / Anonim'
          };

          tx.set(ref('sgmAudit', audit.id), audit, {
            merge: true
          });

          tx.set(
            ref('sgmViolations', `VIOL-${audit.id}`),
            {
              id: `VIOL-${audit.id}`,
              sourceLogId: audit.id,
              time: at,
              type: audit.type,
              message: audit.message,
              deskId: audit.deskId,
              userId: audit.userId,
              userInfo: audit.userInfo
            },
            { merge: true }
          );
        }

        return {
          desk: nextDesk,
          user: nextUser,
          mode,
          eventId: `timeout-${deskId}-${mode}-${deadline}`,
          at
        };
      })
  };
}