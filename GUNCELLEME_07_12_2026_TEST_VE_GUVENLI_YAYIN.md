# 7 Aralık 2026 – Sistem dondurma, rezervasyon limiti ve ihlal tarihleri
Sürüm: 2026.12.07.1 — **TEST adayı; canlıya yayınlanmadı.**

## Neler değişti?
- YP → Kayıtlı Kullanıcılar → Düzenle: aktif 7 günlük ihlallerin başlangıç ve bitiş tarihleri, mevcut kısıtlama bitişi. Tarihler Türkiye saatiyle; af ve geçmiş hesaplama politikası korunur.
- YP → Sistem Ayarları → Sistem Dondurma Yönetimi: aynı masa için rezervasyon sınırı (varsayılan 3, 1–100 tam sayı). Sınır öğrencinin arayüzünde veya API yanıtında gösterilmez. Başka bir masayı rezerve etmek sayacı sıfırlamaz; başarılı QR ile gerçek masa alımı veya İstanbul tarih değişimi sıfırlar. Mevcut rezervasyon yenilenmez/iptal edilmez; yeni limit bir sonraki yeni talepte geçerlidir. Aynı dakikadaki limit aşımları tek kayıtta birleştirilir. Mevcut genel masa seçim logları değişmemiştir; yeni limit logu yalnızca sınır aşımında yazılır.
- YP ve Lider paneli: dondurma/açma, neden ve işlem kayıtları. Aktif ihbarlar cezasız iptal edilir; eski loglar silinmez. Dondurma süresince masa işlemleri, yeni hesap oluşturma, ilgili lider/yönetici işlemleri, faaliyet değişiklikleri ve süreye bağlı otomatik masa düşürme engellenir. Öğrenci oturumu kapatılmaz. Giriş, mevcut Google Form yanıtlarının kaybolmaması için dış form doğrulaması ve bazı oturum/bildirim/geri bildirim yardımcı işlemleri genel olarak kapatılmaz. Dondurma ekranı öğrenci panelinde sunucu durumunu dinler. Açılışta kalan rezervasyon, mola/faaliyet, tekrar masa alma ve çalışma bekleme süreleri korunacak şekilde ilgili zaman alanları ayarlanır. Haftalık ceza takvimi uzatılmaz. Normal kapanış dondurmayı sona erdirir; kapanış kaçırılmışsa cron dondurulmuş eski oturumları cezasız toparlayabilir.

## Veri güvenliği ve geçiş
- `sgmConfig/maintenance` ve `sgmConfig/reservationPolicy` yeni, sunucuya ait belgelerdir. `sgmReservationCounters/{uid}` yeni, yalnızca sunucunun eriştiği sayaç belgesidir. Belge yokken dondurma kapalı, limit 3 ve sayaç başlangıç kabul edilir. Bu nedenle geçişte toplu öğrenci yazımı yoktur. Aktif eski rezervasyon görülürse ilk hak olarak sayılır; önceden sona ermiş/iptal edilmiş ve artık bulunmayan rezervasyonların geçmişi güvenilir biçimde yeniden kurulmaz.
- PIN, özel kod, hesap, QR, ihlal geçmişi ve diğer koleksiyonlar için geçiş betiği yoktur. Sayaç değiştirmek yalnız yeni politika ve log belgesini yazar. Dondurma/açma işlemleri transaction ile gerçekleştirilir. 450 yazı koruması aşıldığında açma işlemi topluca reddedilir, parçalı güncelleme yapılmaz.
- Firestore kuralları güncellendi. Yeni sayaç ve yönetim alanlarını eski/yetkisiz istemci yazımından korur. Mevcut veri yolu, Firebase proje/App ID, Vercel secret ayarları ve API dosyalarının sayısı korunur. Yeni Vercel fonksiyonu eklenmedi.
- Dondurma açıklamasına kişisel öğrenci bilgisi yazmayın; açıklama öğrenci ekranında görünür. Testte gerçek öğrenci bilgisi kullanılmadı.

## Test sonucu
Orijinal ZIP: 198 test sonucu; 189 geçti, 9 başarısız. Yeni ZIP: 211 test sonucu; 202 geçti, aynı 9 başarısız. Eklenen 13 test geçti. Yeni özellikler ve yakın regresyon testlerinden oluşan 23 testin tamamı geçti. JavaScript `node --check`, JSX sözdizimi denetimi ve uygulama giriş/API bağlantı kontrolü geçti. Bunlar canlı Firestore, gerçek eşzamanlı cihaz, FCM, kurallar emülatörü veya üretim derlemesi testi değildir.

Altı test dosyası çalışmadı: beşi `firebase-admin`, biri `sucrase` bağımlılığı eksik. `npm run build` de `vite` bulunamadığı için tamamlanamadı. Kaynak ZIP'te de başarısız olan üç sabah güvenliği senaryosu (eski oturuma ihbar, eski oturumda ihbar süresi dolumu, recover-stale endpoint) bu güncellemenin kapsamı dışında bırakıldı. Bu üç hata çözülmeden ve gerçek testler yapılmadan canlı yayın önerilmez. Özellikle eski oturuma haksız ihlal riski için ayrı doğrulama/düzeltme gereklidir.

## Güvenli yayın kontrol listesi
1. Bu ZIP'i üretime değil, ayrı test projesine çıkarın. Mevcut canlı Vercel deployment ve Git commit'ini saklayın.
2. Mevcut Firebase proje/App ID değerlerini kontrol edin, hassas yedeği yalnızca güvenli yerel konuma alın. Örnek: `node scripts/backup-firestore.mjs /guvenli/sgm-2026-12-07.json` (Admin SDK ortam değişkenleri ayarlanmış olmalıdır). Yedeği paylaşmayın veya Git'e yüklemeyin.
3. `npm ci`, `npm test`, `npm run build` çalıştırın. Önceki sabah güvenliği hatalarını giderin veya mevcut çalışan üretim sürümüyle doğrulanmış güvenli çözümü birleştirin. Ayrı Firebase test projesi / emülatöründe kuralları doğrulayın.
4. Test ortamında iki öğrenci ve iki cihazla aynı masa limitini, limit değişikliğini, aynı anda rezervasyonu, aktif eski rezervasyonu, giriş ve QR dönüşünü doğrulayın. YP dışındaki kullanıcının limit ayarını değiştiremediğini kontrol edin.
5. Aktif masa, aktif ihbar, mola, faaliyet ve rezervasyon varken lider/YP dondurma-açma, cron ve kapanış testleri yapın. Dondurma sırasında gelen eski istemci isteklerini de deneyin. Önceki ve sonraki verileri kıyaslayın.
6. Canlıya geçmeye karar verirseniz kütüphane kapalıyken ve dondurma kapalıyken, önce test edilmiş Firestore rules ve API/arayüz güncellemesini koordineli yayınlayın. Yanlış Firebase App ID veya proje kullanmayın. Mevcut aktif oturumları toplu silmeyin. Cron secret ve kapanış zamanlayıcısını doğrulayın.
7. Geri dönüş gerekirse önce dondurmanın kapalı olduğunu doğrulayın; önceki dağıtımı geri yükleyin. Yeni sayaç belgelerini veya kullanıcı kayıtlarını silmeyin. Yedeği otomatik geri basmayın; bu, arada yapılan geçerli kullanıcı işlemlerini kaybettirebilir.

**Canlı Firebase'e bu çalışma sırasında hiçbir bağlantı, veri yazma, silme veya dağıtım yapılmadı. Sıfır veri kaybı garantisi verilmez; bu bir test adayıdır.**
