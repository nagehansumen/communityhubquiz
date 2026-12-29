# Community Hub · Quiz Night Web App

İstanbul **Community Hub** için 30 masalık Quiz Night etkinliklerinde tahta & kalem yerine kullanılmak üzere tasarlanmış, **QR tabanlı, mobil öncelikli ve gerçek zamanlı** iki taraflı web uygulaması.

## İki Basit Ekran

1. **Misafir Ekranı (`/`)** — Mobil öncelikli:
   - Misafirler masadaki QR kodu (örn. `/?masa=12`) veya genel salon QR kodunu okutup bağlanır.
   - Masa numarasını (1–30) ve takım adını bir kez girer.
   - Moderatör soruyu sorduğunda cevabını yazar ve **Cevabı Gönder**'e basar; süre kilitlenene kadar güncelleyebilir.
   - Aynı masadan birden fazla kişi bağlansa bile masanın son cevabı anlık senkronize olur.
2. **Moderatör & Kontrol Paneli (`/admin`)** — Bilgisayar, tablet veya mobil uyumlu:
   - **Hızlı Cevap Kontrolü**: Tüm 30 masanın cevapları saniyesi saniyesine düşer. Tek tıkla **✓ Doğru** / **✕ Yanlış** verilir.
   - **Aynı Cevapları Grupla**: 15 masa aynı doğru cevabı yazdıysa tek tıkla 15 masayı birden onaylayarak 3 kontrol görevlisinin işini tek kişiyle saniyeler içinde çözer.
   - **Soru Kilitleme & Sonraki Soru**: Süre bitince tek tıkla cevapları kilitleyin, yeni soruyu tüm 30 telefonda anında açın.
   - **İtiraz & Geçmiş Ekranı**: Her cevabın ilk gönderim saati, düzenleme geçmişi ve değerlendirmesi saklanır; itiraz halinde masa veya soru filtresiyle anında kontrol edilip karar güncellenebilir.
   - **30 Masa QR Kartı (Yazdırılabilir A4)**: Uygulama içinden (harici internet servisine gerek kalmadan) 30 masa için tek tek QR kartları üretip yazdırabilir/lamine edebilirsiniz.

## 5 – 8 Saat Veri Saklama ve Otomatik Silme

- Her Quiz Night oturumu **en az 5 saat, en fazla 8 saat** (varsayılan **6 saat**) boyunca diskte (`data/session.json`) saklanır.
- Olası elektrik/tarayıcı kapanmasında veriler kaybolmaz; itirazlar gece boyunca kontrol edilebilir.
- Süre dolduğunda arka plan temizleyicisi tüm masa ve cevap verilerini **otomatik olarak siler** ve bir sonraki Quiz Night için temiz bir oturum açar.
- İstenirse panelden **Oturumu Sıfırla & Yeni Quiz Night Başlat** ile yeni etkinlik hemen başlatılabilir.

## Hızlı Çalıştırma

### Seçenek 1: macOS'ta Kurulumsuz Yerel Çalıştırma (Ruby)
```bash
ruby local-server.rb
```

### Seçenek 2: Node.js ile Çalıştırma (Canlı Sunucu / Bulut)
Harici `npm install` bağımlılığı yoktur — saf Node.js (18+) ile çalışır:
```bash
ADMIN_PIN=hub2026 RETENTION_HOURS=6 PORT=3000 node server.js
```

Açılan adresler:
- **Misafir Ekranı:** `http://localhost:3000/` (veya `http://<bilgisayar-ip>:3000/?masa=1`)
- **Moderatör Paneli:** `http://localhost:3000/admin` (Varsayılan kod: `hub2026`)

### Seçenek 3: Sunucusuz Hızlı Önizleme
`public/index.html` ve `public/admin.html` dosyalarını aynı tarayıcıda iki yan yana sekmede doğrudan açabilirsiniz (Yerel Demo modu `BroadcastChannel` + `localStorage` ile anlık senkronize çalışır).

## Canlıya Alma (Render / Railway / Fly.io)
Bu klasörü bir Git reposuna yükleyip **Render**, **Railway** veya **Fly.io** üzerinde Node.js servisi olarak (`npm start`) yayınlamanız yeterlidir.
Ortam değişkenleri:
- `ADMIN_PIN`: Moderatör giriş kodu (varsayılan: `hub2026`)
- `RETENTION_HOURS`: `5`, `6`, `7` veya `8` (varsayılan: `6`)
- `TABLE_COUNT`: Masa sayısı (varsayılan: `30`)
- `PORT`: Sunucu portu (varsayılan: `3000`)
