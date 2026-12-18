# Sarıçam GM — Sistem Kararlılığı Güncellemesi
Sürüm: **2026.12.18.3** | Tarih: 18.12.2026
Temel: 2026.12.18.2 GM Kod Karşılaştırma / Aktif Hesap Uyarısı paketi.

## 1. QR kamera
- Aynı html5-qrcode 2.3.8 kitaplığı korunur. Dinamik QR motoru indirmesi yerine uygulama açılırken ana JavaScript paketine yüklenir. Kamera izni yine yalnızca mevcut QR ekranında istenir. Kamera açıldıktan sonra yeni QR kütüphanesi dosyası istenmez.
- Önceki dağıtımların QR chunk adresi değişebiliyordu. Eski sekme bir önceki dağıtım adresini isterse yükleme hatası görünüyordu. Yerel eski derlemelerde bu durum gözlendi; canlı tarayıcı ağ kayıtları incelenmediğinden mevcut canlı olayın kesin HTTP nedeni doğrulanmadı.
- Kamera izni/cihazı/HTTPS/başlatma ile sunucu bağlantısı/yanıt zamanı uyarıları ayrıştırıldı. Mola dönüşünde bağlantı hatası artık yanlışlıkla masa bırakma hatası olarak gösterilmez. İptal/yeniden deneme ve kamera kaynaklarının kapanması korunur. QR içeriği, biçimi, kayıtları, doğrulama ve süre kuralları değişmedi.
- Yeni ana paketin ilk yüklemesi yaklaşık 480 kB gzip; önceki ana paket yaklaşık 377 kB gzip idi (önceki QR chunk ayrıca yaklaşık 111 kB). Vite büyük paket boyutu konusunda uyarı veriyor. Bu, dinamik QR yükleme bağımlılığını kaldırmak için yapılan bilinçli tercihtir.
- **Önceden açık olan 2026.12.18.2 ve daha eski sekmelerin cihazda çalışmakta olan JavaScript'i geriye dönük değiştirilemez.** Zorunlu yenileme veya çıkış yok. Uygun zamanda, normal mola/ihbar süresi dolmadan mevcut sekmenin elle yenilenmesi gerekir. Canlı Vercel eski asset'leri incelenmedi; eski üretim dosyaları tahmin edilip eklenmedi.

## 2. Önceki kapanış ve ihbar
- Yeni ihbar için masa sahibinin güncel, doğrulanabilir oturum başlangıcı şartı geri getirildi. Eski kapanıştan kalan masa ihbarı, ikinci ihbar kuralını/ihlali yanlış tetiklemez. Kapanış eşiği güncel ayardaki İstanbul saatiyle değerlendirilir. Geçerli yeni oturumlar korunur.
- Önceki kapanışa kesin olarak ait ve ihbar süresi dolmuş masa cezasız sonlandırılır. Başka bir misafir bağlantısı bulunan masada yalnızca eski ihbar iptal edilir; diğer oturumlara dokunulmaz. Belirsiz tarihli masalar açılışta otomatik silinmez.
- Daha önce beklenen recover-stale API işlemi yeniden uyumlu hâle getirildi; yalnızca doğrulanmış öğrenci kendi aktif/rezervasyon bağlantısına ait eski ve kesin oturum için kullanabilir. Karma/tutarsız, başka kullanıcıyla paylaşılan, güncel veya silinmiş hesapla bağlantılı kayıtlar bu yol üzerinden temizlenmez. Dondurma durumu korunur. Yeni otomatik kurtarma çağrısı, tarama/cron ya da zamanlama eklenmedi.
- Güncel öğrenci ve YP ekranları ikinci ihbarın doğrudan masa sonlandırdığını desteklediklerini sunucuya bildirir. Önceki ekranlar bu yetenek bilgisini göndermediği için, ilk ihbar mevcut şekilde devam eder; **ikinci ihbar işlemi uygulanmadan önce eski ekranın uygun zamanda elle yenilenmesi istenir.** Böylece eski ekran yanlışlıkla 5 dakika süresi varmış gibi bildirmez. Bu geçiş koruması eski sürümlere (.1/.2 dahil) uygulanır. Güncel ekranda ikinci ihbar, 30 dakikalık takip ve bütün diğer kısıt kuralları aynen devam eder.
- Mola 00:00 sonrası 10 saniye, günlük mola hakları, aynı masa 30 dakika, ihbar sonrası tüm masalar 20 dakika (YP ayarı), asılsız ihbar ve mevcut ceza süreleri değiştirilmedi.

## 3. Korunan özellikler
- 2026.12.18.2 kod karşılaştırması, manuel eklenen kayıt seçimi, aktif hesap silme onayı, yedek, YP/lider işlevleri, filtreler, kroki ve PDF içeriği korunur. Form kodlarını karşılaştırma/hesap silme modülü değişmedi.
- QR üretme ve yedekleme kodu, Firestore kuralları, Firebase/Vercel ayarları, kapanış cron'u ve API dosya sayısı değişmedi. 12 API giriş dosyası.
- Canlı veritabanına bağlanılmadı; kullanıcı hesabı, masa veya oturum silinmedi, canlıya yayın yapılmadı.

## 4. Test sonuçları
- Tam paket: 287/287 başarılı. Önceki 4 başarısız test (3 eski gün güvenliği ve 1 JSX test yükleme) artık geçti. JSX test yükleyicisi esbuild ile yerel JSX modüllerini derliyor; yeni YP panelleri de render testinde.
- Üretim derlemesi başarılı; yalnız paket boyutu uyarısı bulunuyor.
- Yerel Chromium mobil benzetiminde üretim paketiyle gerçek QR görüntüsü/sahte kamera akışı, sonradan JavaScript yüklemeleri engellenerek test edildi: QR ile rezervasyonu alma, moladan dönüş, ihbar QR doğrulaması. Üçünde de mevcut QR ve öğrenci oturumu korundu, tarayıcı hatası oluşmadı.
- Birim ve bellek içi işlem testleri: önceki/kesin olmayan gün oturumu, yapılandırılmış kapanış, 24 saat açık ayar, diğer kullanıcının oturumu, rezervasyon ve mola 10 saniye kuralı, ilk/ikinci ihbar, eski ekran uyumluluğu, asılsız ihbar, toplu silme ve yedek, 22:00 kapanış. Fiziksel Android/iPhone, gerçek Firebase işlemleri veya canlı Vercel dağıtımı test edilmedi.

## 5. Güvenli yayın
1. Önceki ZIP ve mevcut kullanıcı/QR/masa yedeğini saklayın. Canlı Firebase projesini sıfırlamayın.
2. İlk olarak Vercel Preview ve mümkünse ayrı test Firebase üzerinde deneme hesabıyla QR, mola ve ilk/ikinci ihbar kontrol edin.
3. Ön yüz ve API birlikte, tercihen kütüphane kapandığında yayımlansın. Mevcut Firebase/Vercel ortam değişkenleri korunmalı. .2 için gereken Firestore kuralları zaten yüklüyse bu sürüm ek kural yayını gerektirmez.
4. Aktif kullanıcıyı çıkışa zorlamayın; eski sekme için uygun zamanda yalnızca sayfa yenileme önerin. Aktif mola veya ihbar süresinin sonunda yenileme yapmak risklidir. Yeni sürümde kamera motoru ilk yüklemede hazır olur.
5. Canlı ortamın sıfır kesinti veya veri kaybı garantisi test ortamından verilemez. Hata varsa önce Vercel istek logları ve gerçek cihaz konsolu kontrol edilir.
