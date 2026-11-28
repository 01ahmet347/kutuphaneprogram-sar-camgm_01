# Sarıçam GM Kütüphane Yönetim Sistemi — 2026.11.28.1 TEST

## Kaynak ve veri koruma
- Taban: kullanıcının son gönderdiği `Saricam_GM_Faaliyet_Mola_Loglari_Veri_Koruma_24_11_2026_TEST(3).zip`.
- Taban SHA-256: `93615fa404bf56d83bd69080c60a56f4a97cfe2d16a4353cf2e768524b9a5ee6`.
- Orijinal ZIP değiştirilmedi. Canlı Firebase'e bağlanılmadı, veri yazılmadı/silinmedi, yayın yapılmadı. Bu paket bir kaynak kod güncellemesidir, Firestore veri yedeği değildir.
- Mevcut koleksiyonlar, hesaplar, QR'lar, yapılandırma ve geçmiş için toplu silme/yeniden oluşturma veya zorunlu veri migrasyonu eklenmedi. Yeni faaliyetler sürüm işaretiyle ayrılır; eski aktif oturumlar kendiliğinden yeni süre hesabına çevrilmez. Eski faaliyetlerin kaydedilmemiş detayları geriye dönük oluşturulamaz.

## Değişiklikler
- Lider: faaliyet oluşturma, başvuruların onayı, ortak 60 dakikalık sayacı başlatma, başvuruları kapatma, erken/zamanında/geç bitirme, doğrudan kaldırma/arşiv. Yönetici bitirme ve kaldırma için aynı sunucu akışını kullanır. Bitirme işlemi tekrarlansa dahi mola hakları yeniden düşülmez.
- Birleştirilen 15/30 dakika: erken bitişte tamamı korunur, 60. dakikadan sonraki süre kalan ek moladan düşer. Faaliyet bitene kadar süre nedeniyle otomatik masa boşaltılmaz. Ek mola kalırsa normal mola olarak devam eder, yoksa 5 dakika QR dönüşü başlar. Dönmeyen öğrenciye 30 dakika aynı masayı alamama uygulanır, ihlal yazılmaz. Sadece faaliyet dönüşü 30 dakika oturma şartından muaftır; ek mola birleştirilmişse muaf değildir.
- Normal molada 00:00 ve 10 saniye tolerans; kaynak sürümde otomatik mola boşaltma zaten ihlalsiz olduğundan bu davranış değiştirilmedi. Faaliyet dönüşü 5 dakikalık ayrı son tarihtir.
- Lider bildirimleri 50/55/60/70. dakika; öğrenciye faaliyet bitimi, ek mola/dönüş, geri bildirim yanıtı bildirimleri. Kapalı ekran bildirimleri izin, FCM ve çalışan cron'a bağlıdır. Cron gecikirse geçmiş uyarılar topluca gönderilmez; son uygun uyarı işlenir. Sunucu QR dönüş son tarihini denetler; ekran kapalıyken otomatik fiziksel boşaltma sonraki cron çalışmasına kalabilir.
- Dilek ve şikayet: yönetici yanıtı ve durum yönetimi, öğrencinin kendi geçmişi, bildirim.
- YP: ayrı Sistem Denetim Merkezi ve Faaliyet Geçmişi ve Raporları menüleri. Mevcut kayıtlar korunur. Tarih, rol, işlem ve arama filtreleri, detaylar, öğrenci/lider geçmişi ve Excel uyumlu SpreadsheetML (.xml) dışa aktarım. Bu format yerel .xlsx değildir; dışa aktarım yüklenmiş/filtrelenmiş kayıtlarla sınırlıdır. Öğrenci geçmiş araması üst sınırı 500 kayıttır; kapsamlı rapor için sayfalama/tarih aralığı kullanılmalıdır. Loglar mevcut eski kayıtların alanlarıyla sınırlıdır; yeni işlemlerde sunucu onaylı kayıtlar eklendi, ancak tüm hata yolları ve tüm eski işlemler için eksiksiz/atomik audit garantisi yoktur.
- Vercel API dosya sayısı 12 olarak kaldı; yeni bağımsız endpoint eklenmedi. Önceki günlük kapanış mantığı korunur; kapanıştan önce yöneticinin açık faaliyetleri bitirmesi önerilir (kapanış aktif faaliyet arşivini otomatik tamamlamaz).

## Test sonucu ve yayın engelleri
| Test | Taban | Yeni |
|---|---:|---:|
| Toplam | 177 | 191 |
| Başarılı | 168 | 182 |
| Başarısız | 9 | 9 |

Aynı 9 başarısızlık her iki sürümde de gözlendi. 6 test dosyası bağımlılık yokluğu nedeniyle çalışmadı (admin-login, admin-session-status, admin-session, admin-student-create, closing, ui). Diğer üçü kaynak sürümde de başarısız olan morning-safety testleridir: önceki güne ait masaya 07:15 ihbarının reddi, 07:20 ihbar zaman aşımı/closing_grace ayrımı ve day-recovery yetkilendirmesi. Bunlar giderilmiş değildir. Yeni faaliyet ve QR dönüş senaryoları dahil ek testler geçti. JS sözdizimi ve aktif JSX dosyalarının TypeScript transpile tanıları kontrol edildi; bu kontroller üretim derlemesi yerine geçmez. `npm ci --offline` önbellekte olmayan paket nedeniyle başarısız; `npm run build` Vite yüklü olmadığı için çalışmadı. Canlı Firestore, gerçek FCM, tarayıcı E2E, Firestore rules emulator ve üretim derlemesi doğrulanmadı. Bu nedenle paket TEST adayıdır, doğrudan canlıya alınmamalıdır.

## Yayına almadan önce
1. Mevcut çalışan sürümü ve Vercel ortam ayarlarını saklayın. Firebase'in mevcut proje kimliği/uygulama kimliğini değiştirmeyin. Üretim Firestore için ayrı, erişimi sınırlı veri yedeği alın. Kaynaktaki salt okunur `scripts/backup-firestore.mjs` kullanılabilir: uygun sunucu kimlik bilgileri ile `node scripts/backup-firestore.mjs /guvenli-klasor/sgm-yedek.json`. Yedek kişisel veri ve kimlik bilgileri içerebilir; GitHub'a yüklemeyin, herkese açık klasöre koymayın. Yedekleme ve geri yüklemeyi ayrı test projesinde doğrulayın.
2. Test projesinde `npm ci`, `npm test`, `npm run build` çalıştırın. Yukarıdaki 9 hatayı inceleyin; özellikle üç mevcut morning-safety hatasını üretime geçmeden çözün. Test Firebase ortamı ile yeni kurallar ve uygulama/API sürümünü birlikte doğrulayın; üretim kurallarını körlemesine değiştirmeyin.
3. Test hesaplarıyla lider oluşturma/onay/başlatma/erken-geç bitirme; 15/30 dakika ek mola; 5 dakika QR dönüşü ve ihlalsiz düşürme; 30 dakika masa kilidi ve oturma şartı; normal mola 00:00+10sn; eşzamanlı yönetici/lider bitirme; geri bildirim erişim izolasyonu; rapor ve log filtreleri; otomatik kapanış ve günlük hak yenilemeyi kontrol edin. Eski sürümden aktif oturumları test kopyasında doğrulayın.
4. Önceki `BREAK_CRON_SECRET` ve `CRON_SECRET` değerlerini ve mevcut harici dakikalık GET tetikleyicisini koruyun. `GET /api/cron-close?task=breaks`, `Authorization: Bearer <BREAK_CRON_SECRET>`; mevcut kurulum rehberine bakın. Gerçek FCM izinleri ve lider/öğrenci token kaydıyla bildirimleri sınayın. Saniye hassasiyetinde arka plan boşaltma dakikalık cron ile garanti edilemez.
5. Canlı geçişi kütüphane kapalı ve aktif masa/faaliyet bulunmadığında yapın. Yeni kurallar ve uygulama/API sürümünün uyumluluğunu test edin, önceki sürümü saklayın. Geri alma gerekirse yeni yönetimli faaliyetleri önce sonlandırın; eski kod yeni faaliyet bekleme işaretini doğru yorumlamayabilir. Veri yedeğini doğrudan geri yüklemek yeni işlemleri silebileceğinden otomatik geri yükleme yapmayın.
