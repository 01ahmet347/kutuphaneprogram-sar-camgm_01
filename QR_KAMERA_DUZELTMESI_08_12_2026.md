# QR kamera düzeltmesi – 2026.12.08.1 (TEST)

- Önceki 2026.12.07.1 test paketi temel alındı. Mevcut masa QR içerikleri, sunucu QR doğrulaması, Firebase kuralları, koleksiyonlar, rezervasyon ve dondurma iş mantığı değiştirilmedi.
- `html5-qrcode` aynı 2.3.8 sürümüyle npm bağımlılığı olarak eklendi. Vite üretim derlemesinde uygulamanın kendi dosyasından yüklenir; çalışma anında unpkg CDN gerekmez.
- Kamera izni/başlatma/yükleme hataları, 20 saniyelik bekleme uyarısı ve tekrar deneme eklendi. Kamera işlemleri sıraya alınır; kapanmış oturumun taraması yok sayılır; QR metni aynen iletilir.
- Sadece App.jsx içindeki ScannerModal ve importu, yeni kamera yardımcı modülü, bağımlılık dosyaları, sürüm bilgisi ve testler değişti.

## Yayın öncesi

1. Çalışan sürümü ve Firebase verilerini yedekleyin. Ayrı Git dalında/test ortamında, internet erişimi olan makinede `npm install` çalıştırın. Yeni bağımlılık için lockfile kaydı çevrimdışı hazırlanmıştır; registry metadata/integrity doğrulanamamıştır. Oluşan package-lock.json dosyasını kontrol ederek kaydedin.
2. `npm run build` ve `npm test` çalıştırın. Bu ortamda Vite ve proje bağımlılıkları bulunmadığından üretim derlemesi doğrulanamadı. Önceki sürümdeki 9 başarısız test devam ediyor (6 bağımlılık kaynaklı, 3 eski oturum testi); yeni 7 QR testi başarılı, ilgili yeni özellik testleriyle birlikte 17/17 başarılı. Kamera davranışı taklit motorla test edildi, fiziksel cihazla değil.
3. HTTPS test dağıtımında Android Chrome ve iPhone Safari'de kamera iznini verme/reddetme, kapatıp yeniden açma, seçilen masanın mevcut QR kodunu okuma, yanlış masa QR'ı, moladan dönüş ve ihbar doğrulamasını doğrulayın. QR motoru artık derlemenin kendi parçası olmalıdır. Tarayıcı kamera izin penceresi açık kalırsa önce yanıtlayın; kapatılan kamera oturumunun izin isteği sonuçlanana kadar sonraki girişim sırada bekler.
4. Önceki test sürümünün güvenli yayın notları geçerlidir. Canlı Firebase'e erişilmedi; gerçek cihaz ve test veritabanı kontrolü olmadan canlıya yüklemeyin. Mevcut QR'ları yeniden üretmeyin.
