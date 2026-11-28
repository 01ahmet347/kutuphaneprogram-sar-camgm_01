# 28 Kasım 2026 — kontrollü test paketi (canlı yayın için onaylanmamıştır)

## Önce güvenlik
- Bu kaynak ZIP'i canlı Firestore veritabanının yedeği değildir. Canlı veritabanına bağlanılmadı, veri yazılmadı/silinmedi, deploy yapılmadı.
- Baz sürüm: yüklenen 24 Kasım tarihli ZIP. Canlı GitHub/Vercel kodunun bu bazla aynı olduğu doğrulanmadı. Yeni commit varsa önce farkları birleştirin; ZIP'i doğrudan canlı repo üzerine yazmayın.
- SGM_ACTIVITY_V2 sunucu ortam değişkeni varsayılan olarak kapalıdır (yalnızca `true` yeni faaliyetleri V2 yapar). Eski faaliyetler ve önceden başlamış molalar mevcut davranışla tamamlanır. Yeni normal molaların 10 saniye toleransı da bayrak açıkken başlar. Raporlama ve geri bildirim ekranları ayrı olarak kullanılabilir; tüm paket yine de önce test edilmelidir.
- Mevcut Firebase proje/app ID, gizli anahtar, koleksiyon yolları, QR ve hesap bilgileri değiştirilmemelidir. Otomatik toplu geçiş/migrasyon yoktur. Yeni faaliyetler işaretlenir; eski aktif masalar tekrar yazılmaz.
- Bayrağı kapatmak yeni V2 oluşturmayı durdurur, başlamış V2 işlemleri sürer. V2 aktifken eski backend'e rollback yapılması güvenli kabul edilmez; önce tüm V2 faaliyet, ek mola ve dönüş oturumlarını güvenli biçimde tamamlayın. Eski istemcilerde sayaç farklı görünebilir; yeni özellik yalnızca istemciler yenilendikten sonra açılmalıdır.

## Test ve yayın sırası
1. Canlı depo commit'i ile ZIP bazını karşılaştır. Firebase verilerini güvenli bir dışa aktarma yöntemiyle yedekle, yedeği doğrula. Mevcut Vercel deployment kimliğini ve ayarlarını sakla. Canlı yedeği test ortamına doğrudan kişisel bilgilerle kopyalama; sentetik hesaplar kullan.
2. Ayrı test Firebase projesi ve Vercel Preview kullan; Preview ortam değişkenlerinin canlı Firebase'i göstermediğini ve cron URL'sinin canlıya gitmediğini doğrula. `npm ci`, `npm test`, `npm run build` çalıştır. Mevcut testlerdeki 9 sorunu aşağıdaki rapora göre çöz/tekrar test et.
3. Test Firestore kurallarını deploy et; yeni korunan alanlar/sgmActivityNotices koleksiyonu var. Gerçek Firebase transaction, öğrenci/lider/admin erişim ayrımı, eski açık sekme, kapanış, FCM ve iki eşzamanlı bitirme isteğini emülatör/test ortamında sınayın.
4. Preview ortamında SGM_ACTIVITY_V2=true ile 40/60/70/80/100 dk faaliyet, 15/30 dk ek mola, QR dönüş, 5 dk bekleme, 10 sn tolerans, arşiv ve dilek/şikayet testleri yapın. Aktif masa olmadan test etmeyin; sentetik aktif oturumların bozulmadığını da kontrol edin.
5. Canlıya ancak tüm testler geçip kütüphane kapandıktan ve aktif masa/faaliyet/rezervasyon kalmadıktan sonra yayınlayın. Önce bayrak kapalı; Firestore kuralları ve yeni backend/frontend uyumlu yayında doğrulandıktan ve eski sekmeler yenilendikten sonra bayrak açılır. Kullanıcılara zorunlu hesap silme/yeniden kayıt uygulanmaz.
6. Push ve otomatik masa süresi kontrolü mevcut `/api/cron-close?task=breaks` ve BREAK_CRON_SECRET ile çalışır; harici güvenilir dakika bazlı zamanlayıcı gerekiyor. GitHub Actions veya Vercel cron kesin saniye garantisi vermez. Bildirimin iletilmesi için FCM/VAPID/cihaz izinleri gerekir. Lider panelinden bildirim izni açılmalıdır. Push bildiriminde hassas öğrenci bilgileri bulunmaz. QR süre denetimi sunucu saatine bağlıdır.

## Yerel test sonucu
- Orijinal: 177 test kaydı, 168 başarılı, 9 başarısız.
- Güncellenen: 190 test kaydı, 181 başarılı, 9 başarısız. Yeni 13 faaliyet testi başarılı.
- Orijinalde de aynı başarısızlıklar vardı: firebase-admin/sucrase vb. bağımlılık eksikliği nedeniyle 6 test dosyası yüklenemedi; 3 morning-safety testinde davranış uyuşmazlığı. Bu üç eski güvenlik testi düzeltilmedi. Canlı yayın öncesi çözülmelidir.
- npm ci --offline: ENOTCACHED (bağımlılık paketleri önbellekte yok). Tam Vite/Vercel build, Firestore emülatör, gerçek FCM ve canlı entegrasyon doğrulanmadı. Dört değiştirilmiş JSX dosyasına TypeScript sözdizimi/transpile kontrolü uygulandı, hata yok. Vercel API dosyası sayısı 12.

## Kapsam sınırları
- Sistem denetim ekranı mevcut sgmAudit verilerini sayfalar; filtreler yüklenen sayfalara uygulanır. Eski kayıtlarda rol ve diğer alanlar eksik olabilir. Mevcut istemci kaynaklı loglar tek başına bağımsız işlem kanıtı değildir. Bütün eski yönetim yollarının önce/sonra detayları veya başarısız işlem audit'i henüz kapsamlı biçimde sunucuya taşınmış değildir.
- Faaliyet raporları tarih aralığı ve arama ile mevcut veriyi gösterir; 500 faaliyet ve 1000 başvuru sınırı aşıldığında uyarı verir. Öğrenci/lider araması ve Excel uyumlu CSV mevcut; ayrı özet istatistik panoları ve gerçek XLSX henüz yok. Eski kayıtların eksik verileri doldurulmaz. Kısıt veya günlük kapanış gibi yan yolların faaliyet raporuna katılımcı bazında son durum yansıtması ayrıca entegrasyon testi ister.
- Eski normal mola otomatik boşaltma kodu cezasız işlem yapıyor; bu politikayı değiştirmedik. V2 normal ve faaliyet sonrası kalan ek molada 10 saniye toleransı eklendi. 5 dakikalık özel dönüşte ihlal yok. Arka planda otomatik boşaltma ve push zamanlayıcı çalıştığında gerçekleşir; tam saniyede işleme garantisi yoktur.
- Dilek/şikayet listesi öğrenciye ait ilk 100 kayıtla sınırlıdır. Yanıtlar ve yeni faaliyet bildirimleri push outbox ile işlenir. Gerçek cihaz bildirimi ve FCM token yaşam döngüsü test edilmelidir; FCM kabulü, bildirimin okunduğu anlamına gelmez.
- Bu paket üretime hazır olduğu iddia edilmeyen, geliştirmenin yerel test sürümüdür.
