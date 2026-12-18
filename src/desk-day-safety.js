// Günlük masa güvenliği: Türkiye saati 22:00 kesiti esas alınır.
// Kullanıcı hesabı, QR kodu, ihlal veya mola geçmişi bu kontrollerle değiştirilmez.
import { lastConfiguredClosingAt } from './closing-visibility.js';
export function lastIstanbulClosingAt(at = Date.now(), closeTime = '22:00') {
  return lastConfiguredClosingAt(at, closeTime);
}

const validTime = value => Number.isFinite(Number(value)) && Number(value) > 0;

// Yalnızca sunucudan doğrulanan ve son kapanıştan sonra BAŞLAMIŞ ana oturum ihbar edilebilir.
export function hasCurrentOwnerSession(desk, at = Date.now(), closeTime = '22:00', openTime = '07:00') {
  const start = Number(desk?.sessionStartTime);
  return Boolean(desk?.occupant && validTime(start) &&
    (openTime===closeTime || start > lastIstanbulClosingAt(at, closeTime)) && start <= at);
}

// Bütün dolu/rezervasyon bağlantıları kesin olarak önceki kapanışa aitse
// cezasız temizlenebilir. Eksik/belirsiz zamanlı kayıtlar otomatik silinmez.
export function hasPreviousClosingSession(desk, at = Date.now(), closeTime = '22:00', openTime = '07:00') {
  if (!desk || openTime===closeTime) return false;
  const starts = [];
  if (desk.occupant) starts.push(desk.sessionStartTime);
  if (desk.guestOccupant) starts.push(desk.guestSessionStartTime);
  if (desk.pendingOccupant) starts.push(Number(desk.pendingDeskDeadline) - 5 * 60 * 1000);
  const cutoff = lastIstanbulClosingAt(at, closeTime);
  return starts.length > 0 && starts.every(start => validTime(start) && Number(start) <= cutoff);
}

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
    reportEndTime: null, reportVerifiedAt: null, reportReviewId: null
  };
}
