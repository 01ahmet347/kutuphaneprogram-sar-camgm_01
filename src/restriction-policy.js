// Yönetici kısıtı kaldırdıktan önceki ihlaller arşivde kalır; yeni bir
// 7 günlük kısıt hesabına tekrar eklenmez.
export const RESTRICTION_WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export function countRecentUnpardonedViolations(user, at = Date.now()) {
  const clearedAt = Number(user?.restrictionClearedAt || 0);
  return (Array.isArray(user?.violationHistory) ? user.violationHistory : [])
    .filter(time => Number.isFinite(Number(time)) && Number(time) > Math.max(at - RESTRICTION_WEEK_MS, clearedAt) && Number(time) <= at).length;
}

export function violationPolicyPatch(user, deskId, at, dayKey) {
  const history = [...(Array.isArray(user.violationHistory) ? user.violationHistory : []), at];
  const recent = countRecentUnpardonedViolations({ ...user, violationHistory: history }, at);
  const date = dayKey(new Date(at));
  return {
    violationHistory: history,
    restrictedUntil: recent >= 2
      ? Math.max(Number(user.restrictedUntil || 0), at + RESTRICTION_WEEK_MS)
      : Number(user.restrictedUntil || 0),
    restrictionReason: recent >= 2
      ? 'Son 7 gün içinde iki ihlal: 7 gün kısıtlama'
      : user.restrictionReason || '',
    lostDeskDate: date,
    lostDeskIds: [...new Set([...(user.lostDeskDate === date ? user.lostDeskIds || [] : []), Number(deskId)])]
  };
}

// Ayrı bir masa erişim süresi: hesap kısıtı, mola ve aynı masa cezası değişmez.
export const DEFAULT_REPORT_DESK_WAIT_MINUTES = 20;
export function reportDeskWaitMinutes(settings = {}) {
  const value = settings.reportDeskWaitMinutes;
  return Number.isSafeInteger(value) && value >= 1 && value <= 240 ? value : DEFAULT_REPORT_DESK_WAIT_MINUTES;
}
export function reportDeskWaitRemaining(user, at = Date.now()) {
  const end = Number(user?.reportDeskWaitUntil || 0);
  return Number.isFinite(end) ? Math.max(0, end - at) : 0;
}
export function reportDeskWaitPatch(user, at, settings) {
  return { reportDeskWaitUntil: Math.max(at + reportDeskWaitMinutes(settings) * 60000, at + reportDeskWaitRemaining(user, at)) };
}
export function assertReportDeskAccess(user, at = Date.now()) {
  const remaining = reportDeskWaitRemaining(user, at);
  if (remaining > 0) throw Object.assign(new Error(`İhbar sonrası masa alma bekleme süreniz devam ediyor. Kalan süre: ${Math.ceil(remaining / 60_000)} dakika. Bu süre içinde hiçbir masa alınamaz.`), { status: 409, code: 'report_desk_wait' });
}

export function activeViolationExpiryDates(user, at=Date.now()) {
  const clearedAt=Number(user?.restrictionClearedAt||0);
  return (Array.isArray(user?.violationHistory)?user.violationHistory:[]).map(Number).filter(t=>Number.isFinite(t)&&t>Math.max(at-RESTRICTION_WEEK_MS,clearedAt)&&t<=at).sort((a,b)=>a-b).map(t=>({at:t,expiresAt:t+RESTRICTION_WEEK_MS}));
}
