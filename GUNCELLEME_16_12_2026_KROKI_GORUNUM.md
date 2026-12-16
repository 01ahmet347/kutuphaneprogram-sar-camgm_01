# Sürüm 2026.12.16.4 — Kroki görünüm ayarı

Önceki 2026.12.16.3 paketinin üzerine yalnızca onaylanan görünüm ayarı eklenmiştir.

- YP Paneli → Ayarlar → Kroki Görünüm Ayarları: +/− düğmeleri ve yüzde göstergesi açılıp kapatılabilir.
- Yeni ayar varsayılan olarak kapalıdır. İki parmakla yakınlaştırma/uzaklaştırma, sürükleme ve Tamamını Gör düğmesi her durumda çalışmaya devam eder.
- Öğrenci, lider, YP ve Kütüphane Canlı Masa Durumu ekranlarında aynı ayar uygulanır.
- Ayar yalnızca mevcut sistem ayarları belgesine `showKrokiZoomControls` boolean alanı olarak yazılır. Yeni sürüm açıkken mevcut ayar dinleyicisi değişikliği yansıtır; önceki sürüm açık olan cihazlar uygun zamanda sayfayı yenilemelidir.
- QR, masalar, kullanıcı kayıtları, mola süreleri, ihlal ve haftalık yedekleme işleyişi değiştirilmemiştir. Var olan Firestore kuralları (.3 sürümüne göre), veri tabanı ve ortam değişkenleri korunmuştur. Yeni bir veri taşıma veya sıfırlama işlemi yoktur.

## Yayın
Önceki paketi ve yedeği saklayın. Mevcut Vercel projesinde, aynı Firebase projesi ve mevcut ortam değişkenleriyle ön yüz ve API'yi birlikte dağıtın. Canlı veri tabanına veya Vercel'e müdahale edilmemiştir. Canlı hizmetin kesintisizliğini garanti etmek için yayın öncesi önizleme ve mümkünse kapanıştan sonra dağıtım önerilir.

## Doğrulama
- Üretim derlemesi başarılı.
- 250 otomatik test: 246 başarılı, 4 başarısız. Aynı dört başarısızlık .3 sürümünde de vardır (eski gün/oturum kurtarma senaryoları ve JSX test yükleyicisi). Yeni dört testin tamamı başarılı.
- Yerel Chromium mobil benzetiminde 35 masanın tamamı, iki parmak hareketi, sürükleme, Tamamını Gör ve görünüm ayarının değişimi doğrulandı. Canlı Firebase ve fiziksel iOS/Android cihazlar test edilmedi.
