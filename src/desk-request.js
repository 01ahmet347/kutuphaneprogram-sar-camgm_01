// Leave is an idempotent server transaction. A second request is safe when
// mobile data drops after the first write but before the HTTP response.
const actionLabels = {
  reserve: 'Masa rezervasyonu', claim: 'Masa QR doğrulaması', cancel: 'Rezervasyon iptali',
  expire: 'Süre kontrolü', 'break-start': 'Mola başlatma', 'break-end': 'Moladan dönüş',
  'break-repair': 'Mola kontrolü', report: 'İhbar', verify: 'Masadayım doğrulaması', leave: 'Masa bırakma'
};
function transportError(action, error) {
  const label = actionLabels[action] || 'Masa işlemi';
  const reason = error?.name === 'AbortError' || error?.name === 'TimeoutError'
    ? 'Sunucu zamanında yanıt vermedi.' : 'Sunucuyla bağlantı kurulamadı.';
  return new Error(label + ' işleminin sonucu doğrulanamadı. ' + reason +
    (action === 'leave' ? ' Masa henüz boş kabul edilmiyor.' : action === 'break-end' ? ' Mola dönüşü sunucuda doğrulanmadan tamamlanmış sayılmaz. Kalan süreyi kontrol edin.' : '') +
    ' Güncel masa durumunu kontrol edip gerekirse tekrar deneyin.');
}
export async function requestStudentDesk({ action, input = {}, getToken, fetcher = fetch, timeoutMs = 12000 }) {
  const maxAttempts = action === 'leave' ? 2 : 1;
  let refreshToken = false;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let token;
    try { token = await getToken(refreshToken); } catch (error) {
      if (/network|timeout|unavailable/i.test(String(error?.code||''))) throw transportError(action,error);
      throw new Error('Öğrenci oturumu doğrulanamadı. Bağlantınızı ve mevcut oturumunuzu kontrol edin.');
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    let retry = false;
    try {
      const response = await fetcher('/api/student-desk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action, ...input }),
        signal: controller.signal,
        cache: 'no-store'
      });
      const payload = await response.json().catch(() => null);
      if (response.ok && payload?.ok === true) return payload.result === null ? null : payload;
      retry = action === 'leave' && attempt < maxAttempts - 1 && (response.status === 401 || response.status >= 500);
      refreshToken = response.status === 401;
      if (!retry) {
        const fallback = response.status === 401
          ? 'Öğrenci oturumu doğrulanamadı. Tekrar giriş yapıp deneyin.'
          : `Masa servisi HTTP ${response.status} döndürdü.`;
        throw new Error(payload?.message || fallback);
      }
    } catch (error) {
      if (!retry && (error?.name === 'AbortError' || error?.name === 'TimeoutError' || error instanceof TypeError)) {
        retry = action === 'leave' && attempt < maxAttempts - 1;
        if (!retry) throw transportError(action,error);
      } else if (!retry) throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
  throw new Error('Masa bırakma isteği sunucudan doğrulanamadı. Tekrar deneyin.');
}
