// Camera lifecycle only. QR payloads and server validation remain unchanged.
export function qrCameraError(error) {
  const message = `${error?.name || ''} ${error?.message || error || ''}`;
  if (/NotAllowed|PermissionDenied|permission|izin|denied|dismissed/i.test(message)) return 'Kamera izni verilmedi. Tarayıcının site ayarlarından kamera iznini açıp tekrar deneyin.';
  if (/NotFound|DevicesNotFound|Overconstrained|no camera|no device|requested device/i.test(message)) return 'Uygun kamera bulunamadı. Kamerası olan bir cihazdan tekrar deneyin.';
  if (/NotReadable|TrackStart|could not start|in use|busy/i.test(message)) return 'Kamera açılamadı. Kamerayı kullanan diğer uygulamaları kapatıp tekrar deneyin.';
  if (/secure|https|SecurityError/i.test(message)) return 'Kamera için güvenli (HTTPS) bağlantı gerekiyor. Uygulamayı normal tarayıcınızdan açın.';
  return 'Kamera başlatılamadı. Kamerayı kapatıp tekrar deneyin veya tarayıcı kamera ayarlarını kontrol edin.';
}

// Serialize start/stop so reopening never races a previous permission prompt or stop.
export function createQrCameraQueue({ loadEngine, createHost, onStatus, onDecode, onError, timeoutMs = 20000 }) {
  let tail = Promise.resolve();
  let active = null;
  return {
    start() {
      active?.cancel();
      let canceled = false, delivered = false, timer, scanner, host, started = false;
      let release;
      const released = new Promise(resolve => { release = resolve; });
      const session = { cancel() { canceled = true; clearTimeout(timer); release(); } };
      active = session;
      const status = value => { if (!canceled) onStatus(value); };
      const fail = message => { if (!canceled) onError(message); };
      status('loading');
      timer = setTimeout(() => {
        fail('Kamera henüz açılamadı. Varsa kamera izin penceresini yanıtlayın. Ardından tekrar deneyin.');
      }, timeoutMs);
      const run = async () => {
        try {
          if (canceled) return;
          let Engine;
          try { Engine = await loadEngine(); if (typeof Engine !== 'function') throw new Error('QR motoru hazır değil'); }
          catch (error) { console.warn('QR motoru:', error?.name || 'load_error'); fail('QR motoru başlatılamadı. Kamera işlemini tekrar deneyin. Sorun sürerse, aktif sürelerinizi kontrol ederek sayfayı yenileyin.'); return; }
          if (canceled) return;
          status('starting');
          host = createHost();
          if (!host) return;
          scanner = new Engine(host.id);
          await scanner.start(
            { facingMode: 'environment' },
            { fps: 10, qrbox: (w, h) => { const size = Math.max(1, Math.min(220, Math.floor(Math.min(w, h) * 0.85))); return { width: size, height: size }; } },
            text => {
              if (canceled || delivered) return;
              delivered = true;
              session.cancel();
              onDecode(text);
            },
            () => {}
          );
          started = true;
          clearTimeout(timer);
          status('scanning');
          await released;
        } catch (error) {
          fail(qrCameraError(error));
        } finally {
          clearTimeout(timer);
          if (scanner) {
            // Even when the permission prompt resolves after closing, stop the old camera.
            try { if (started || scanner.isScanning) await scanner.stop(); } catch (error) { console.warn('QR kamera durdurma:', error); }
            // Last-resort cleanup of only this session's video streams if start/stop fails.
            for (const video of host?.querySelectorAll?.('video') || []) {
              for (const track of video.srcObject?.getTracks?.() || []) { try { track.stop(); } catch {} }
            }
            try { scanner.clear(); } catch (error) { console.warn('QR kamera temizleme:', error); }
          }
          host?.remove();
          if (active === session) active = null;
        }
      };
      tail = tail.then(run, run);
      return session.cancel;
    },
    cancel() { active?.cancel(); }
  };
}
