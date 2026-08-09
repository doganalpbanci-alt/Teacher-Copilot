# 🪄 AI Lesson Studio & Copilot

MEB müfredatı uyumlu **ders planlama ve materyal üretim asistanı**.
HTML / CSS / vanilla JS tabanlı, modüler bir arayüz; veri katmanı **Supabase** üzerinde çalışır.
İleride **Proje A (Classroom Hub)** veritabanı ile entegre olacak şekilde tasarlanmıştır.

> **Durum:** v0.7.0. Güvenlik yapılandırması, veritabanı şeması, veri erişim katmanı,
> UI iskeleti, tekli ders Agent Engine'i, PDF metin ayıklama, 4 materyal alt-üreticisi,
> arşivde satır içi düzenleme + feedback loop VE **Otonom Ünite Modu** (3 aşamalı
> Multi-Agent Pipeline + self-correction + canlı ajan akışı + 0 maliyetli önbellekleme +
> zorla yeniden üretim) hazır. Ayrıca **Yıllık Plan Ayrıştırıcı** ile PDF halindeki MEB
> yıllık planları da agent yardımıyla içe aktarılabiliyor; Otonom Ünite Modu'na eklenen
> **Playful Summer School** modu, 1-4. sınıf karma yaz okulu gruplarına yönelik çok
> günlü, eğlenceli/etkinlik tabanlı program üretebiliyor. Açılış ekranı artık kalıcı
> hafızalı, tool-calling destekli bir **🏠 Ana Sayfa site asistanı**: sohbetle ders/ünite/
> materyal ürettirebilir, arayıp listeleyebilir, onay isteyerek silebilirsiniz. Agent motoru
> **Anthropic Claude API** (varsayılan model **Claude Sonnet 5**) kullanır - daha derin/
> yapılandırılmış içerik üretimi için bilinçli olarak seçildi (bkz. `apiKeyStore.js`).
> Maliyet için: sistem promptları önbelleğe alınıyor (prompt caching), görev başına
> "effort" seviyesi ayarlanıyor, tüm dahili talimatlar İngilizce'ye çevrildi (yalnızca
> talimatlar - öğretmene giden ders içerikleri hâlâ Türkçe) ve dönem başı gibi büyük
> hacimli üretimler için **📦 Toplu Üret** (Batch API, %50 indirimli, arka planda) modu
> eklendi (bkz. "💸 Maliyet Optimizasyonları" bölümü).

---

## 🔐 Güvenlik (public repo)

- `.env`, `public/env.js`, `node_modules/`, `*.log` ve anahtar dosyaları `.gitignore` ile korunur.
- Supabase değerleri `src/js/config.js` üzerinden ortam değişkenlerinden okunur; `VITE_SUPABASE_URL` /
  `VITE_SUPABASE_ANON_KEY` env ile HER ZAMAN başka bir projeye geçirilebilir. Bu ikilinin
  varsayılan bir proje için `config.js` içinde **kasıtlı olarak** kodda durduğunu fark
  edeceksiniz - bu bir hata değil: Supabase'in güvenlik modelinde erişim kontrolü anahtarın
  gizliliğiyle değil, veritabanındaki Row Level Security politikalarıyla sağlanır; anon/
  publishable key zaten derlenmiş JS paketine gömülüp herkese açık hale gelir (bkz. aşağıdaki
  RLS notu). **Gerçek gizli anahtarlar** (ANTHROPIC_API_KEY, Supabase **service_role** key) bunun
  DIŞINDADIR ve hiçbir zaman koda/repoya yazılmaz. Tarayıcıya yalnızca `VITE_` önekli değerler açılır.
- **Anthropic (Claude) API anahtarı (BYOK):** Proje şu an GitHub Pages gibi sunucu içermeyen statik bir
  ortamda yayınlandığından, kullanıcı kendi Anthropic anahtarını sağ üstteki **"⚙️ API Ayarları"**
  penceresinden girer. Anahtar **yalnızca kullanıcının kendi tarayıcısında** (`localStorage`)
  tutulur, koda gömülmez, repoya veya Supabase'e gönderilmez — bkz. `src/js/services/apiKeyStore.js`.
  Bu istekler doğrudan tarayıcıdan `api.anthropic.com`'a gider (`anthropic-dangerous-direct-browser-access`
  header'ıyla); bu nedenle anahtar o tarayıcının ağ isteklerinde görünür durumdadır (paylaşılan/ortak
  cihazlarda kullanılmamalıdır). İleride bir backend/serverless katmana geçildiğinde `agentEngine.js`
  içindeki tek bir fonksiyon değiştirilerek anahtar sunucu tarafına taşınabilir.
- **Agent'ın ürettiği oyun kodu sandbox'lanır:** "🎮 HTML5 Oyun Kodu Üret" ile üretilen HTML/JS,
  `allow-same-origin` OLMADAN yalnızca `sandbox="allow-scripts"` ile bir `<iframe>` içinde
  çalıştırılır (bkz. `ui/materialGeneratorModal.js`). Bu, üretilen kodu opak bir origin'e
  hapseder; sayfanın `localStorage`'ına (Anthropic anahtarı dahil) veya DOM'una erişemez.
- **MEB kitap PDF'leri hiçbir yere yüklenmez:** Metin, `pdf.js` (CDN'den yüklenen üçüncü parti
  kütüphane) ile tamamen tarayıcı içinde ayıklanır; veritabanına yalnızca ayıklanan düz metin
  yazılır - dosyanın kendisi ne Supabase Storage'a ne başka bir yere gönderilir.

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
Script idempotent'tir; tabloları, indeksleri, RLS politikalarını ve `meb-books` storage bucket'ını
oluşturur - script değiştiğinde (örn. yeni bir tablo/politika eklendiğinde) mevcut projelerde de
**tekrar çalıştırılması güvenlidir**.

**RLS modeli:** Uygulamanın henüz bir giriş (Supabase Auth) sistemi yok - BYOK, tek kullanıcılı
kişisel bir araç olarak tasarlandı ve her istek yalnızca **anon** anahtarla yapılıyor. Bu yüzden
tüm tablolarda anon rolüne tam CRUD (select/insert/update/delete) açıktır; `authenticated`
politikası ileride gerçek bir login akışı eklenirse diye korunur ama şu an hiçbir isteğe
ulaşılmıyor. **Bunu atlarsanız** (yalnızca eski bir "anon: sadece okuma" politikasıyla kalırsanız)
uygulama verileri LİSTELEYEBİLİR ama HİÇBİR ŞEY KAYDEDEMEZ - `new row violates row-level security
policy` hatası alırsınız; çözüm, güncel `schema_planner.sql`'i tekrar çalıştırmaktır.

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
olarak demo modda (localStorage) çalışmaya devam eder. **Anthropic anahtarı bu workflow'a hiç
girmez** — o, kullanıcı tarafından arayüzdeki "⚙️ API Ayarları" ile tarayıcıya girilir (BYOK).

### 📱 PWA - telefona kurulum

Uygulama `vite-plugin-pwa` ile bir Progressive Web App olarak paketlenir (`vite.config.js`);
build sırasında bir `manifest.webmanifest` ve bir service worker (`sw.js`) üretilir. Service
worker **yalnızca** build edilen statik uygulama kabuğunu (JS/CSS/HTML/ikonlar) önbelleğe alır -
Supabase/Anthropic gibi çapraz-origin API çağrılarına hiç dokunmaz (Workbox varsayılanı zaten
yalnızca same-origin GET isteklerini önbelleğe alır), bu yüzden gerçek zamanlı veri asla bayat
bir önbellekten servis edilmez.

**iPhone'da kurulum:** Safari'de siteyi açın → Paylaş (⬆️) → **"Ana Ekrana Ekle"**. Uygulama
kendi ikonuyla (bkz. `public/icons/`, `🪄` markası) ve adres çubuğu olmadan (`display: standalone`)
açılır. `apple-mobile-web-app-status-bar-style: black-translucent` içerik durum çubuğunun
altına kadar uzanır - bu yüzden `base.css`'teki `--safe-top`/`--safe-bottom` (`env(safe-area-inset-*)`)
değişkenleri topbar, alt sekme çubuğu ve modallerde çentik/home-indicator alanına çarpmayı önler.
Android/Chrome'da tarayıcı `manifest.webmanifest`'i otomatik algılayıp bir kurulum istemi gösterir.

### 📱 Mobil arayüz

860px altındaki ekranlarda sol kenar çubuğu kaybolur, yerine `layout.css`'teki tek bir medya
sorgusuyla `.sidebar` öğesinin kendisi ekranın altına sabitlenmiş bir **sekme çubuğuna**
(bottom tab bar) dönüşür - simge + kısa etiket (`.nav-item__label-short`), 44px+ dokunma
hedefleri, `env(safe-area-inset-bottom)` payı. Bu, çekmece/hamburger menüden daha standart bir
telefon gezinme deseni olduğu için ayrı bir aç/kapa adımı gerektirmez. Aynı kırılma noktasında
modaller ortada dar bir kutu yerine alttan açılan bir "sheet"e (iOS'ta tanıdık bir desen)
dönüşür, topbar'daki alt başlık/ortam rozeti gibi ikincil bilgiler gizlenir, ve Hub'daki
materyal satırları gibi yoğun bileşenler tek sütuna sarar.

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
        ├── agentEngine.js     # Ana ders planı + 3 alt materyal üreticisi (Claude, BYOK)
        ├── app.js             # Router + navigasyon + bağlantı/anahtar rozetleri
        ├── services/          # Veri erişim katmanı (Supabase ⇄ localStore)
        │   ├── curriculumService.js
        │   ├── bookService.js
        │   ├── lessonService.js
        │   ├── materialService.js
        │   ├── chatService.js # Ana Sayfa asistanının kalıcı sohbet geçmişi
        │   ├── apiKeyStore.js # Anthropic anahtarının localStorage katmanı (BYOK)
        │   ├── batchService.js # 📦 Toplu Üret iş takibi (localStorage, batch id ⇄ üniteler)
        │   └── localStore.js
        ├── utils/
        │   ├── fileParser.js  # CSV/JSON ayrıştırma, sütun eşleme, pdf.js metin ayıklama
        │   └── download.js    # downloadJSON() + slugify() (JSON dışa aktarım)
        └── ui/
            ├── dom.js                     # DOM yardımcıları, toast, dropzone
            ├── apiSettingsModal.js        # ⚙️ API Ayarları modalı
            ├── materialGeneratorModal.js  # 🎮/🎧/📺/📝 materyal üretici modalı (sandbox'lı oyun önizleme)
            ├── agentThoughtStreamModal.js # 🧠 Canlı Ajan Akışı - pipeline'ın gerçek zamanlı log paneli
            ├── autonomousUnitPanel.js     # 🤖 Otonom Ünite Modu paneli (Ders Planla'nın 2. modu)
            ├── bulkGeneratePanel.js       # 📦 Toplu Üret paneli (Ders Planla'nın 3. modu, Batch API)
            ├── lessonCard.js              # Zaman çizelgeli kart render'ı (Studio + Arşiv ortak)
            ├── lessonEditForm.js          # Arşivde satır içi düzenleme formu
            └── views/                      # homeView + 4 ana sekme
```

---

## 🧭 Sekmeler

| Sekme | Durum |
| --- | --- |
| 🏠 **Ana Sayfa** | Kalıcı hafızalı, tool-calling destekli site asistanı ✅ - varsayılan açılış ekranı |
| 📁 **Müfredat & MEB Kitapları** | CSV/JSON yıllık plan içe aktarma ✅ · **PDF yıllık plan → Yıllık Plan Ayrıştırıcı agent** ✅ · PDF'ten tarayıcı içi metin ayıklama (pdf.js) ✅ |
| 🪄 **Ders Planla (AI Studio)** | **Tekli Ders**: form ✅ · canlı JSON üretimi ✅ · zaman çizelgeli kart ✅ · kaydet ✅ · 4 materyal alt-üreticisi ✅ · boş kelime listesinde oyun üretim uyarısı ✅ — **Otonom Ünite Modu**: 3 aşamalı Multi-Agent Pipeline ✅ · canlı ajan akışı ✅ · self-correction ✅ · önbellekleme ✅ · 🔁 zorla yeniden üretim ✅ · son görüntülenen bloğu hatırlama ✅ · **🎈 Playful Summer School modu (1-4. sınıf karma yaz okulu)** ✅ — **📦 Toplu Üret**: Batch API ile çok sayıda dersi %50 indirimli, arka planda üretme ✅ |
| 📚 **Geçmiş Ders Arşivi** | Listeleme, filtre, arama, satır içi düzenleme, feedback + puanlama ✅ · **⬇️ tek ders / 📦 tüm dersler paketini .zip olarak indir** ✅ |
| 🎮 **Hub Materyal Bağlantısı** | Materyal listesi + **👁️ Aç (oyun/sunum oynat, worksheet önizle+yazdır, dinleme metnini oku)** ✅ · payload üretimi + JSON dışa aktarım ✅ · satır silme ✅ · Hub API push ⏳ |

### 🪄 Pedagojik Ders Planlayıcı Agent Engine

`src/js/agentEngine.js`, ortaokul (5-8. sınıf) LGS İngilizce öğretimine özel bir sistem
promptuyla Anthropic Claude Messages API'sini (varsayılan model **Claude Sonnet 5**) çağırır
ve şu yapıda bir ders planı üretir:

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
`game_data` da ayrıca eşlenir) yazılır. Agent çağrılmadan önce Anthropic anahtarı yoksa
form otomatik olarak "⚙️ API Ayarları" penceresini açar.

**Geri bildirim döngüsü (feedback loop):** Yeni bir ders üretilirken, aynı sınıf için
Arşiv'de daha önce girilmiş öğretmen geri bildirimleri (`teacher_feedback`, aynı ünite
öncelikli, en fazla 5 kayıt) otomatik olarak toplanıp agent'ın prompt'una eklenir; sistem
talimatı, düşük puanlı/olumsuz dönütlerdeki sorunları yeni planda tekrarlamamasını söyler.

### 🤖 Otonom Ünite Modu - 3 Aşamalı Multi-Agent Pipeline

**Ders Planla** sekmesinin üstündeki **🎯 Tekli Ders / 🤖 Otonom Ünite Modu** anahtarıyla
geçilir. Bu modda tek bir ders yerine bir ÜNİTE planlanır; `agentEngine.js#runUnitPipeline`
üç ajanı sırayla (gerekirse döngüsel olarak) çalıştırır:

1. **AG-1 Curriculum Planner** — üniteyi 3-6 adet 40 dakikalık ders bloğuna böler. Serbest
   metin girdisi verilmişse (aşağıya bakın) sınıf/ünite/blok/bağlamı da bu adımda çıkarır.
2. **AG-2 Content Generator** — istenen blok için tam PPP planı üretir; sınıf seviyesine göre
   **Kademeli Mod**'a uyar (aşağıya bakın).
3. **AG-3 Pedagogical Critic (Self-Reflective Evaluator)** — planı zamanlama (40 dk sınırı),
   bilişsel yük ve LGS uyumluluğu açısından KATI biçimde denetler, 0-100 pedagoji puanı verir.
   85 altı puan **REDDEDİLİR**; AG-3'ün somut düzeltme talimatıyla AG-2 yeniden çağrılır. Bu
   döngü en fazla **2 revizyon** (toplam 3 deneme) ile sınırlıdır - onay gelmese bile en iyi
   versiyon, düşük puan uyarısıyla birlikte gösterilir (sonsuz döngü/maliyet riski olmaz).

**🧠 Canlı Ajan Akışı (Live Agent Mission Control):** Pipeline çalışırken terminal görünümlü
bir panel açılır ve her ajan çağrısının başlama/bitme anında gerçek zamanlı log satırları
yayınlanır (`ui/agentThoughtStreamModal.js`) - örn:

```
[AG-1: Curriculum Planner] 🔵 "Friendship" ünitesi 4 ders bloğuna bölünüyor…
[AG-2: Content Generator] 🟡 2. Ders için PPP akışı ve LGS soruları üretiliyor…
[AG-3: Pedagogical Critic] 🔴 Plan reddedildi (Puan: 62/100): Çeldirici analizi eksik…
[AG-3: Pedagogical Critic] 🟢 Revize onaylandı (Pedagoji Puanı: 95/100). Kart oluşturuluyor.
```

Bu satırlar **simülasyon değildir** - her biri pipeline'ın o an gerçekten yaptığı bir Anthropic
API çağrısına birebir karşılık gelir.

**🎯 Kademeli Mod Mimarisi (grade-based pedagogy):** Sınıf seçimine göre AG-2'nin sistem
promptu otomatik değişir, ayrı bir seçici yoktur:

| Sınıf | Mod | İçerik |
| --- | --- | --- |
| 🎈 0 (Yaz Okulu / 1-4. Sınıf Karma) | 🎈 Playful Summer School | Tamamen eğlenceli/etkinlik tabanlı (şarkı, TPR, oyun), sunum akışlı, dilbilgisi metadili yok - aşağıya bakın |
| 5, 6, 7 | 🎮 Communicative & Interactive | Oyunlaştırılmış öğrenme, dinleme/konuşma ağırlıklı, kelime odaklı, hafif ders sonu alıştırması |
| 8 | 🎯 LGS Mastery & Strategy | Dersin ≥%40'ı LGS soru çözümü, Yeni Nesil (tablo/grafik/diyalog) soru tipi, **Çeldirici Analizi**, **Öğretmen Soru Çözüm Stratejisi Script'i** |

LGS Mastery modunda üretilen ek alanlar (`distractor_analysis`, `teacher_strategy_script`),
ders kartında "🎓 LGS Strateji & Çeldirici Analizi" adında ayrı bir zaman çizelgesi adımı
olarak (yalnızca doluysa) görüntülenir ve arşivde de düzenlenebilir.

**🎈 Playful Summer School modu (1-4. sınıf karma yaz okulu):** Sınıf seçicideki
"🎈 Yaz Okulu (1-4. Sınıf Karma)" seçeneği gerçek bir MEB sınıf seviyesi DEĞİL, bir
sentinel değerdir (`grade_level = 0`) - seçildiğinde müfredat/ünite dropdown'u boş kalır
(bu yaş grubu için MEB müfredat tablosu yok) ve bir uyarı kutusu görünür. Program, konuyu
"elle yazın" alanına ya da doğrudan **🤖 Otonom Asistan Girdisi**'ne serbest metinle
anlatılarak üretilir - örn:

> "4 farklı gün, her gün 2'şer ders, yaşları 1-4. sınıf arası karma bir grup, eğlenceli ve
> etkinlik tabanlı olsun, boş zaman kalmasın, ilk derste tanışmaya yer verilsin."

- **AG-1**, cümledeki gün × ders sayısını (burada 4 × 2 = 8) tanır ve TAM olarak o sayıda
  40 dakikalık blok üretir (normal ünitelerdeki 3-6 blok sınırı bu modda geçerli değildir);
  her günü ayrı bir temaya (Gün 1: Tanışma + Renkler, Gün 2: Hayvanlar, ... gibi) ayırır.
- **AG-2**, dilbilgisi terimi kullanmaz; ders tamamen şarkı/TPR/oyun/sanat etkinliğiyle,
  bir **sunum (slayt) akışı** üzerinden ilerler (`teacher_script` içinde "🖼️ Slayt X: ..."
  şeklinde referanslarla) ve 40 dakikanın tamamı doludur (boş zaman bırakılmaz). Gerekirse
  ilgili adımda "📝 Worksheet dağıtılsın: ..." notu bırakır - öğretmen bu notu görüp
  aşağıdaki **Worksheet Üret** ile o kağıdı üretip yazdırabilir. **1 numaralı blok**
  (programın ilk dersi) MUTLAKA bir tanışma/ice-breaker etkinliğiyle açılır.
- **AG-3**, bu moda özel kriterlerle denetler: LGS/sınav formatı OLMAMALI, 40 dakikanın
  tamamı dolu olmalı, 1. blokta tanışma etkinliği eksikse REDDEDİLİR.
- Ders kartında "Production (LGS)" adımı bu modda otomatik olarak "🎨 Ana Etkinlik" olarak
  yeniden etiketlenir (bkz. `ui/lessonCard.js`) - alan adı kod içinde aynı kalır
  (`production_lgs`), yalnızca görünüm/etiket değişir.
- Tekli Ders (Studio'nun tek-blok modu) bu seçeneği SUNMAZ, çünkü o mod hâlâ sabit,
  ortaokul/LGS odaklı tek bir sistem promptu kullanır (`generateLessonPlan`) - çok-günlü/
  yaş-karma bir program için tasarlanmamıştır. Yaz okulu programları için her zaman
  **Otonom Ünite Modu** kullanılmalıdır.

**🤖 Tek Cümle ile Otonom Girdi:** "Otonom Asistan Girdisi" kutusuna örneğin *"Yarın 8-A ile
Friendship 3. derse giriyoruz, geçen ders okumada zorlandılar"* yazmak yeterlidir - AG-1 bu
cümleden sınıfı, üniteyi, ders bloğunu ve bağlamı (şube adı dahil) otomatik çıkarır; form
alanları yalnızca cümlede belirtilmeyen bilgiler için yedek olarak kullanılır. Şube adı
(“8-A”) veritabanında ayrı bir sütun olarak tutulmaz, yalnızca o üretim için agent'a bağlam
notu olarak geçirilir.

**💾 0 Maliyetli Önbellekleme:** `lesson_plans` tablosuna eklenen `block_no` sütunu ile
(sınıf, ünite, blok no) üçlüsü indekslenir. Aynı sorgu (örn. "8. sınıf Friendship 3. ders")
tekrar geldiğinde `lessonService.findCachedBlock()` kaydı doğrudan Supabase'den döner - AG-2/
AG-3 hiç çağrılmaz, Canlı Ajan Akışı'nda "💾 önbellekte bulundu" satırı görünür. Blok
haritasındaki her ders, tıklanarak ayrı ayrı üretilir/görüntülenir (lazy: yalnızca istenen
blok tam üretilir, diğerleri AG-1'in taslak başlık/odak bilgisiyle bekler).

**🔁 Zorla Yeniden Üretim:** Görüntülenen bloğun kart başlığındaki "🔁 Bu Bloğu Yeniden Üret"
butonu, onay penceresinden sonra önbelleği bilerek yoksayıp `forceRegenerate: true` ile
pipeline'ı yeniden çalıştırır (AG-2/AG-3 tekrar çağrılır, yeni sonuç eski kaydın üzerine
kaydedilebilir). Ayrıca form aynı sınıf/ünite ile tekrar gönderildiğinde (stepper'daki başka
bir bloğa geçilmeden), pipeline otomatik olarak **son görüntülenen bloğa** döner - her
resubmit'te 1. bloğa sıfırlanmaz.

**⚠️ Hata mesajları:** `chatCompletion`, Anthropic'ten dönen 401 (geçersiz anahtar) ve 429
(rate limit/kota) durumlarını ayırt eder - kota/bakiye sorunlarında kullanıcıya
`console.anthropic.com` kontrolü önerilir, aksi halde geçici rate-limit için birkaç saniye
sonra tekrar denemesi söylenir; 5xx sunucu hatalarında ayrı bir "geçici sorun" mesajı
gösterilir - tüm mesajlar toast olarak Türkçe verilir.

### 🧪 Materyal Alt-Üreticileri (sub-agents)

Üretilen ders kartının altındaki 4 buton, aynı `agentEngine.js` çağrı katmanını kullanarak
plana özel (hedef kelimeler, dilbilgisi noktası, kazanımlar) ek materyaller üretir; her biri
kendi modalinde önizlenip `materials` tablosuna kaydedilebilir veya `.json` olarak indirilebilir:

| Buton | Çıktı | Kayıt tipi |
| --- | --- | --- |
| 🎮 HTML5 Oyun Kodu Üret | Çarkıfelek / eşleştirme / kelime avı - tek dosyalık, çalışan HTML/JS | `GAME` |
| 🎧 Listening Metni Üret | Senaryo + 30-45 sn öğretmen okuma pasajı + 3 anlama sorusu | `LISTENING` |
| 🖼️ Ders Sunumu Üret | Görsel olarak zengin, tek dosyalık HTML5 slayt gösterisi (başlık + kelime başına 1 slayt + kapanış) | `SLIDE` |
| 📝 Worksheet Üret | Bastırılabilir, 2-4 bölümlü, en az 12 maddelik çalışma kağıdı (öğrenci yönergesi + maddeler) + öğretmen için cevap anahtarı | `WORKSHEET` |

Materyal, ders henüz Supabase'e kaydedilmemişse `lesson_id: null` ile kaydedilir (bağlantısız);
ders kaydedildikten sonra üretilen materyaller otomatik olarak o dersin `id`'sine bağlanır.
Hub ekranındaki her satırda bir "👁️ Aç" ve bir "Sil" butonu bulunur (silme, onay penceresiyle
ve geri alınamaz). **"👁️ Aç"**, `materialGeneratorModal.js#openMaterialViewerModal` üzerinden
o materyalin tipine uygun gerçek görüntüleyiciyi açar - oyunu/sunumu doğrudan iframe'de
oynatır (+ "Tam Ekran Aç/Sun"), worksheet'i önizler ve yazdırır, dinleme metnini okur. Bu,
kaydedildikten sonra bir materyalin JSON önizlemesinden başka hiçbir yerde tekrar
AÇILAMADIĞI bir eksikliği kapatır - önceden yalnızca üretim anındaki geçici modalde
görüntülenebiliyordu.

**🧪 Materyal Denetçisi (deterministik QA + otomatik yeniden üretim):** `GAME`, `WORKSHEET`
ve `SLIDE` üreticilerinin her biri, ders planları için AG-3'ün yaptığı denetimin materyal
üretimindeki karşılığı olan bir doğrulama katmanından geçer - LLM'siz, dolayısıyla ucuz ve
güvenilir, deterministik kurallarla:
- **Oyun:** Başlangıçta `visibility:hidden`/`display:none`/`opacity:0` ile gizlenmiş
  tıklanabilir bir kart/buton var mı (geçmişte gerçekten yaşanan, oyunu tamamen kıran bir
  hata) + çarkıfelek türünde gerçek bir `conic-gradient` + `rotate()` animasyonu var mı.
- **Worksheet:** Toplam madde sayısı bir sayfayı gerçekten dolduracak kadar (en az 12) mı +
  kağıtta karşılığı olmayan bir yönerge kalıbı ("çizgiyle eşleştir", "resmi boya" vb.) var mı.
- **Sunum:** Hedef kelime sayısına göre yeterli slayt derinliği var mı + CSS `gradient`
  kullanımı (estetik zenginlik) + klavye ok tuşlarıyla gezinme var mı + bir CSS "özgüllük
  tuzağı" var mı (bir slayt türünün kendi iç düzeni - örn. kelime ızgarası için
  `display: grid` - slaytı göster/gizle eden `.slide.active` kuralı tarafından sessizce
  ezilip HİÇ uygulanmaması; geçmişte gerçekten yaşanmış, "Sayılar" gibi çok kelimeli
  derslerde ızgarayı kıran bir hata).

Sorun bulunursa, TESPİT EDİLEN SOMUT sorun modele geri beslenerek materyal en fazla 3
denemeye kadar otomatik olarak yeniden üretilir - öğretmen elle "Yeniden Üret"e basmadan
önce zaten en iyi versiyon üretilmiş olur. Sonuç, önizleme modalında küçük bir "✅ Materyal
Denetçisi kontrolünden geçti" / "⚠️ ... hâlâ şu sorunları işaretledi" rozetiyle gösterilir
(bkz. `agentEngine.js` içindeki `validateGameHtml` / `validateSlideHtml` /
`generateWorksheet`'in denetim mantığı, ve `materialGeneratorModal.js#qaBadgeHTML`).

Hedef kelime sayısı 8'i geçen derslerde (örn. 1-20 arası sayılar), sunum üreticisi HER
kelimeye ayrı slayt ayırmaz (dersi gereksiz uzatır) - bunun yerine kelimeleri 5'erli gruplar
halinde slaytlara böler (bkz. `generateSlidePresentation` içindeki `useGroups`/`GROUP_SIZE`
mantığı).

**🤖 Otomatik sunum üretimi (Yaz Okulu modu):** Playful Summer School modundaki (grade_level
0) bir dersin script'i zaten "🖼️ Slayt X: ..." referanslarıyla bir sunum akışı VAAT ediyor -
bu yüzden bu moddaki bir ders kaydedildiğinde (Otonom Ünite Modu'nda veya Ana Sayfa
asistanının `plan_unit` aracıyla), sunum ÖĞRETMEN AYRICA İSTEMEDEN otomatik üretilip derse
bağlanır (bkz. `services/autoMaterialService.js#autoGenerateSlideForLesson`). LGS
Mastery/Communicative modlarında script bu şekilde slayt akışına göre yazılmadığından, orada
sunum hâlâ isteğe bağlı (manuel buton) kalır - gereksiz bir API çağrısına yol açmamak için.

**📝 Worksheet Üret:** Ders planına özel (hedef kelimeler/kazanımlar) bir çalışma kağıdı
üretir; önizleme modalında "🖨️ Yazdır" butonu, sayfanın kendi görünümünü bozmadan gizli bir
`<iframe>` üzerinden tarayıcının yazdırma diyaloğunu açar (A4'e uygun sade bir düzen: isim/
tarih satırı + bölümler + maddeler). Küçük yaş grupları (Playful Summer School modu) için
dilbilgisi terimi kullanmadan, büyük/net maddelerle üretir; 5-8. sınıf derslerinde biraz daha
yazı ağırlıklı olabilir. Otonom Ünite Modu'nda AG-2, gerektiğinde ilgili adımın
`teacher_script`'inde "📝 Worksheet dağıtılsın: ..." notuyla bu üreticinin ne zaman
kullanılacağını işaret eder.

**🖼️ Ders Sunumu Üret:** Hedef kelime listesindeki HER kelime için ayrı bir slayt (büyük
tipografi + emoji/CSS şekli + örnek cümle + Türkçe karşılığı), bir başlık slaytı ve bir
kapanış slaytı üretir - hepsi tek bir self-contained HTML dosyasında, gradient arkaplanlar,
buton + klavye gezinmesiyle. Önizleme modalında "🖥️ Tam Ekran Sun" butonu, sunumu yeni bir
sekmede açar (akıllı tahtada doğrudan projekte edilebilir).

Ders planında hedef kelime listesi (`target_vocab`) boşsa (ör. AG-2 üretmediyse), "🎮 HTML5
Oyun Kodu Üret" modalı üretime başlamadan önce bunu bir uyarı olarak gösterir - agent yine de
boş listeyle üretim yapabilir ama öğretmen bunun farkında olur.

**Oyun/sunum kodu güvenliği:** Üretilen HTML/JS, `sandbox="allow-scripts"` (allow-same-origin
OLMADAN) bir `<iframe>` içinde çalıştırılır - opak origin sayesinde sayfanın `localStorage`'ına
(Anthropic anahtarı dahil) veya üst pencereye erişemez.

### 📦 Ders paketini indirme (.zip)

**Geçmiş Ders Arşivi**'nde her ders kartında bir **"⬇️ İndir"** butonu, filtre kutusunun
yanında da tüm listelenen dersleri tek seferde indiren bir **"📦 Tüm Dersleri İndir (ZIP)"**
butonu bulunur (`services/exportService.js`). Paket, ders başına:
- ders planını akıllı tahtada/kağıtta doğrudan kullanılabilecek, tek başına açılan bir
  `ders-plani-*.html` belgesine (`utils/packageExport.js#lessonPlanPrintHTML`),
- o derse bağlı HER materyali kendi dosyasına

dönüştürür - `GAME`/`SLIDE` zaten kendi kendine yeten bir HTML belgesi olduğundan **çift
tıklanınca offline doğrudan çalışır** (bkz. `agentEngine.js`); `WORKSHEET`/`LISTENING` için
burada bir yazdırma şablonu üretilir. Birden çok ders indirilirse her biri kendi numaralı alt
klasöründe yer alır. **Neden .zip, .rar değil:** `.rar` kapalı kaynaklı bir formattır,
tarayıcıda (veya Node'da harici bir binary olmadan) yazan özgür bir kütüphane yoktur; `.zip`
ise açık bir standarttır ve Windows/Mac/iOS/Android'in hepsinde ek bir uygulama kurmadan
doğrudan açılır - aynı amacı (tek dosyada toplu indirme) eksiksiz karşılar. Zip'leme tamamen
istemci tarafında (`jszip`) yapılır, hiçbir dosya bir sunucuya yüklenmez.

### 📄 PDF Metin Ayıklama

**Müfredat & MEB Kitapları** sekmesinde bir PDF yüklendiğinde, `pdf.js` (CDN) dosyayı hiçbir
yere göndermeden tarayıcı içinde işler ve metnini `#book-text` alanına doldurur; siz gözden
geçirip "Metni Kaydet" dedikten sonra yalnızca bu düz metin `meb_books.extracted_text`
sütununa yazılır. PDF'in kendisi Supabase Storage'a veya başka bir yere yüklenmez - bu,
veritabanının PDF boyutlarıyla şişmesini önler.

### Yıllık plan CSV formatı

Türkçe ve İngilizce başlıklar tanınır:

```csv
sinif,hafta,unite_no,unite_adi,kazanimlar
7,1,1,Appearance,"E7.1.L1. Öğrenciler kişileri tanır; E7.1.S1. Kişi betimler"
7,2,1,Appearance,E7.1.R1. Kısa metinleri okur
```

### 🤖 Yıllık Plan Ayrıştırıcı (PDF ile içe aktarma)

Gerçek MEB yıllık planları çoğu zaman temiz bir CSV/JSON değil, biçimlendirmesi dağınık bir
PDF'tir (birleşik hücreler, sayfa kırılmaları, tutarsız başlıklar). **Müfredat & MEB
Kitapları** sekmesindeki dropzone artık `.pdf` dosyalarını da kabul eder: sınıf seçilip PDF
bırakıldığında, metin önce `pdf.js` ile tarayıcı içinde ayıklanır (dosyanın kendisi hiçbir
yere gönderilmez), ardından `agentEngine.js#parseCurriculumPlanText` bu ham/dağınık metni
Claude'a gönderip `{ unit_no, unit_title, week_no, learning_outcomes }` şeklinde temiz satırlara
dönüştürür; sonuç doğrudan `curriculum.importPlans()` ile tabloya aktarılır. CSV/JSON yolu
anlık ve ücretsizdir; PDF yolu bir Anthropic çağrısı gerektirdiğinden **API anahtarı ister** -
anahtar yoksa akış otomatik olarak "⚙️ API Ayarları" penceresini açar. Metin uzunluğu ilk
15.000 karakterle sınırlıdır (çok uzun planlar için gerekirse birden fazla PDF'e bölünüp ayrı
ayrı yüklenmelidir).

### 🏠 Ana Sayfa Site Asistanı

Uygulama artık **Ana Sayfa** ile açılır: öğretmenin serbest metinle konuştuğu, gerektiğinde
uygulamanın kendi ajanlarını ve verilerini Claude'un **tool use** mekanizmasıyla yöneten bir
sohbet asistanı (`ui/views/homeView.js`, sistem promptu + araç şemaları `agentEngine.js#ASSISTANT_TOOLS`).

**Hafıza:** Her mesaj `chat_messages` tablosuna (Supabase varsa) ya da localStorage'a (demo modda)
kalıcı olarak yazılır - sayfa yenilense, tarayıcı kapatılsa bile sohbet kaldığı yerden devam eder.
"🗑️" butonuyla geçmiş tamamen temizlenebilir.

**Yönetebildiği araçlar:**

| Araç | Ne yapar |
| --- | --- |
| `search_curriculum` | MEB müfredatında sınıf/ünite bazlı kazanım arar (salt okunur) |
| `list_lessons` | Kayıtlı ders planlarını listeler/arar (salt okunur) |
| `list_materials` | Kayıtlı materyalleri listeler (salt okunur) |
| `generate_lesson` | Tekli Ders agent'ını çağırır, ürettiği planı kaydeder |
| `plan_unit` | Otonom Ünite Modu'nun 3 ajanlı pipeline'ını çalıştırır (Yaz Okulu dahil), bloğu kaydeder |
| `generate_material` | Kayıtlı bir dersin planına özel oyun/dinleme/görsel/worksheet üretir ve kaydeder |
| `delete_lesson` / `delete_material` | Kaydı **kalıcı olarak** siler |

**Güvenlik rayı:** Silme araçları çağrıldığında `homeView.js` tarayıcının `confirm()` penceresini
açar - kullanıcı onaylamadan gerçek silme işlemi hiç çalışmaz. Bu, modelin kendi "önce sorayım"
davranışına ek, kod seviyesinde zorunlu bir katmandır (sistem promptu da modele önce teyit
sorması gerektiğini söyler, ama bu tek başına güvenilir bir bariyer değildir).

**Mimari:** `agentEngine.js`, tool-calling turunu (`runAssistantTurn`) Claude'a atar ve modelin
normalize edilmiş mesajını (metin veya `tool_calls`) döner - araçların GERÇEK yürütülmesi (hangi serviste hangi
fonksiyon çağrılacağı) kasıtlı olarak `homeView.js`'te kalır, böylece `agentEngine.js` hiçbir
zaman `services/*.js`'e bağımlı olmaz (katman ayrımı korunur). Çok adımlı bir istek (örn. "ders
üret, sonra ona bir oyun da üret") en fazla 6 ardışık araç çağrısı döngüsüyle sınırlıdır
(sonsuz döngü/maliyet koruması).

### 💸 Maliyet Optimizasyonları

Hem tekli hem toplu üretimde token maliyetini düşürmek için dört değişiklik yapıldı:

1. **Prompt caching** - Her `*_SYSTEM_PROMPT` (ders planı, slayt, worksheet, oyun, dinleme,
   müfredat ayrıştırıcı, asistan) ve asistanın araç şeması (`ASSISTANT_TOOLS`) her çağrıda
   BİREBİR AYNI metin olduğundan, Anthropic'in `cache_control: {type: "ephemeral"}` özelliğiyle
   işaretlenip önbelleğe alınıyor - tekrar kullanımda bu bölüm normal fiyatın ~%10'una geliyor.
2. **Effort ayarı** - Her çağrının `output_config.effort` seviyesi göreve göre ayarlandı:
   derinlik/yaratıcılık gereken üretimler (ders planı/senaryosu, slayt tasarımı) varsayılan
   ("high") seviyede kaldı; daha mekanik işler (müfredat bölme, pedagojik denetim/puanlama,
   oyun/worksheet/dinleme üretimi, PDF ayrıştırma, asistan yönlendirmesi) "medium" veya "low"a
   düşürülerek gereksiz "düşünme" token'ı harcanması önlendi.
3. **İngilizce sistem promptları** - Modele giden TÜM talimat metinleri (kural listeleri, JSON
   şemaları, örnekler) İngilizce'ye çevrildi - bu, her çağrıda gönderilen (ve önbellek boyutunu
   belirleyen) girdi token sayısını azaltır. Önemli: bu yalnızca modele giden GÖRÜNMEZ talimatları
   etkiler - öğretmene giden ders içerikleri (`teacher_script`, `distractor_analysis`,
   `teacher_strategy_script` vb.) hâlâ TÜRKÇE üretiliyor, hiçbir kullanıcı deneyimi değişmedi.
4. **📦 Toplu Üret (Batch API)** - Ders Planla sekmesinin üçüncü modu. Birden fazla dersi
   Anthropic'in [Message Batches API](https://platform.claude.com/docs/en/build-with-claude/batch-processing)'i
   ile TEK bir işte gönderir - normal fiyatın **yarısına** (%50 indirim) mal olur, karşılığında
   anlık değildir (iş arka planda tamamlanır, dakikalar ile 24 saat arası sürebilir). Özellikle
   dönem başında bir sınıfın tüm müfredatını tek seferde hazırlamak için tasarlandı ("📖
   Müfredattan Doldur" butonu `curriculum_plans` tablosundaki üniteleri otomatik doldurur). Bu
   modda Otonom Ünite Modu'ndaki 3 ajanlı öz-düzeltme döngüsü YOKTUR - her ders Tekli Ders'teki
   gibi tek atımda üretilir; iş takibi (`services/batchService.js`, localStorage) sayesinde
   sayfa yenilense/tarayıcı kapatılsa bile iş durumu ve içe aktarım kaydı kalıcıdır.

---

## 🗃️ Veri modeli

| Tablo | Amaç |
| --- | --- |
| `curriculum_plans` | MEB yıllık planı: sınıf, ünite, hafta, kazanımlar (JSONB) |
| `meb_books` | Ders kitabı PDF URL'i + çıkarılan metin |
| `lesson_plans` | Ders planı: PPP akışı (JSONB), dinleme metni, oyun verisi, feedback, puan, `block_no` (Otonom Ünite önbellek anahtarı) |
| `materials` | Derse bağlı materyaller: `GAME` / `WORKSHEET` / `LISTENING` / `SLIDE` |
| `chat_messages` | Ana Sayfa asistanının sohbet geçmişi (role/content/tool_calls - normalize edilmiş, OpenAI tarzı mesaj formatıyla birebir; `agentEngine.js` içinde Claude'un tool_use şemasına çevrilir) |

---

## 🛣️ Sonraki adımlar

1. Classroom Hub (Proje A) API entegrasyonu ile materyal push (şu an yalnızca JSON dışa aktarım var).
2. Supabase Auth + kullanıcı bazlı RLS politikaları.
3. Agent anahtarını sunucu tarafına taşıyan bir backend/serverless proxy (BYOK riskini ortadan kaldırmak için).
4. Taranmış (görsel tabanlı, metin katmanı olmayan) PDF'ler için OCR desteği - şu an yalnızca
   metin katmanı olan PDF'lerden ayıklama yapılabiliyor (hem kitap hem yıllık plan yükleme akışları için).
5. Serbest metin (Otonom Asistan Girdisi) ile form alanları aynı anda dolu ama birbiriyle
   çelişkili verildiğinde hangisinin önceleneceğine dair açık bir kural/uyarı yok.
6. Modallarda (materyal üretici, API ayarları, canlı ajan akışı) focus-trap ve Escape-ile-kapama
   gibi klavye erişilebilirliği eksik.
7. Studio görünümünde Tekli Ders ve Otonom Ünite kartları aynı anda DOM'da (yalnızca `hidden`
   ile gizleniyor) ve `lessonCard.js`'nin ürettiği id'ler (`#btn-save-plan` vb.) her iki modda
   da aynı - uygulama kodu hep doğru kapsayıcıya göre sorgu yaptığından kullanıcıya yansıyan bir
   hata yok, ama harici scriptler/testler global `id` seçicisiyle yanlış elemanı bulabilir; ileride
   `lessonCard.js`'ye bir id-prefix parametresi eklenmesi önerilir.
