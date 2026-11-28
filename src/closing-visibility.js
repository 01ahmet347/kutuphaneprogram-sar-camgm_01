// Öğrenci ekranı ile sunucu aynı İstanbul çalışma saatlerini kullanır.
import { outsideLibraryHours, istanbulClock, parseMinutes } from './closing-schedule.js';
export function isIstanbulAfterClose(at = Date.now(), closeTime = '22:00', openTime = '07:00') {
  return outsideLibraryHours(at, openTime, closeTime);
}

// Tarayıcının saat dilimine bağımlı değildir; İstanbul UTC+03:00.
export function lastConfiguredClosingAt(at = Date.now(), closeTime = '22:00') {
  const minute = parseMinutes(closeTime, -1);
  if (minute < 0) return 0;
  const { dayKey } = istanbulClock(at);
  const closing = Date.parse(`${dayKey}T00:00:00+03:00`) + minute * 60000;
  return at >= closing ? closing : closing - 86400000;
}
