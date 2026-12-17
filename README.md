# Boğaz ve Adalar gemi trafiği

İstanbul Boğazı (Karadeniz girişi dahil) ve Marmara'nın Adalar kesiminde seyreden gemileri
OpenStreetMap haritası üzerinde, AIS verisiyle canlıya en yakın biçimde gösteren web sitesi.

## Hızlı başlangıç

Node.js 22 veya üstü yeter; `npm install` gerekmez (sunucunun hiçbir bağımlılığı yok).

```bash
node server/server.js
# Tarayıcıda: http://localhost:8080
```

Docker ile:

```bash
docker build -t bogaz-gemi .
docker run -d --name bogaz-gemi -p 8080:8080 -p 10110:10110/udp bogaz-gemi
```

Hesap, kayıt ya da API anahtarı gerekmez: veri Open Waters AIS'in anonim akışından gelir.

## Veri kaynağı: Open Waters AIS (anonim)

- Akış: `wss://ais.openwaters.io/v1/stream`, abonelik `{"type":"subscribe","bbox":[[minLat,minLon,maxLat,maxLon]],"snapshot":true}`
- Son durum: `GET https://ais.openwaters.io/v1/vessels?bbox=minLat,minLon,maxLat,maxLon`
- Anonim limitler (sitenin kendi API belgesine göre): adres başına 2 eş zamanlı akış, akış başına 20 mesaj/sn,
  100 derece² alan. Bu sitenin sorduğu kutu yaklaşık 0,3 derece², sınırın çok altında.
- `snapshot: true` bağlanır bağlanmaz bölgedeki son 30 dakikanın gemi durumlarını gönderir, ekran boş açılmaz.
- Open Waters; devlet akışlarını, ortak verileri ve gönüllü alıcıları birleştirir. Dünya geneli kara
  alıcısı verisi (AISHub üzerinden) yaklaşık 1 dakika gecikmeli gelir. İstanbul için kapsama oranı
  belgelerde yazmıyor; sayfa, bağlı olup veri gelmezse bunu ekranda söyler.
- Kişisel kullanım ücretsizdir; ticari kullanım için Open Waters ücretli plan istiyor
  (openwaters.io/ais/pricing). Her kaydın `source` alanı korunur ve ekranda gösterilir.
- Seyir ve çatışmadan kaçınma amacıyla kullanılamaz.

Neden aisstream.io değil: aisstream.io kendi belgesinde 31 Aralık 2026'da kapanacağını ve yeni API
anahtarı vermediğini yazıyor. Kod yine de aisstream uyumlu akışı da okuyabiliyor
(`UPSTREAM=aisstream` veya `UPSTREAM=openwaters-v0`, `AIS_TOKEN` ile).

## Mimari

```
tarayıcı (web/)  ──SSE──>  server/server.js  ──tek WebSocket──>  Open Waters AIS
                                   ^
                                   └── UDP NMEA (isteğe bağlı kendi AIS alıcınız)
```

- **Sunucu modu (önerilen):** Sunucu kaynağa tek bağlantı açar, gemileri bellekte tutar, tarayıcılara
  saniyede bir toplu güncelleme yollar. Kaç kişi bakarsa baksın kaynak limitleri aşılmaz.
- **Doğrudan mod:** Sayfayı herhangi bir statik barındırmadan açarsanız tarayıcı Open Waters'a kendisi
  bağlanır (her ziyaretçi ayrı bağlantı; IP başına 2 akış sınırına dikkat).
- **Demo modu:** Canlı kaynağa ulaşılamazsa simülasyon çalışır ve ekranda büyük harflerle "Demo" yazar.
  Demo gemilerinin MMSI'si 999 ile başlar, gerçek değildir.

Kaynak seçimi sayfadaki **Ayarlar** bölümünden ya da `web/app.js` başındaki `CONFIG` nesnesinden yapılır.

## GitHub Pages

Depo kökündeki `index.html` ziyaretçiyi `web/` klasörüne yönlendirir; `web/` sunucusuz, statik çalışır.
Pages'te `server.js` olmadığı için sayfa **Otomatik** kaynakta önce sunucuyu dener, bulamayınca tarayıcıdan
doğrudan Open Waters'a bağlanır, o da olmazsa açıkça "Demo" yazan simülasyona geçer. API anahtarı gerekmez
ve depoda anahtar yoktur.

Sayfa açılışta tarayıcıdan konum izni ister; izin verilirse ve konum izlenen bölgedeyse harita oraya ortalanır. Sol üstteki hedef düğmesi ("Konumuma git") haritayı tekrar konuma getirir.

Gemiye tıklayınca sağdaki ayrıntı panelinde, varsa geminin açık lisanslı fotoğrafı Wikimedia Commons'tan gösterilir (önce IMO numarasıyla, IMO yoksa birebir ad eşleşmesiyle aranır; fotoğrafçı ve lisans altında yazılır). Bulunamazsa "fotoğraf bulunamadı" yazar.

## Ayarlar (ortam değişkenleri)

| Değişken | Varsayılan | Açıklama |
|---|---|---|
| `PORT` | `8080` | HTTP portu |
| `HOST` | `0.0.0.0` | Dinlenen adres |
| `UPSTREAM` | `openwaters` | `openwaters`, `openwaters-v0`, `aisstream` veya `none` |
| `AIS_TOKEN` | boş | İsteğe bağlı Open Waters kişisel anahtarı (daha yüksek limit) |
| `BBOX` | `40.78,28.80,41.27,29.32` | İzlenen bölge: minLat,minLon,maxLat,maxLon |
| `AIS_UDP_PORT` | boş | Kendi alıcınızdan NMEA almak için UDP portu (ör. `10110`) |

API uçları: `/api/health` (durum), `/api/vessels` (anlık liste, JSON), `/api/stream` (SSE).

## En gerçek zamanlı seçenek: kendi AIS alıcınız

Boğaz'ı gören bir çatıya konan ~30-40 dolarlık bir RTL-SDR alıcı ve VHF anten ile veriyi saniyesinde,
aracı olmadan alırsınız. Ücretsiz ve açık kaynaklı AIS-catcher yazılımı NMEA'yı UDP ile sunucuya yollar:

```bash
AIS_UDP_PORT=10110 node server/server.js
AIS-catcher -u 127.0.0.1 10110
```

Sunucu bu veriyi Open Waters verisiyle birleştirir; kaynak alanında "Kendi AIS alıcınız" görünür.
Çözücü 1/2/3, 4, 5, 18, 19, 21, 24, 27 tipindeki mesajları destekler ve pyais ile üretilmiş 203
test vektörüyle doğrulanmıştır. Alıcınızın verisini Open Waters'a da paylaşırsanız "contributor"
seviyesine geçip daha yüksek limitler alırsınız (koşulları openwaters.io'da).

## Harita

- Taban harita OpenStreetMap standart döşemeleridir (`tile.openstreetmap.org`). Yoğun ve herkese açık
  bir yayında OSM'nin döşeme kullanım politikası gereği kendi döşeme sunucunuzu ya da ticari bir OSM
  döşeme sağlayıcısını kullanın (`web/app.js` içindeki `L.tileLayer` adresi).
- Döşemeler yüklenemezse sayfa, içine gömülü OSM kıyı çizgisiyle (ODbL; geo-maps earth-lands-10m
  paketinden bölgeye kırpılmış) çalışmaya devam eder. Bu veri ve demo rotaları `tools/` altındaki
  Python betikleriyle yeniden üretilebilir.

## Testler

```bash
npm install   # yalnızca test bağımlılıkları: ws, jsdom
npm test
```

- `test/nmea.test.js`: NMEA çözücü, pyais ile üretilmiş 203 vektör ve gerçek örnek cümleler
- `test/server.test.js`: sahte Open Waters (WebSocket + REST) ve UDP ile uçtan uca sunucu testi
- `test/ui.test.js`: arayüzün demo, doğrudan ve sunucu modlarında açılıp gemileri listelemesi

## Lisanslar

Kod MIT. Harita verisi © OpenStreetMap katkıcıları (ODbL). Leaflet 1.9.4 BSD-2 (`web/vendor/leaflet`).
AIS verisi kaynağının koşullarına tabidir.
