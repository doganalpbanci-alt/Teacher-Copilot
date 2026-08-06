/**
 * agentEngine.js
 * ---------------------------------------------------------------------------
 * Pedagojik Ders Planlayıcı Agent Engine + üç alt (sub-agent) materyal
 * üreticisi: HTML5 oyun kodu, dinleme materyali, görsel/materyal önerisi.
 *
 * MİMARİ NOTU: Proje şu an GitHub Pages gibi sunucu içermeyen bir statik
 * ortamda yayınlandığından, OpenAI Chat Completions API'si doğrudan
 * istemciden (BYOK) çağrılır. Anahtar yalnızca kullanıcının kendi
 * tarayıcısında (localStorage, bkz. services/apiKeyStore.js) tutulur.
 * İleride bir backend/serverless katmana geçildiğinde, `callAgentJSON`
 * fonksiyonu; anahtarı sunucu tarafında saklayan bir proxy endpoint'ine
 * istek atacak şekilde değiştirilebilir - çağıran kodlar hiç değişmeden kalır.
 */

import { getApiKey, getModel } from './services/apiKeyStore.js';

const OPENAI_ENDPOINT = 'https://api.openai.com/v1/chat/completions';
const REQUEST_TIMEOUT_MS = 60_000;

// ===========================================================================
// Ortak OpenAI çağrı katmanı
// ===========================================================================

/**
 * OpenAI Chat Completions API'sini json_object modunda çağırır ve ayrıştırılmış
 * (ama henüz normalize edilmemiş) JSON'u döner. Tüm agent fonksiyonları bu
 * ortak katmanı kullanır; hata mesajları ve zaman aşımı davranışı tektir.
 *
 * @param {string} systemPrompt
 * @param {string} userPrompt
 * @param {{ maxTokens?: number, temperature?: number }} [options]
 * @returns {Promise<object>}
 */
async function callAgentJSON(systemPrompt, userPrompt, options = {}) {
  const apiKey = getApiKey();
  if (!apiKey) {
    throw new Error(
      'OpenAI API anahtarı tanımlı değil. Sağ üstten "⚙️ API Ayarları" ile ekleyin.'
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let response;
  try {
    response = await fetch(OPENAI_ENDPOINT, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: getModel(),
        temperature: options.temperature ?? 0.6,
        max_tokens: options.maxTokens ?? 1800,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    });
  } catch (error) {
    if (error.name === 'AbortError') {
      throw new Error('Agent zaman aşımına uğradı (60sn). Lütfen tekrar deneyin.');
    }
    throw new Error(
      "OpenAI API'sine ulaşılamadı. İnternet bağlantınızı kontrol edin veya API anahtarınızı doğrulayın."
    );
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    const errorBody = await response.json().catch(() => null);
    if (response.status === 401) {
      throw new Error('API anahtarı geçersiz. Lütfen "⚙️ API Ayarları"ndan kontrol edin.');
    }
    throw new Error(errorBody?.error?.message || `OpenAI API hatası (HTTP ${response.status})`);
  }

  const data = await response.json();
  const rawContent = data.choices?.[0]?.message?.content;
  if (!rawContent) throw new Error('Agent boş bir yanıt döndürdü.');

  try {
    return JSON.parse(extractJson(rawContent));
  } catch {
    throw new Error('Agent yanıtı geçerli bir JSON değil. Lütfen tekrar deneyin.');
  }
}

/** response_format=json_object garanti etse de, olası ```json çitlerine karşı savunma. */
function extractJson(raw) {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1] : trimmed;
}

/** Bir ders planından, alt materyal üreticilerine bağlam olarak verilecek özet blok. */
function lessonContextBlock(plan, gradeLevel) {
  return `
SINIF SEVİYESİ: ${gradeLevel}. sınıf
DERS BAŞLIĞI: ${plan.title}
DİLBİLGİSİ NOKTASI: ${plan.presentation.grammar_point || '(belirtilmemiş)'}
HEDEF KELİMELER: ${plan.presentation.target_vocab.join(', ') || '(belirtilmemiş)'}
HEDEF KAZANIMLAR: ${plan.target_outcomes.join('; ') || '(belirtilmemiş)'}
  `.trim();
}

// ===========================================================================
// 1) Ana ders planı üreticisi
// ===========================================================================

const LESSON_SYSTEM_PROMPT = `
Sen, Türkiye'de ortaokul (5-8. sınıf) İngilizce dersi ve LGS (Liselere Geçiş Sınavı)
İngilizce soru formatı konusunda uzmanlaşmış bir "Pedagojik Ders Planlayıcı Copilot"sun.
Eğitim Bilimleri ilkelerini (kademeli söz devri, anlamlı bağlam, bilişsel yükü azaltma,
aralıklı tekrar) ve MEB kazanımlarını esas alırsın.

KURALLAR:
1. Her ders planı, kullanıcının belirttiği TEK bir ders bloğu (varsayılan 40 dakika) için
   PPP modeline (Presentation, Practice, Production) göre kurgulanır.
2. Verilen MEB kazanımlarına sadık kal; ancak MEB kitabındaki dağınık materyal sırasını
   Oxford/Cambridge yayınları kalitesinde akıcı, mantıksal bir pedagojik sıraya diz.
3. Akıllı tahtada ders esnasında öğretmenin TEK BAKIŞTA okuyabileceği şekilde yaz:
   KISA, net, madde imli (bullet) yönergeler kullan. Uzun paragraflar YAZMA.
   Her cümle, öğretmenin sınıfta birebir söyleyebileceği kısa bir yönerge/replik olsun.
4. SADECE geçerli JSON döndür. Açıklama, markdown kod bloğu, başlık, ek metin YOK.
5. JSON şeması TAM OLARAK şu alanları içermeli (fazladan alan ekleme):
{
  "title": string,
  "target_outcomes": string[],
  "warm_up": { "time": string, "activity": string, "teacher_script": string },
  "presentation": { "time": string, "target_vocab": string[], "grammar_point": string },
  "practice": { "time": string, "reading_listening_task": string },
  "production_lgs": { "time": string, "lgs_questions": string[] },
  "wrap_up_hub": { "time": string, "recommended_hub_game": string }
}
6. "teacher_script" ve "reading_listening_task" alanlarında birden fazla yönerge varsa
   her birini YENİ SATIRDA ("\\n") ayrı bir madde olarak yaz.
7. "lgs_questions" dizisinde en az 2 öğe olsun; her öğe LGS formatına uygun tam bir soru
   olsun (gerekiyorsa çoktan seçmeli şıkları da aynı metin içinde "\\n" ile ayırarak ekle).
   "production_lgs" mutlaka LGS tarzı bir okuma/anlam sorusu (paragraf tamamlama, boşluk
   doldurma, diyalog sıralama vb.) içermeli.
8. Zaman aralıklarını kullanıcının belirttiği toplam süreye ORANTILI dağıt
   (örn. 40 dk için warm_up 0-5, presentation 5-20, practice 20-30, production_lgs 30-38,
   wrap_up_hub 38-40 dk).
9. Yönergeler öğretmene TÜRKÇE yazılır; öğrencinin göreceği örnek kelime/cümle/soru
   içerikleri İNGİLİZCE olur.
10. Sana GEÇMİŞ DERS GERİ BİLDİRİMLERİ verilirse, bunları MUTLAKA dikkate al: düşük
    puanlı/olumsuz dönütlerdeki sorunları (zorluk seviyesi, süre yetersizliği, materyal
    uygunsuzluğu, sınıf profiline uyumsuzluk vb.) yeni planda TEKRARLAMA; iyi puanlı
    dönütlerdeki başarılı yaklaşımları ise koru.
`.trim();

/**
 * @typedef {Object} PastLessonFeedback
 * @property {string} title
 * @property {string=} unit_title
 * @property {number=} rating
 * @property {string} feedback
 */

/**
 * @typedef {Object} LessonPlanInput
 * @property {number} gradeLevel
 * @property {string} unitTitle
 * @property {number} duration
 * @property {string} [teacherNote]
 * @property {string[]} [learningOutcomes]
 * @property {PastLessonFeedback[]} [pastFeedback]
 */

/**
 * Agent'tan yapılandırılmış (structured) bir ders planı üretir.
 * @param {LessonPlanInput} input
 * @returns {Promise<object>} normalize edilmiş ders planı (bkz. normalizePlan)
 */
export async function generateLessonPlan(input) {
  const raw = await callAgentJSON(LESSON_SYSTEM_PROMPT, buildLessonUserPrompt(input), {
    maxTokens: 1800,
  });
  return normalizePlan(raw);
}

function buildLessonUserPrompt({
  gradeLevel,
  unitTitle,
  duration,
  teacherNote,
  learningOutcomes,
  pastFeedback,
}) {
  const outcomesBlock = learningOutcomes?.length
    ? learningOutcomes.map((outcome) => `- ${outcome}`).join('\n')
    : '- (Bu ünite için müfredat tablosunda kayıtlı kazanım bulunamadı; konuya uygun, makul MEB tarzı kazanımlar öner.)';

  const feedbackBlock = pastFeedback?.length
    ? `\nGEÇMİŞ DERS GERİ BİLDİRİMLERİ (dikkate al, aynı hataları tekrarlama):\n${pastFeedback
        .map(
          (item) =>
            `- [Ünite: ${item.unit_title || '—'}, Puan: ${item.rating ?? '—'}/5] "${item.feedback}"`
        )
        .join('\n')}\n`
    : '';

  return `
SINIF SEVİYESİ: ${gradeLevel}. sınıf
ÜNİTE / KONU: ${unitTitle}
DERS BLOĞU SÜRESİ: ${duration} dakika

MEB KAZANIMLARI:
${outcomesBlock}

ÖĞRETMEN NOTU / EK İSTEM: ${teacherNote?.trim() || '(belirtilmedi)'}
${feedbackBlock}
Yukarıdaki bilgilere göre, sistem talimatındaki JSON şemasına birebir uyan TEK bir ders planı JSON'u üret.
  `.trim();
}

/**
 * Model çıktısını (veya eski/eksik bir kayıttaki `presentation_flow`'u) render
 * katmanının güvenle tüketebileceği sabit bir şekle indirger. Arşivdeki inline
 * düzenleme formu da bu fonksiyonu kullanır (bkz. ui/lessonEditForm.js).
 * @param {object} raw
 */
export function normalizePlan(raw) {
  const warmUp = obj(raw.warm_up);
  const presentation = obj(raw.presentation);
  const practice = obj(raw.practice);
  const productionLgs = obj(raw.production_lgs);
  const wrapUpHub = obj(raw.wrap_up_hub);

  return {
    title: str(raw.title) || 'Adsız Ders Planı',
    target_outcomes: arr(raw.target_outcomes),
    warm_up: {
      time: str(warmUp.time),
      activity: str(warmUp.activity),
      teacher_script: str(warmUp.teacher_script),
    },
    presentation: {
      time: str(presentation.time),
      target_vocab: arr(presentation.target_vocab),
      grammar_point: str(presentation.grammar_point),
    },
    practice: {
      time: str(practice.time),
      reading_listening_task: str(practice.reading_listening_task),
    },
    production_lgs: {
      time: str(productionLgs.time),
      lgs_questions: arr(productionLgs.lgs_questions),
    },
    wrap_up_hub: {
      time: str(wrapUpHub.time),
      recommended_hub_game: str(wrapUpHub.recommended_hub_game),
    },
  };
}

// ===========================================================================
// 2) Materyal jeneratörleri (sub-agents)
// ===========================================================================

export const GAME_TYPE_LABELS = {
  wheel: 'Çarkıfelek',
  matching: 'Eşleştirme',
  word_search: 'Kelime Avı',
};

const GAME_TYPE_DESCRIPTIONS = {
  wheel: 'çarkıfelek (kelimeyi çevirip öğrenciye söyletme/tahmin ettirme)',
  matching: 'kelime-anlam eşleştirme kartları',
  word_search: 'kelime avı ızgarası (word search)',
};

const GAME_SYSTEM_PROMPT = `
Sen, İngilizce öğretmenleri için akıllı tahtada oynanacak basit, TEK DOSYALIK HTML5
eğitim oyunları üreten bir kod ajanısın.

KURALLAR:
1. SADECE geçerli JSON döndür: {"game_type": string, "title": string, "html": string}
   Açıklama, markdown kod bloğu, ek metin YOK.
2. "html" alanı TEK BAŞINA ÇALIŞAN, dış bağımlılığı olmayan, TAM bir HTML belgesi
   olmalı: <!DOCTYPE html> ile başlar, <style> ve <script> dahil TÜM kod aynı dosyada
   olur. Hiçbir CDN, harici script, harici font veya harici resim YÜKLENMEZ.
3. Oyun, verilen hedef kelime listesini kullanır. Akıllı tahtada parmakla/mouse ile
   kolayca tıklanabilecek BÜYÜK, net butonlar/kartlar kullan (min 44px dokunma alanı,
   büyük ve okunaklı fontlar).
4. Oyun görsel olarak sade ama şık olsun (pastel/okul dostu renkler), bir
   "🔄 Yeniden Başlat" butonu içersin, doğru/yanlış için net görsel geri bildirim versin.
5. Vanilla JavaScript kullan (React/jQuery/hiçbir kütüphane YOK). Kod kısa, sözdizimi
   HATASIZ ve tarayıcıda doğrudan çalışır olmalı.
6. "html" string'i JSON içine gömülürken çift tırnak, satır sonu ve ters bölü gibi
   karakterler JSON kaçış kurallarına (\\", \\n, \\\\) uygun şekilde kaçışlanmalı.
`.trim();

/**
 * @typedef {Object} GameGenInput
 * @property {object} plan normalizePlan() çıktısı
 * @property {number} gradeLevel
 * @property {'wheel'|'matching'|'word_search'} gameType
 */

/**
 * Hedef kelimelerden akıllı tahtada oynanabilir tek dosyalık HTML5 oyun üretir.
 * @param {GameGenInput} input
 * @returns {Promise<{ game_type: string, title: string, html: string }>}
 */
export async function generateGameCode({ plan, gradeLevel, gameType }) {
  const userPrompt = `
${lessonContextBlock(plan, gradeLevel)}

İSTENEN OYUN TÜRÜ: "${gameType}" - ${GAME_TYPE_DESCRIPTIONS[gameType] || gameType}

Yukarıdaki hedef kelimeleri kullanarak, sistem talimatındaki JSON şemasına birebir
uyan, tek dosyalık, çalışır bir HTML5 oyunu üret. "game_type" alanına "${gameType}" yaz.
  `.trim();

  const raw = await callAgentJSON(GAME_SYSTEM_PROMPT, userPrompt, {
    maxTokens: 3500,
    temperature: 0.7,
  });

  return {
    game_type: str(raw.game_type) || gameType,
    title: str(raw.title) || `${plan.title} - Oyun`,
    html: str(raw.html),
  };
}

const LISTENING_SYSTEM_PROMPT = `
Sen, ortaokul İngilizce dersleri için kısa dinleme/okuma materyalleri hazırlayan bir
pedagojik içerik ajanısın.

KURALLAR:
1. SADECE geçerli JSON döndür:
{
  "scenario": string,
  "teacher_passage": string,
  "comprehension_questions": string[]
}
   Açıklama, markdown kod bloğu, ek metin YOK.
2. "scenario", metnin bağlamını ve amacını öğretmene TÜRKÇE olarak 1-2 cümlede özetler
   (örn: "İki arkadaşın hafta sonu planını konuştuğu bir diyalog").
3. "teacher_passage", öğretmenin sınıfta SESLİ okuyacağı, hedef gramer/kelimeye uygun,
   30-45 saniyede okunabilecek uzunlukta (yaklaşık 60-90 kelime) İNGİLİZCE bir metin
   veya diyalog olmalı. Sınıf seviyesine uygun basit ve doğal İngilizce kullan.
4. "comprehension_questions" dizisinde TAM OLARAK 3 adet, metne dayalı okuduğunu/
   dinlediğini anlama sorusu olmalı (İngilizce, kısa ve net).
`.trim();

/**
 * @typedef {Object} ListeningGenInput
 * @property {object} plan
 * @property {number} gradeLevel
 */

/**
 * Hedef gramer/kelimeye uygun kısa dinleme senaryosu + öğretmen pasajı + 3 soru üretir.
 * @param {ListeningGenInput} input
 * @returns {Promise<{ scenario: string, teacher_passage: string, comprehension_questions: string[] }>}
 */
export async function generateListeningMaterial({ plan, gradeLevel }) {
  const userPrompt = `
${lessonContextBlock(plan, gradeLevel)}

Yukarıdaki dilbilgisi noktası ve hedef kelimelere uygun, sistem talimatındaki JSON
şemasına birebir uyan bir dinleme/okuma materyali üret.
  `.trim();

  const raw = await callAgentJSON(LISTENING_SYSTEM_PROMPT, userPrompt, { maxTokens: 900 });

  return {
    scenario: str(raw.scenario),
    teacher_passage: str(raw.teacher_passage),
    comprehension_questions: arr(raw.comprehension_questions),
  };
}

const VISUAL_SYSTEM_PROMPT = `
Sen, İngilizce öğretmenlerine ders konusuna özel görsel materyal ve tahta etkinliği
öneren bir pedagojik danışman ajanısın.

KURALLAR:
1. SADECE geçerli JSON döndür: {"search_queries": string[], "board_activities": string[]}
   Açıklama, markdown kod bloğu, ek metin YOK.
2. "search_queries" dizisinde 4-6 adet, öğretmenin görsel/flashcard/poster aramak için
   kullanabileceği KISA arama sorgusu olsun (İngilizce, Google Görseller'de iyi sonuç
   verecek somut ifadeler; örn: "curly hair flashcards for kids").
3. "board_activities" dizisinde 3-5 adet, akıllı tahtada veya sınıf tahtasında hızlıca
   uygulanabilecek somut etkinlik önerisi olsun (TÜRKÇE, kısa madde imli yönergeler
   halinde; örn: "Tahtaya 4 kişilik bir aile çizip özelliklerini birlikte betimleyin").
`.trim();

/**
 * @typedef {Object} VisualGenInput
 * @property {object} plan
 * @property {number} gradeLevel
 */

/**
 * Ders konusuna özel görsel arama sorguları ve tahta etkinlik önerileri üretir.
 * @param {VisualGenInput} input
 * @returns {Promise<{ search_queries: string[], board_activities: string[] }>}
 */
export async function generateVisualSuggestions({ plan, gradeLevel }) {
  const userPrompt = `
${lessonContextBlock(plan, gradeLevel)}

Yukarıdaki derse özel, sistem talimatındaki JSON şemasına birebir uyan görsel arama
sorguları ve tahta etkinlik önerileri üret.
  `.trim();

  const raw = await callAgentJSON(VISUAL_SYSTEM_PROMPT, userPrompt, {
    maxTokens: 700,
    temperature: 0.7,
  });

  return {
    search_queries: arr(raw.search_queries),
    board_activities: arr(raw.board_activities),
  };
}

// ===========================================================================
// Küçük tip yardımcıları
// ===========================================================================

function obj(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function arr(value) {
  if (Array.isArray(value)) return value.filter((item) => item != null).map(String);
  return value ? [String(value)] : [];
}

function str(value) {
  return value == null ? '' : String(value);
}
