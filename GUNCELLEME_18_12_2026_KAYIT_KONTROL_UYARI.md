# 18.12.2026 — GM Özel Kod karşılaştırma: aktif hesap uyarısı
Sürüm 2026.12.18.2. Temel paket: 2026.12.18.1. Bu belge, bir önceki sürüm belgesindeki karşılaştırma koruma kurallarının yerini alır. Diğer özellikler değişmedi.

## YP → GM Kod Karşılaştırma
- Google Form'da bulunmayan öğrenci hesapları, manuel ekleme/etkinleştirme, eski/yeni kayıt, form doğrulaması veya aktif masa/rezervasyon durumundan bağımsız olarak seçilebilir. Eksik/geçersiz GM kodlu sistem hesapları da uyarıyla gösterilir.
- Form listesinde eşleşen ve yetkili hesaplar seçilemez. Boş, hatalı veya hiçbir sistem hesabıyla eşleşmeyen listeden toplu işlem yapılamaz. Sonuçlar yalnızca yüklediğiniz listenin kapsam ve güncelliği kadar güvenilirdir.
- Aktif masa veya rezervasyon satırları sarı uyarı ile belirtilir; seçimde ad, GM Özel Kod ve bağlantılar ayrıca gösterilir. Aktif kayıtlar toplu seçime dahildir.
- Tam form listesi onayının ardından ayrıca işlem onayı görünür. Aktif kayıtları silmeyi onaylarsanız yalnızca seçilen hesapların oturumları/rezervasyonları sonlandırılır, QR içerikleri değiştirilmez. Kısıtlama işlemi masayı doğrudan boşaltmaz ancak hesap kullanımını etkileyebilir.
- Her 50'lik işlemde seçili kullanıcılar ve güncel 35 masa transaction içinde yeniden okunur. Yeni/değişmiş aktif bağlantı varsa işlem o hesap için atlanır; yeniden karşılaştırma ve onayla silinebilir. GM kodu değişikliği, yetkili hesap, eksik masa verisi ve tutarsız paylaşılan masa/misafir ilişkisi güvenlik kontrolüne tabidir. Geçerli, silinmeyen bir misafir aynı masada kendi oturumuyla korunur.
- Her silinen hesabın orijinal kullanıcı belgesi, silme işareti ve ilgili denetim kaydı sunucuda atomik olarak saklanır. Yedekten indirilen kurtarma kopyasında sonlandırılmış masa/rezervasyon bağlantıları temizlenir; geri yükleme başka öğrencinin masasına el koymaz. Yedek özel kullanıcı bilgileri içerdiğinden güvenli saklanmalıdır.
- Yalnızca ön izleme ve seçim yapmak silme işlemi gerçekleştirmez. Canlı veritabanı üzerinde geliştirme veya test yapılmadı.

## Test ve yayın
- Yeni/önceki 27 odaklı testin tamamı başarılı. Tam test paketi: 277 test, 273 başarılı, 4 önceki sürümden kalan başarısız (3 sabah eski oturum testi, 1 JSX test yükleyicisi). Bu kapsam dışı hatalar değiştirilmedi.
- Vite üretim derlemesi başarılı. Yerel Chromium mobil benzetiminde sahte API ile aktif/manuel/rezervasyonlu seçim, yetkili koruması, uyarı, iptal, doğru onaylı istek ve JSON indirme kontrol edildi.
- Firestore kuralları, Vercel endpoint sayısı, QR kodları ve mevcut Firebase ayarları değiştirilmedi. Eğer 2026.12.18.1 için gerekli Firestore kuralları zaten yayımlandıysa bu revizyon için ilave kural yayını gerekmez; yayımlanmadıysa önceki sürümün kurulum talimatlarını uygulayın.
- Önce mevcut yedeği saklayın; tercihen Vercel Preview ve ayrı test Firebase projesinde kontrol edin. Canlı ortamda sürüm değişimi/silme test edilmemiştir. Yeni paket kendiliğinden hesap/masa silmez, yalnızca yetkili YP onaylı işlemler çalışır. Canlı ortam için sıfır kesinti garantisi verilemez.
