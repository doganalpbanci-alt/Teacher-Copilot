# 🪄 AI Lesson Studio & Copilot

MEB müfredatı uyumlu **ders planlama ve materyal üretim asistanı**.
HTML / CSS / vanilla JS tabanlı, modüler bir arayüz; veri katmanı **Supabase** üzerinde çalışır.
İleride **Proje A (Classroom Hub)** veritabanı ile entegre olacak şekilde tasarlanmıştır.

> **Durum:** İskelet sürüm (v0.1.0). Güvenlik yapılandırması, veritabanı şeması,
> veri erişim katmanı ve UI iskeleti hazır. **AI Agent mantığı henüz uygulanmadı.**

---

## 🔐 Güvenlik (public repo)

- `.env`, `public/env.js`, `node_modules/`, `*.log` ve anahtar dosyaları `.gitignore` ile korunur.
- Kodda **hardcoded anahtar yoktur**; tüm değerler `src/js/config.js` üzerinden ortam değişkenlerinden okunur.
- Tarayıcıya yalnızca `VITE_` önekli değerler açılır. **`OPENAI_API_KEY` istemciye asla açılmaz** —
  AI çağrıları sunucu tarafında (Supabase Edge Function / backend) yapılacaktır.

---

## 🚀 Kurulum

```bash
# 1. Bağımlılıklar
npm install

# 2. Ortam değişkenleri
cp .env.example .env
#    .env içine Supabase URL + anon key yazın

# 3. Geliştirme sunucusu
npm run dev
```

Supabase yapılandırılmadan da uygulama açılır: **demo mod**da veriler
`localStorage` üzerinde tutulur, arayüz uçtan uca denenebilir.

### Veritabanı

Supabase Dashboard → **SQL Editor** → `db/schema_planner.sql` dosyasını yapıştırıp çalıştırın.
Script idempotent'tir; tabloları, indeksleri, RLS politikalarını ve `meb-books` storage bucket'ını oluşturur.

---

## 🗂️ Proje yapısı

```
.
├── index.html                 # Uygulama kabuğu (sidebar + topbar + view root)
├── db/
│   └── schema_planner.sql     # Supabase şeması (4 tablo + RLS + storage)
├── public/
│   └── env.example.js         # Build'siz kullanım için runtime env örneği
└── src/
    ├── styles/                # base · layout · components · views
    └── js/
        ├── config.js          # TEK ortam değişkeni okuma noktası
        ├── supabaseClient.js  # Supabase SDK singleton + tablo sabitleri
        ├── app.js             # Router + navigasyon + bağlantı rozeti
        ├── services/          # Veri erişim katmanı (Supabase ⇄ localStore)
        │   ├── curriculumService.js
        │   ├── bookService.js
        │   ├── lessonService.js
        │   ├── materialService.js
        │   └── localStore.js
        ├── utils/
        │   └── fileParser.js  # CSV/JSON ayrıştırma, sütun eşleme
        └── ui/
            ├── dom.js         # DOM yardımcıları, toast, dropzone
            └── views/         # 4 ana sekme
```

---

## 🧭 Sekmeler

| Sekme | Durum |
| --- | --- |
| 📁 **Müfredat & MEB Kitapları** | CSV/JSON yıllık plan içe aktarma ✅ · PDF yükleme (Storage) ✅ · PDF metin çıkarma ⏳ |
| 🪄 **Ders Planla (AI Studio)** | Parametre formu + taslak kaydı ✅ · PPP akışı iskeleti ✅ · Agent üretimi ⏳ |
| 📚 **Geçmiş Ders Arşivi** | Listeleme, filtre, arama, düzenleme, feedback + puanlama ✅ |
| 🎮 **Hub Materyal Bağlantısı** | Materyal listesi + payload üretimi + JSON dışa aktarım ✅ · Hub API push ⏳ |

### Yıllık plan CSV formatı

Türkçe ve İngilizce başlıklar tanınır:

```csv
sinif,hafta,unite_no,unite_adi,kazanimlar
7,1,1,Appearance,"E7.1.L1. Öğrenciler kişileri tanır; E7.1.S1. Kişi betimler"
7,2,1,Appearance,E7.1.R1. Kısa metinleri okur
```

---

## 🗃️ Veri modeli

| Tablo | Amaç |
| --- | --- |
| `curriculum_plans` | MEB yıllık planı: sınıf, ünite, hafta, kazanımlar (JSONB) |
| `meb_books` | Ders kitabı PDF URL'i + çıkarılan metin |
| `lesson_plans` | Ders planı: PPP akışı (JSONB), dinleme metni, oyun verisi, feedback, puan |
| `materials` | Derse bağlı materyaller: `GAME` / `WORKSHEET` / `LISTENING` / `SLIDE` |

---

## 🛣️ Sonraki adımlar

1. AI Agent katmanı (ders planı, dinleme metni, oyun verisi üretimi) — sunucu tarafında.
2. `pdf.js` ile MEB kitap PDF'lerinden otomatik metin çıkarma.
3. Classroom Hub (Proje A) API entegrasyonu ile materyal push.
4. Supabase Auth + kullanıcı bazlı RLS politikaları.
