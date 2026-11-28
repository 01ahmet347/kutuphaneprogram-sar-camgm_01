# Sarıçam GM Kütüphane Yönetim Sistemi — 2026.11.28.2 TEST

## Paket ve düzeltmeler
- Kaynak: son yüklenen `Saricam_GM_Faaliyet_Mola_Loglari_Veri_Koruma_24_11_2026_TEST(2).zip`; SHA-256 `93615fa404bf56d83bd69080c60a56f4a97cfe2d16a4353cf2e768524b9a5ee6`. Önceki (3) dosyasının özeti aynıdır. Önceki geliştirme çalışma kopyası, önceki güncellenmiş ZIP içeriğiyle byte düzeyinde karşılaştırıldı; mevcut faaliyet/mola/rapor özellikleri bu kopyada korunmuştur.
- Önceki ZIP'te ana JSX dosya adı UTF-8 işaretlenmediğinden standart ZIP okuyucusu `kutuphaneprogram─▒guncell.jsx` olarak çıkarıyordu. Yeni aktif dosya `App.jsx`; `main.js`, Tailwind ve test referansları güncellendi. Eski alternatif kopya `legacy-source/previous-app.jsx.txt` olarak arşivlendi. Eski giriş dosyasının GitHub'da kalması yeni `main.js` tarafından kullanılmasına neden olmaz.
- YP menüsünde Faaliyet Yönetimi sonrası Faaliyet Geçmişi ve Raporları, Kayıtlar sonrası Sistem Denetim Merkezi bulunur. Metinler dar ekranda kesilmek yerine satıra yayılır. Ekranlar ve yönetici API bağlantıları derleme öncesi otomatik kontrol edilir.
- Ekran tarihi, `public/version.json`, `/api/version` artık aynı kaynak üzerinden sürüm 2026.11.28.2 ve tarih 28.11.2026 gösterir. Zorunlu kapanış yolundaki eksik `istanbulClock` importu düzeltildi.
- Önceki pakette geliştirilen ortak faaliyet sayacı, erken/geç bitiş, ek mola, beş dakikalık QR dönüşü (ihlalsiz), 30 dakika masa yasağı, lider bildirimleri, yönetici bitirme/kaldırma, dilek/şikâyet yanıtlama, denetim ve faaliyet geçmişi kodları korunmuştur. Detaylar ve kapsam sınırları önceki raporda bulunur.

## Veri koruma
Orijinal ZIP değişmedi. Canlı Firebase'e bağlanılmadı, yayın yapılmadı; herhangi bir veri silme veya zorunlu migrasyon eklenmedi. Mevcut hesaplar, QR ve masa alanları için yeni bir toplu işlem yoktur. Bu bir kaynak kod paketi, Firestore yedeği değildir. Canlı geçişten önce veri yedeği alın ve test ortamında doğrulayın; canlıda veri kaybı olmayacağı henüz doğrulanmış değildir.

## Test sonucu
- `npm test`: 192 test, 183 geçti, 9 başarısız. Önceki güncellenmiş pakette 191 test, 182 geçti, 9 başarısız; yeni giriş/menü kontrolü geçti. Aynı 9 başarısızlık: 6 dosya bağımlılık eksikliği (admin-login, admin-session-status, admin-session, admin-student-create, closing, ui) ve 3 mevcut morning-safety senaryosu. Eski sabah güvenliği hataları giderilmedi.
- JSX ve JS sözdizimi kontrolü başarılı. Menü, bileşen, API ve sürüm bağlantılarının statik kontrolü başarılı. Bu gerçek tarayıcı testi değildir. UI testlerine yeni paneller eklendi, ancak bağımlılık eksikliği nedeniyle çalıştırılamadı (mevcut UI testi ayrıca sucrase kullanır).
- `npm ci --offline`: ENOTCACHED (yargs-parser); `npm run build`: giriş doğrulaması geçti, Vite bulunamadığı için üretim derlemesi tamamlanamadı. Gerçek Firebase, güvenlik kuralları emulator, FCM ve tarayıcı doğrulaması yapılmadı. 12 API fonksiyonu sınırı korunuyor.
- Raporlar Excel uyumlu XML formatındadır. Filtre ve çıktı yüklenen sayfalarla sınırlı olabilir. Eski kayıtlarda bulunmayan detaylar geri getirilemez. Tüm eski işlem ve hata yollarında eksiksiz audit garantisi yoktur. Dakikalık cron, 10 saniye tolerans sonrası fiziksel boşaltmayı saniye hassasiyetinde garanti etmez. Kapanış aktif faaliyet arşivini otomatik tamamlamaz. Normal mola sonunda kaynak sürümdeki ihlalsiz otomatik boşaltma davranışı korunmuştur.

## Kurulum ve doğrulama (önce test ortamı)
1. Mevcut GitHub commit'ini, Vercel dağıtımını ve Firestore verisini güvenli şekilde yedekleyin. Ortam değişkenlerini ve Firebase proje/uygulama kimliğini değiştirmeyin. `.env` dosyalarını paylaşmayın.
2. ZIP'i boş klasöre çıkarın. İç klasörün tüm içeriğini, gizli `.github` dahil, ayrı test branch'ine aktarın. `App.jsx` ve `main.js` birlikte yüklenmeli. Sadece `src/version.js` güncellenmesi yeterli değildir. Eski ana JSX dosyaları artık aktif giriş değildir; isterseniz eski sürümde arşivleyin. Mevcut veri/yedek dosyalarını topluca silmeyin.
3. `npm ci`, `npm test`, `npm run build` çalıştırın. Test hatalarını çözün, test Firebase projesinde kuralları ve API'leri doğrulayın. Önceki cron secret ve dakikalık tetikleyiciyi koruyun. Öğrenci/lider/YP işlemlerini gerçek test hesaplarıyla kontrol edin.
4. Vercel test dağıtımında doğru branch/commit'i seçin. Gerekirse build cache kullanmadan yeniden deploy edin. Ctrl+F5 ardından ekrandaki `Son Güncelleme: 28.11.2026 · Sürüm 2026.11.28.2` ve `/api/version` JSON'unu kontrol edin. YP'de iki yeni menünün göründüğünü ve açıldığını kontrol edin.
5. Mevcut test ve üretim engelleri giderilmeden canlıya almayın. Yayın yalnızca kütüphane kapalı ve aktif masa/faaliyet olmadığında önerilir. Geri alma gerekirse önce yeni yönetimli faaliyetleri sonlandırın; canlı veri yedeğini körlemesine geri yüklemeyin.
