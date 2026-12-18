import { createCloudActions } from '../src/cloud-transactions.js';

const getIstanbulDayKey = (date = new Date()) => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Istanbul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
};

export function createStudentDeskHandler({ authenticateStudent, createActions, autoReleaseBreak, recordOperation }) {
  return async function studentDeskHandler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return res.status(405).json({ ok: false });
    }

    let verifiedUid=null,verifiedAction=null;
    try {
      const uid = await authenticateStudent(req);
      if (!uid) return res.status(401).json({ ok: false, error: 'unauthenticated' });

      const { action, deskId, deviceId, qrCode, type, secondType, targetUserId, requestId, closingOnly, expectedDeadline } = req.body || {};
      // A legacy client may request recovery without a desk number. The
      // production implementation confines recovery to its authenticated account.
      if(action==='recover-stale'){
        const actions=await createActions();
        if(actions.frozenNow?.())return res.status(409).json({ok:false,error:'library_frozen',message:'Sistem geçici olarak donduruldu.'});
        if(typeof actions.recoverStale!=='function')return res.status(409).json({ok:false,message:'Masa kurtarma servisi kullanılamıyor.'});
        return res.status(200).json({ok:true,result:await actions.recoverStale({userId:uid})});
      }
      if (!['reserve', 'claim', 'cancel', 'expire', 'break-start', 'break-end', 'break-repair', 'report', 'verify', 'leave'].includes(action) ||
          !Number.isInteger(Number(deskId)) || Number(deskId) < 1 || Number(deskId) > 35 ||
          ['reserve', 'claim'].includes(action) &&
            (typeof deviceId !== 'string' || deviceId.length < 1 || deviceId.length > 180) ||
          ['claim', 'break-end', 'verify'].includes(action) && (typeof qrCode !== 'string' || qrCode.length < 1 || qrCode.length > 500) ||
          action === 'break-start' && (!['short', 'long', 'hourly'].includes(type) ||
            (secondType != null && !['short','long'].includes(secondType)) || requestId != null && (typeof requestId !== 'string' || requestId.length > 128)) ||
          action === 'report' && (typeof targetUserId !== 'string' || !targetUserId || targetUserId.includes('/') || targetUserId.length > 180)) {
        return res.status(400).json({ ok: false, error: 'invalid_request' });
      }

      verifiedUid=uid;verifiedAction=action;
      // Sunucuya ulaşan bir istekte zamanlayıcı gecikmişse önce süresi dolan molayı temizle.
      // Telefon kapalı olduğunda ayrı zamanlayıcı aynı işlemi yapar.
      const actions = await createActions();
      if (actions.frozenNow?.()) {
        if (action === 'expire' || closingOnly === true) return res.status(200).json({ok:true,result:null});
        return res.status(409).json({ok:false,error:'library_frozen',message:'Sistem geçici olarak donduruldu.'});
      }
      if (autoReleaseBreak && action !== 'expire' && action !== 'break-repair') {
        await autoReleaseBreak(Number(deskId));
      }
      // Tarayıcıdaki eski ayar/saat, açık kütüphanede otomatik iptal veya bırakma yapamaz.
      if (closingOnly === true && ['cancel', 'leave'].includes(action) && !actions.closedNow?.()) {
        return res.status(200).json({ ok: true, result: null });
      }
      // Kapanıştan sonra istekler ceza üretemez; cron masa oturumlarını cezasız kapatır.
      if (actions.closedNow?.()) {
        if (action === 'expire') return res.status(200).json({ ok: true, result: null });
        if (action !== 'cancel' && action !== 'leave') return res.status(409).json({ ok: false, error: 'library_closed', message: 'Kütüphane şu anda kapalı.' });
      }
      const input = { userId: uid, deskId: Number(deskId) };
      const result = action === 'expire'
        ? await actions.expireDesk(Number(deskId))
        : await actions[{
            'break-start': 'startBreak',
            'break-end': 'endBreak',
            'break-repair': 'repairInterruptedBreak',
            report: 'reportDesk',
            verify: 'verifyPresence',
            leave: 'leaveDesk'
          }[action] || action]({
            ...input,
            ...(action === 'cancel' && closingOnly === true ? { closingOnly: true, expectedDeadline } : {}),
            ...(action === 'leave' && actions.closedNow?.() ? { penaltyFree: true } : {}),
            ...(action === 'reserve' || action === 'claim' ? { deviceId } : {}),
            ...(action === 'claim' || action === 'break-end' || action === 'verify' ? { qrCode } : {}),
            ...(action === 'break-start' ? { type, secondType, requestId } : {}),
            ...(action === 'report' ? { targetUserId, supportsImmediate: req.body?.supportsImmediate === true } : {})
          });
      if (!result) return res.status(200).json({ ok: true, result: null });
      if(recordOperation && !result.alreadyApplied && ['claim','leave','break-end','verify','cancel'].includes(action) && !(action==='break-end'&&result.user?.lastBreakSession?.activityCooldownExempt!==undefined)) await recordOperation({action,actorId:uid,actorRole:'student',userId:uid,deskId:Number(deskId),reference:result.eventId||result.at||result.desk?.sessionStartTime});
      const sourceUser = result.user || null;
      const { pin: _pin, pushTokens: _pushTokens, ...user } = sourceUser || {};
      return res.status(200).json({
        ok: true,
        desk: result.desk,
        ...(sourceUser ? { user } : {}),
        deadline: result.deadline,
        at: result.at,
        waitMinutes: result.waitMinutes,
        immediate: result.immediate === true,
        leaveMode: result.mode,
        penaltyFree: result.penaltyFree === true,
        alreadyApplied: result.alreadyApplied === true,
        mode: result.mode,
        verified: result.verified === true,
        refunded: result.refunded === true,
        eventId: result.eventId
      });
    } catch (error) {
      if(recordOperation&&verifiedUid&&verifiedAction&&error.code!=='library_frozen'&&['claim','leave','break-start','break-end','report','verify'].includes(verifiedAction))await recordOperation({action:verifiedAction,actorId:verifiedUid,actorRole:'student',userId:verifiedUid,deskId:Number(req.body?.deskId),success:false,reference:Math.floor(Date.now()/60000)});
      if (error.code?.startsWith('auth/')) {
        return res.status(401).json({ ok: false, error: 'unauthenticated', message: 'Öğrenci oturumu doğrulanamadı. Yeniden giriş yapın.' });
      }
      if (error.code?.startsWith('firestore/') || error.code?.startsWith('app/') ||
          /^(unavailable|deadline-exceeded|aborted|resource-exhausted|ETIMEDOUT|ECONNRESET)$/.test(String(error.code || ''))) {
        console.error('Student desk action error:', error.code);
        return res.status(503).json({ ok: false, error: 'desk_action_unavailable', message: 'Masa işlemi sunucuya kaydedilemedi. Bağlantıyı kontrol edip tekrar deneyin.' });
      }
      return res.status(409).json({ ok: false, error: 'desk_action_rejected', message: error.message || 'Masa işlemi reddedildi.' });
    }
  };
}

export { getIstanbulDayKey };
