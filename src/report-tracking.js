// The report window is additive and uses server time. Old report records are not imported.
export const reportTrackingMinutes = (settings = {}, kind = 'received') => {
  const n = settings[kind === 'false' ? 'falseReportTrackingMinutes' : 'secondReportTrackingMinutes'];
  return Number.isSafeInteger(n) && n >= 1 && n <= 240 ? n : 30;
};
export function activeReportEntries(state, at, cutoff = 0) {
  return (Array.isArray(state?.entries) ? state.entries : []).filter(e =>
    typeof e.id === 'string' && Number(e.startedAt) > cutoff && Number(e.startedAt) <= at && Number(e.until) > at);
}
export function addReportEntry(state, {id, kind, at, settings, cutoff=0}) {
  const previous = activeReportEntries(state, at, cutoff).filter(e => e.id !== id);
  const entry = {id, kind, startedAt: at, until: at + reportTrackingMinutes(settings, kind) * 60000};
  return {entries: [...previous, entry], repeated: previous.length > 0, triggerIds: previous.map(e=>e.id), entry};
}
