# İhbar sonrası tüm masalar için bekleme — 2026.12.16.2

Temel paket: Saricam_GM_2026-12-16_GUNCELLEME_TEST.zip. Önceki güncellemeler ve orijinal dosyalar korunmuştur.

## İşleyiş
- QR ile zamanında doğrulanmayan ve mevcut kod tarafından kesinleşen ihlal için sunucu, `reportDeskWaitUntil` alanına kesinleşme anından itibaren varsayılan 20 dakikalık bir bitiş zamanı yazar. Bu işlem mevcut ihlal/masa boşaltma işlemiyle aynı transaction içindedir.
- Öğrenci rezervasyon, QR ile masa alma ve YP manuel atama işlemleri sırasında bu bekleme sunucuda kontrol edilir. Öğrenci ekranında kalan süre gösterilir; masa seçim ve QR butonları devre dışı kalır. Diğer öğrenci işlemleri (mevcut hesap kısıtları dışında) etkilenmez.
- Mevcut aynı gün kaybedilen masayı tekrar alamama, normal masa bırakma/mola sonrası 30 dakika ve 7 günlük kısıtlama politikaları değiştirilmedi. Önceden mevcut yönetici atama istisnası, yeni tüm-masa beklemesi süresince kullanılamaz.
- YP > Sistem Ayarları > Boş Masa İhbarı > İhbar sonrası tüm masaları alamama süresi (dakika). 1–240 arası tam sayı. Ayar değişikliği yalnızca yeni kesinleşen ihlalleri etkiler, devam eden beklemeler uzatılmaz/kısaltılmaz. İlk kurulumda ayar yoksa 20 dakika kullanılır.
- Önceki ihlal geçmişinden geriye dönük bekleme üretilmez. Normal mola bitişi veya doğrulanan ihbar yeni bekleme başlatmaz. Yeni bekleme gerçek saat üzerinden işler; mevcut dondurma ve diğer zamanlayıcı mekanizmaları değiştirilmedi.
- Yeni koleksiyon, veri taşıma, otomatik oturum kapatma veya zorunlu sayfa yenileme eklenmedi. Mevcut oturumlar güncelleme nedeniyle silinmez. Canlı ortamda kesintisiz dağıtım doğrulanmadı.

## Yayın öncesi
1. Firebase verilerinin yedeğini alın; test ortamında `npm ci`, `npm test`, `npm run build` çalıştırın.
2. Güncellenen `firestore.rules` dosyası ile uygulama/API sürümünü uyumlu şekilde yayınlayın. Yeni alan eski yönetici sekmelerinin doğrudan yazmasına karşı korunmuştur. Yeni bekleme sunucu API'sinde de uygulanır.
3. YP ayarını ve gerçek öğrenci hesabında ihbar/QR/rezervasyon akışını test edin. Mümkünse canlı yayını kütüphane kapalıyken yapın.
4. Önceki paketin kurulum ve yayın kontrol notları geçerlidir. İhbarın kesinleşmesi önceki mevcut zaman aşımı kontrol akışına bağlıdır; bu güncellemede zamanlayıcı değiştirilmedi.

## Test
Yeni 5 test başarılı. Tam test: 227 toplam, 218 başarılı, 9 başarısız. Önceki ZIP aynı ortamda: 222 toplam, 213 başarılı, aynı 9 başarısız (6 eksik bağımlılık kaynaklı ve 3 mevcut sabah/ihbar kontrolü hatası). JSX ve değiştirilen JS dosyalarının sözdizimi kontrolü başarılı. Üretim derlemesi giriş/bağlantı kontrolünü geçti ancak Vite yüklü olmadığı için tamamlanamadı. Bu bir test sürümüdür; canlıya dağıtılmadı.
