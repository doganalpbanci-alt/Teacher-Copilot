# 🪄 AI Lesson Studio & Copilot

MEB müfredatı uyumlu **ders planlama ve materyal üretim asistanı**.
HTML / CSS / vanilla JS tabanlı, modüler bir arayüz; veri katmanı **Supabase** üzerinde çalışır.
İleride **Proje A (Classroom Hub)** veritabanı ile entegre olacak şekilde tasarlanmıştır.

> **Durum:** v0.2.0. Güvenlik yapılandırması, veritabanı şeması, veri erişim katmanı,
> UI iskeleti ve **Pedagojik Ders Planlayıcı Agent Engine** hazır.

---

## 🔐 Güvenlik (public repo)

- `.env`, `public/env.js`, `node_modules/`, `*.log` ve anahtar dosyaları `.gitignore` ile korunur.
- Kodda **hardcoded anahtar yoktur**; Supabase değerleri `src/js/config.js` üzerinden ortam
  değişkenlerinden okunur. Tarayıcıya yalnızca `VITE_` önekli değerler açılır.
- **OpenAI API anahtarı (BYOK):** Proje şu an GitHub Pages gibi sunucu içermeyen statik bir
  ortamda yayınlandığından, kullanıcı kendi OpenAI anahtarını sağ üstteki **"⚙️ API Ayarları"**
  penceresinden girer. Anahtar **yalnızca kullanıcının kendi tarayıcısında** (`localStorage`)
  tutulur, koda gömülmez, repoya veya Supabase'e gönderilmez — bkz. `src/js/services/apiKeyStore.js`.
  Bu istekler doğrudan tarayıcıdan `api.openai.com`'a gider; bu nedenle anahtar o tarayıcının
  ağ isteklerinde görünür durumdadır (paylaşılan/ortak cihazlarda kullanılmamalıdır). İleride bir
  backend/serverless katmana geçildiğinde `agentEngine.js` içindeki tek bir fonksiyon değiştirilerek
  anahtar sunucu tarafına taşınabilir.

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

## 🌐 Yayınlama (GitHub Pages)

`.github/workflows/deploy-pages.yml`, `main` branch'ine her push'ta projeyi Vite ile derleyip
GitHub Pages'e otomatik deploy eder. `vite.config.js` içindeki `base`, yalnızca build sırasında
`/Teacher-Copilot/` alt yoluna ayarlanır (dev sunucusu etkilenmez).

**Bir kereye mahsus manuel adım (repo sahibi tarafından yapılmalı):**
1. GitHub'da repo → **Settings → Pages**
2. **Build and deployment → Source** alanından **"GitHub Actions"** seçin
3. Bu branch `main`'e merge edildikten sonra workflow otomatik çalışır ve site
   `https://<kullanici>.github.io/Teacher-Copilot/` adresinde yayınlanır

Supabase ortam değişkenleri (`VITE_SUPABASE_URL` vb.) isteğe bağlıdır — **Settings → Secrets
and variables → Actions** altına eklenirse build'e dahil edilir; eklenmezse uygulama otomatik
olarak demo modda (localStorage) çalışmaya devam eder. **OpenAI anahtarı bu workflow'a hiç
girmez** — o, kullanıcı tarafından arayüzdeki "⚙️ API Ayarları" ile tarayıcıya girilir (BYOK).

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
        ├── config.js          # TEK ortam değişkeni (Supabase) okuma noktası
        ├── supabaseClient.js  # Supabase SDK singleton + tablo sabitleri
        ├── agentEngine.js     # Pedagojik Ders Planlayıcı Agent Engine (OpenAI, BYOK)
        ├── app.js             # Router + navigasyon + bağlantı/anahtar rozetleri
        ├── services/          # Veri erişim katmanı (Supabase ⇄ localStore)
        │   ├── curriculumService.js
        │   ├── bookService.js
        │   ├── lessonService.js
        │   ├── materialService.js
        │   ├── apiKeyStore.js # OpenAI anahtarının localStorage katmanı (BYOK)
        │   └── localStore.js
        ├── utils/
        │   └── fileParser.js  # CSV/JSON ayrıştırma, sütun eşleme
        └── ui/
            ├── dom.js               # DOM yardımcıları, toast, dropzone
            ├── apiSettingsModal.js  # ⚙️ API Ayarları modalı
            ├── lessonCard.js        # Agent çıktısının zaman çizelgeli kart render'ı
            └── views/                # 4 ana sekme
```

---

## 🧭 Sekmeler

| Sekme | Durum |
| --- | --- |
| 📁 **Müfredat & MEB Kitapları** | CSV/JSON yıllık plan içe aktarma ✅ · PDF yükleme (Storage) ✅ · PDF metin çıkarma ⏳ |
| 🪄 **Ders Planla (AI Studio)** | Sınıf/ünite/süre/not formu ✅ · Agent ile canlı JSON üretimi ✅ · Zaman çizelgeli kart ✅ · Supabase'e kaydet ✅ |
| 📚 **Geçmiş Ders Arşivi** | Listeleme, filtre, arama, düzenleme, feedback + puanlama ✅ |
| 🎮 **Hub Materyal Bağlantısı** | Materyal listesi + payload üretimi + JSON dışa aktarım ✅ · Hub API push ⏳ |

### 🪄 Pedagojik Ders Planlayıcı Agent Engine

`src/js/agentEngine.js`, ortaokul (5-8. sınıf) LGS İngilizce öğretimine özel bir sistem
promptuyla OpenAI Chat Completions API'sini (`response_format: json_object`) çağırır ve
şu yapıda bir ders planı üretir:

```json
{
  "title": "…",
  "target_outcomes": ["…"],
  "warm_up": { "time": "0-5 min", "activity": "…", "teacher_script": "…" },
  "presentation": { "time": "5-20 min", "target_vocab": ["…"], "grammar_point": "…" },
  "practice": { "time": "20-30 min", "reading_listening_task": "…" },
  "production_lgs": { "time": "30-38 min", "lgs_questions": ["…"] },
  "wrap_up_hub": { "time": "38-40 min", "recommended_hub_game": "…" }
}
```

Kullanım: **Ders Planla** sekmesinde sınıf, ünite/konu (müfredattan seç ya da elle yaz),
süre ve öğretmen notu girilir → "🪄 Agent ile Planla" ile üretim yapılır → sonuç sağ
panelde ikonlu/zaman çizelgeli bir kart olarak görüntülenir → "💾 Supabase'e Kaydet" ile
`lesson_plans` tablosuna (`presentation_flow` = tüm plan JSON'u, `listening_script` ve
`game_data` da ayrıca eşlenir) yazılır. Agent çağrılmadan önce OpenAI anahtarı yoksa
form otomatik olarak "⚙️ API Ayarları" penceresini açar.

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

1. `pdf.js` ile MEB kitap PDF'lerinden otomatik metin çıkarma.
2. Classroom Hub (Proje A) API entegrasyonu ile materyal push.
3. Supabase Auth + kullanıcı bazlı RLS politikaları.
4. Agent anahtarını sunucu tarafına taşıyan bir backend/serverless proxy (BYOK riskini ortadan kaldırmak için).
5. Arşivdeki kayıtlı derslerin de aynı zaman çizelgeli kartla (bkz. `ui/lessonCard.js`) görüntülenmesi.
