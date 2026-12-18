# Sürüm 2026.12.18.1 – İhbar Yönetimi, Kayıt Filtreleme ve GM Özel Kod Karşılaştırma

Temel sürüm: 2026.12.16.4. Önceki paketin kaynak dosyaları silinmedi. Canlı Firebase, Vercel ve kullanıcı verilerine hiçbir işlem yapılmadı. Bu bir test ve dağıtım paketidir.

## 1. İhbar sistemi
- İlk kabul edilen yeni ihbarda mevcut 5 dakikalık QR doğrulaması aynen çalışır. Hesap bazlı 30 dakikalık takip sunucuda başlar; başka masaya geçme ile kaybolmaz. İlk ihbar henüz açıkken aynı masaya yeniden ihbar gönderilmesini engelleyen mevcut kural korunur. İkinci *uygun ve sunucu tarafından kabul edilen* ihbar takip süresi içinde, QR beklenmeden masayı boşaltır.
- QR doğrulaması ilk ihbarı otomatik olarak asılsız saymaz; YP/liderin gerekçeli kararı asılsızlığı belirler.
- YP → Ayarlar → İhbar Takip Süreleri: ikinci ihbar ve asılsız ihbar takibi ayrı ayrı 1–240 dakika ayarlanabilir. Varsayılan 30/30 dakika; yeni takiplerde geçerli olur, devam eden süreler değiştirilmez.
- İkinci ihbarda mevcut ihlal politikası, tüm masalar için varsayılan 20 dakika bekleme, en az 30 dakikalık aynı masa beklemesi uygulanır. Önceki gün içi kayıp masa ve haftalık ihlal kuralları kaldırılmadı.
- YP → İhbar Yönetimi; lider paneli → İhbar Yönetimi: yeni ihbarın geçerli/asıl­sız olarak değerlendirilmesi, gerekçe, kalan takip, yetkili kimliği, karar tarihi ve geri alma. Asılsız ihbar, hedefin ilgili takibini iptal eder ve ihbar eden öğrenciye inceleme anından itibaren takip başlatır. Bu takipte yeni geçerli ihbar veya yeniden asılsız ihbar masadan doğrudan düşürür; aktif masa yoksa masa alma kısıtı ve mevcut ihlal politikası uygulanır. Yetkili tarafından yapılan ihbar asılsız sayılırsa öğrenci olmayan yetkiliye öğrenci cezası uygulanmaz.
- İhbar değerlendirmesi ve doğrudan düşürme gerekçeleri öğrenciye özel bildirim arşivine yazılır, mevcut push kuyruğuna eklenir. Telefon bildirimi cihaz izni ve mevcut push işleyişine bağlıdır.
- Geri alma yalnızca ilgili yeni takip ve değişmediği doğrulanan ceza alanlarını düzeltir. Sonradan verilmiş farklı kısıtlar otomatik silinmez. Başka bir kullanıcıya verilmiş masayı otomatik geri almaz; böylece yeni oturumlar korunur. Bu durum panelde yetkili kontrolü olarak gösterilir. Geçmiş işlem/audit kayıtları silinmez. Eski ihbarlar geriye dönük yeni takip olarak aktarılmaz; yayın öncesinden devam eden ilk QR doğrulama süresi eski kuralıyla çalışmaya devam eder. Kütüphane kapanışı ve sistem dondurmasından önceki takipler yeni otomatik ceza için kullanılmaz.

## 2. Kroki
Sadece “İki parmakla yakınlaştırın, sürükleyerek gezinin.” açıklaması kaldırıldı. Pinch, sürükleme, Tamamını Gör, önceki YP yakınlaştırma ayarı, masa yerleşimi ve QR verileri korundu.

## 3. Sistem kayıtları
YP → Kayıtlar ekranı filtrelerle açılır. Masa numarası, 8 haneli GM Özel Kod, işlem türü, tarih aralığı birlikte kullanılabilir. Yeni ve eski arşiv sunucudan sayfa sayfa aranır; “Eski Kayıtları Tara” ile devam edilir. Çok büyük arşivde tarih aralığını daraltın. Excel indirmesi mevcut filtrelerle tüm taranabilir sayfaları tamamladıktan sonra SpreadsheetML (.xml, Excel ile açılır) oluşturur. Önceki genel kayıt listesi, silme, arşiv ve haftalık/aylık CSV işlemleri ayrı açılır bölümde korunur. Mevcut sınırlı canlı kayıt dinleyicileri yedekleme ve eski işleyiş için korunmuştur; yeni filtre sorguları isteğe bağlıdır.

## 4. GM Özel Kod Karşılaştırma ve Kayıt Kontrolü
YP → GM Kod Karşılaştırma. Tam Google Form kod listesini yapıştırın veya .xlsx/.csv/.tsv/.txt dosyası yükleyin. Çok sütunlu dosyalarda GM Özel Kod başlığı zorunludur. Eksik/hatalı kodları düzeltin, yalnızca doğru kod sütununu kullanın. Eski ikili .xls dosyalarını önce .xlsx veya CSV olarak kaydedin. Tekrarlanan kodlar ayıklanır. Eşleşenler, formda olmayanlar, yalnızca formda bulunanlar, manuel ve korunan hesaplar gösterilir. Excel uyumlu sonuç raporu alınabilir.

Koruma: aktif masası/rezervasyonu olan, son 30 dakikada yeni oluşturulmuş veya işlem yapmış, manuel oluşturulmuş/etkinleştirilmiş, sunucuda formu doğrulanmış, eski kayıt kaynağı belirsiz ve yetkili hesaplar seçilemez. Formun boş olması, hatalı biçim veya hiçbir kayıtla eşleşmemesi toplu işlemleri engeller. Bu muhafazakâr korumalar veri kaybı riskine karşı tercih edilmiştir.
- Karşılaştırma geçerliliği 20 dakika. Tam liste onayı, seçilen hesaplar ve ikinci doğrulama gerekir.
- Her 50'lik işlemde güncel tüm 35 masa ve ilgili hesaplar Firestore transaction içinde yeniden okunur; araya giren rezervasyon, masa alma, form onayı, GM kod değişikliği ve eksik masa kaydı güvenli şekilde engellenir. Hiçbir masa belgesine yazılmaz.
- Toplu kısıtlama ve silme ayrı işlemlerdir. Silme sırasında ilgili kullanıcı belgesinin tam yedeği ve silme işareti, hesap silmeyle aynı atomik transaction'da yazılır. Kullanıcının QR kodu, auth kod eşleşmesi, form kayıtları ve diğer hesaplar silinmez.
- YP → GM Kod Karşılaştırma → Silme Yedeğini İndir (JSON) / Önceki silme yedekleri → Yedekleri Listele. JSON'u güvenli saklayın; özel hesap bilgileri içerir. Mevcut Kullanıcılar → JSON kullanıcı yedeğini yükle özelliği eksik hesapları geri getirir, mevcut hesapları ezmez. Yedek kimliği panelde görünür.
- Karşılaştırma otomatik veri silmez. Canlı Google Form bağlantısını/trigger'ı değiştirmez; kullanıcının yüklediği tam listeyi karşılaştırır.
- Bu özellikler sunucu API bağlantısı gerektirir; çevrim dışı modda güvenli toplu silme/karar yapılamaz.

## 5. Güvenli yayın sırası
1. Önceki 2026.12.16.4 ZIP'i, mevcut YP kullanıcı/kayıt/QR yedeklerini ve mümkünse Firebase sunucu yedeğini saklayın.
2. Mümkünse kütüphane kapanıp aktif masalar sona erdikten sonra, ayrı test Firebase projesi veya Vercel Preview üzerinden kontrol edin. Mevcut canlı projeyi sıfırlamayın, koleksiyonları silmeyin, ortam değişkenlerini (Firebase/Vercel) değiştirmeyin.
3. Güncellenen firestore.rules dosyası yeni özel koleksiyonların yalnızca yetkili API üzerinden erişimini ve ihbar bağlantısı alanının korunmasını sağlar. Aynı Firebase projesi üzerinde mevcut kurallarla karşılaştırıp **yalnızca Firestore kurallarını** yayımlayın (ör. mevcut proje kimliği doğrulandıktan sonra `firebase deploy --only firestore:rules`). Bu işlem veri silmez; canlı proje üzerinde henüz test edilmemiştir.
4. Mevcut Vercel/GitHub dağıtım yönteminizle ön yüz ve API'leri birlikte yayımlayın. Yeni Vercel endpoint'i eklenmedi: 12 API dosyası korunuyor. Kullanıcıları çıkışa zorlamayın. Eski sürüm açık cihazlarda yeni ekranlar güvenli zamanda yenileme ile görünür; yeni sunucu ihbar kuralı API yayınından sonra yeni ihbarlar için işler.
5. YP, lider, test öğrencisi kontrolü; aktif masa ve QR doğrulama, mevcut mola/rezervasyon, ilk/ikinci ihbar, asılsız ihbar, filtre ve karşılaştırma ön izlemesi. Gerçek kullanıcı silme testi yapmayın; test hesabı kullanın.

## 6. Test ve sınırlar
- Üretim Vite derlemesi başarılı. Yeni eklenen 20 testin tümü başarılı; toplam 270 testin 266'sı başarılı.
- Temel sürümde de aynı 4 test başarısız: 07:15 eski gün/oturum toparlama senaryolarının üçü ve JSX panel test yükleyicisinin bir hatası. Kapsam dışında olduğu için değiştirilmedi. Bu eski hatalar canlı ortamda doğrulama ihtiyacını doğurur.
- Yerel Chromium mobil benzetimi: gerçek derlenmiş harita, 35 masa, iki parmak yakınlaştırma, sürükleme, reset ve açıklamanın kaldırılması; ayrıca sahte API ile yeni YP/lider bileşenleri, XLSX okuma, aktif kullanıcı seçiminin engellenmesi, onaylı istek, JSON yedek ve Excel uyumlu dışa aktarma doğrulandı.
- İşlem testleri bellek içi Firestore taklidinde okuma-yazma sırası ve veri bütünlüğünü sınadı. Gerçek Firebase, fiziksel Android/iOS ve canlı Vercel dağıtımı test edilmedi. Canlı yayında sıfır kesinti/veri kaybı garantisi verilemez; canlıya müdahale edilmemiştir.
