/**
 * agentEngine.js
 * ---------------------------------------------------------------------------
 * Pedagojik Ders Planlayıcı Agent Engine:
 *  - Tekli ders üreticisi (generateLessonPlan)
 *  - Otonom Ünite Modu için 3 aşamalı Multi-Agent Pipeline (runUnitPipeline):
 *    AG-1 Curriculum Planner → AG-2 Content Generator → AG-3 Pedagogical
 *    Critic (self-correction döngüsü ile)
 *  - Üç alt (sub-agent) materyal üreticisi: HTML5 oyun kodu, dinleme
 *    materyali, görsel/materyal önerisi
 *
 * MİMARİ NOTU: Proje şu an GitHub Pages gibi sunucu içermeyen bir statik
 * ortamda yayınlandığından, Anthropic Messages API'si doğrudan istemciden
 * (BYOK) çağrılır. Anahtar yalnızca kullanıcının kendi tarayıcısında
 * (localStorage, bkz. services/apiKeyStore.js) tutulur.
 * İleride bir backend/serverless katmana geçildiğinde, `callAgentJSON`
 * fonksiyonu; anahtarı sunucu tarafında saklayan bir proxy endpoint'ine
 * istek atacak şekilde değiştirilebilir - çağıran kodlar hiç değişmeden kalır.
 *
 * MODEL NOTU: Varsayılan model Claude Sonnet 5 (bkz. apiKeyStore.DEFAULT_MODEL).
 * Bu model ailesinde (Sonnet 5) `temperature`/`top_p` gibi örnekleme
 * parametreleri kabul edilmiyor (400 hatası) ve "thinking" parametresi
 * belirtilmezse otomatik olarak adaptif modda (derin akıl yürütme) çalışıyor -
 * tam olarak istediğimiz "az dış kaynak gerektiren, derinlikli" içerik üretimi
 * için bilinçli olarak DOKUNULMADAN bırakıldı. `max_tokens` bu modda hem
 * "düşünme" hem asıl yanıtı kapsayan ORTAK bir tavan olduğundan, her çağrıya
 * THINKING_HEADROOM_TOKENS kadar ekstra pay ekliyoruz (bkz. aşağıda).
 */

import { getApiKey, getModel } from './services/apiKeyStore.js';

const ANTHROPIC_ENDPOINT = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
const REQUEST_TIMEOUT_MS = 120_000;

/**
 * Sonnet 5 (ve üstü) modellerde "thinking" parametresi belirtilmediğinde
 * otomatik olarak adaptif modda çalışır ve `max_tokens`, düşünme + asıl yanıt
 * TOPLAMINI sınırlar. Her çağrının istediği maxTokens'a bu payı ekleyerek
 * (özellikle yapılandırılmış JSON üretiminde) yanıtın düşünme aşamasında
 * kesilip bozuk JSON dönmesini engelliyoruz.
 */
const THINKING_HEADROOM_TOKENS = 1500;
/** Tek bir çağrıda toplam max_tokens için üst sınır (maliyet/gecikme koruması). */
const MAX_TOKENS_CEILING = 8000;

// ===========================================================================
// Ortak Anthropic (Claude) çağrı katmanı
// ===========================================================================

/**
 * Normalize edilmiş (OpenAI tarzı) mesaj dizisini Claude Messages API'sinin
 * beklediği `{ system, messages }` şekline çevirir:
 *  - "system" rollü mesajlar üst seviye tek bir `system` metnine birleştirilir
 *    (Claude'da system mesajlar messages[] içinde YER ALMAZ).
 *  - "tool" rollü mesajlar (araç sonuçları), Claude'un beklediği gibi TEK bir
 *    "user" mesajı içinde ardışık `tool_result` bloklarına toplanır - ayrı ayrı
 *    mesajlara bölünmesi modelin paralel araç çağırmayı bırakmasına yol açar.
 *  - "assistant" + tool_calls içeren mesajlar, metin (varsa) + her araç çağrısı
 *    için bir `tool_use` bloğuna çevrilir.
 *
 * @param {object[]} normalizedMessages
 * @returns {{ system: string|undefined, messages: object[] }}
 */
function toClaudeMessages(normalizedMessages) {
  const systemParts = [];
  const claudeMessages = [];
  let pendingToolResults = null;

  const flushToolResults = () => {
    if (pendingToolResults?.length) {
      claudeMessages.push({ role: 'user', content: pendingToolResults });
      pendingToolResults = null;
    }
  };

  for (const msg of normalizedMessages) {
    if (msg.role === 'system') {
      if (msg.content) systemParts.push(msg.content);
      continue;
    }

    if (msg.role === 'tool') {
      pendingToolResults ??= [];
      pendingToolResults.push({
        type: 'tool_result',
        tool_use_id: msg.tool_call_id,
        content: msg.content ?? '',
      });
      continue;
    }

    flushToolResults();

    if (msg.role === 'assistant' && msg.tool_calls?.length) {
      const blocks = [];
      if (msg.content) blocks.push({ type: 'text', text: msg.content });
      for (const call of msg.tool_calls) {
        let input = {};
        try {
          input = JSON.parse(call.function?.arguments || '{}');
        } catch {
          input = {};
        }
        blocks.push({ type: 'tool_use', id: call.id, name: call.function?.name, input });
      }
      claudeMessages.push({ role: 'assistant', content: blocks });
      continue;
    }

    claudeMessages.push({ role: msg.role, content: msg.content ?? '' });
  }
  flushToolResults();

  return { system: systemParts.join('\n\n') || undefined, messages: claudeMessages };
}

/** Claude'un tool_use/text içerik bloklarını, uygulamanın geri kalanının beklediği (OpenAI tarzı) normalize şekle çevirir. */
function fromClaudeContent(content) {
  const blocks = content ?? [];
  const text = blocks
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .trim();
  const toolUseBlocks = blocks.filter((b) => b.type === 'tool_use');

  return {
    role: 'assistant',
    content: text || null,
    tool_calls: toolUseBlocks.length
      ? toolUseBlocks.map((b) => ({
          id: b.id,
          type: 'function',
          function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) },
        }))
      : null,
  };
}

/**
 * Claude Messages API'sine çağrı atan tek ortak fonksiyon. Hata mesajları ve
 * zaman aşımı davranışı burada TEK bir yerde tanımlanır; hem `callAgentJSON`
 * (yapılandırılmış tek-atım JSON üretimi) hem de `runAssistantTurn` (Ana
 * Sayfa asistanının çok turlu tool-calling sohbeti) bu fonksiyonu kullanır.
 *
 * @param {object[]} messages Normalize edilmiş (OpenAI tarzı) mesaj dizisi (system/user/assistant/tool)
 * @param {{ maxTokens?: number, tools?: object[] }} [options]
 * @returns {Promise<{ role: 'assistant', content: string|null, tool_calls?: object[] }>}
 */
async function chatCompletion(messages, options = {}) {
  const apiKey = getApiKey();
  if (!apiKey) {
    throw new Error(
      'Anthropic API anahtarı tanımlı değil. Sağ üstten "⚙️ API Ayarları" ile ekleyin.'
    );
  }

  const { system, messages: claudeMessages } = toClaudeMessages(messages);
  const requestedMaxTokens = options.maxTokens ?? 1800;
  const maxTokens = Math.min(requestedMaxTokens + THINKING_HEADROOM_TOKENS, MAX_TOKENS_CEILING);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let response;
  try {
    response = await fetch(ANTHROPIC_ENDPOINT, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
        // BYOK mimarisi gereği bu istek doğrudan tarayıcıdan atılıyor (bkz.
        // dosya başındaki mimari notu) - Anthropic bu senaryo için CORS'u
        // yalnızca bu header açıkça gönderildiğinde açıyor.
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model: getModel(),
        max_tokens: maxTokens,
        ...(system ? { system } : {}),
        ...(options.tools ? { tools: options.tools, tool_choice: { type: 'auto' } } : {}),
        messages: claudeMessages,
      }),
    });
  } catch (error) {
    if (error.name === 'AbortError') {
      throw new Error('Agent zaman aşımına uğradı (2dk). Lütfen tekrar deneyin.');
    }
    throw new Error(
      "Anthropic API'sine ulaşılamadı. İnternet bağlantınızı kontrol edin veya API anahtarınızı doğrulayın."
    );
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    const errorBody = await response.json().catch(() => null);
    if (response.status === 401) {
      throw new Error('API anahtarı geçersiz. Lütfen "⚙️ API Ayarları"ndan kontrol edin.');
    }
    if (response.status === 429) {
      throw new Error(
        'Anthropic istek limiti aşıldı veya bakiye/kota yetersiz (rate limit). console.anthropic.com üzerinden kontrol edin, birkaç saniye bekleyip tekrar deneyin.'
      );
    }
    if (response.status >= 500) {
      throw new Error('Anthropic sunucu tarafında geçici bir sorun yaşıyor (veya aşırı yüklü). Lütfen tekrar deneyin.');
    }
    throw new Error(errorBody?.error?.message || `Anthropic API hatası (HTTP ${response.status})`);
  }

  const data = await response.json();
  if (data.stop_reason === 'refusal') {
    throw new Error('Agent bu isteği güvenlik politikaları gereği reddetti. İsteği farklı ifade edip tekrar deneyin.');
  }
  if (!data.content) throw new Error('Agent boş bir yanıt döndürdü.');
  return fromClaudeContent(data.content);
}

/**
 * Claude'u yapılandırılmış JSON üretmesi için çağırır ve ayrıştırılmış (ama
 * henüz normalize edilmemiş) JSON'u döner. Tüm agent fonksiyonları bu ortak
 * katmanı kullanır; hata mesajları ve zaman aşımı davranışı tektir.
 *
 * NOT: Claude'da OpenAI'daki gibi zorunlu bir "json_object" modu yok; bunun
 * yerine sistem talimatlarındaki KESİN JSON şeması talimatına + aşağıdaki
 * savunmacı extractJson()'a güveniyoruz (Sonnet 5 talimat takibi güçlü ve bu
 * kalıp projede zaten test edilmiş durumda).
 *
 * @param {string} systemPrompt
 * @param {string} userPrompt
 * @param {{ maxTokens?: number }} [options]
 * @returns {Promise<object>}
 */
async function callAgentJSON(systemPrompt, userPrompt, options = {}) {
  const message = await chatCompletion(
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    options
  );

  const rawContent = message.content;
  if (!rawContent) throw new Error('Agent boş bir yanıt döndürdü.');

  try {
    return JSON.parse(extractJson(rawContent));
  } catch {
    throw new Error('Agent yanıtı geçerli bir JSON değil. Lütfen tekrar deneyin.');
  }
}

/**
 * Ana Sayfa'daki site asistanı için TEK bir sohbet turu çalıştırır (tool-calling
 * destekli). Modelin ya düz metin ("content") ya da bir veya daha fazla araç
 * çağrısı ("tool_calls") isteyen normalize edilmiş mesajını döner - döngüyü
 * (araçları çalıştırıp sonucu geri beslemek) çağıran taraf (bkz.
 * ui/views/homeView.js) yönetir, çünkü araçların gerçek yürütülmesi
 * (Supabase/localStore servisleri) bu dosyanın katmanına ait değildir.
 *
 * @param {{ messages: object[], tools: object[], maxTokens?: number }} input
 * @returns {Promise<{ role: 'assistant', content: string|null, tool_calls?: object[] }>}
 */
export async function runAssistantTurn({ messages, tools, maxTokens = 800 }) {
  return chatCompletion(messages, { tools, maxTokens });
}

/** Model talimata SIKI uysa da, olası ```json çitlerine veya öncesi/sonrasına sızan metne karşı savunma. */
function extractJson(raw) {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenced) return fenced[1];

  const firstBrace = trimmed.search(/[{[]/);
  const lastBrace = Math.max(trimmed.lastIndexOf('}'), trimmed.lastIndexOf(']'));
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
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
    ? `\nGEÇMİŞ DERS GERİ BİLDİRİMLERİ (dikkate al, aynı hataları tekrarlama):\n${formatFeedback(pastFeedback)}\n`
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
    // LGS Mastery modunda (8. sınıf) doldurulur; Communicative modunda boş kalır.
    distractor_analysis: arr(raw.distractor_analysis),
    teacher_strategy_script: str(raw.teacher_strategy_script),
  };
}

// ===========================================================================
// 1b) Otonom Ünite Modu: 3 aşamalı Multi-Agent Pipeline
// ---------------------------------------------------------------------------
// AG-1 Curriculum Planner  → üniteyi 40 dk'lık ders bloklarına böler
// AG-2 Content Generator   → istenen blok için tam PPP planı üretir
// AG-3 Pedagogical Critic  → planı denetler; reddederse AG-2'yi revizyon
//                             talimatıyla yeniden çağırır (self-correction)
// ===========================================================================

/**
 * Kademeli mod: 8. sınıf = LGS Mastery, 5-7. sınıf = Communicative,
 * sınıf seviyesi 0 ("Yaz Okulu / 1-4. Sınıf Karma" seçeneği - bkz. GRADES
 * dizisindeki sentinel değer) = Playful Summer School.
 */
export const PEDAGOGY_MODES = Object.freeze({
  COMMUNICATIVE: 'communicative',
  LGS_MASTERY: 'lgs_mastery',
  SUMMER_SCHOOL: 'summer_school',
});

/** @param {number} gradeLevel @returns {string} */
export function modeForGrade(gradeLevel) {
  const g = Number(gradeLevel);
  if (g === 0) return PEDAGOGY_MODES.SUMMER_SCHOOL;
  return g === 8 ? PEDAGOGY_MODES.LGS_MASTERY : PEDAGOGY_MODES.COMMUNICATIVE;
}

/** @param {string} mode @returns {string} arayüzde gösterilecek rozet metni */
export function modeLabel(mode) {
  if (mode === PEDAGOGY_MODES.LGS_MASTERY) return '🎯 LGS Mastery & Strategy Mode';
  if (mode === PEDAGOGY_MODES.SUMMER_SCHOOL) return '🎈 Playful Summer School Mode';
  return '🎮 Communicative & Interactive Mode';
}

// --------------------------- AG-1: Curriculum Planner ---------------------------

const AG1_SYSTEM_PROMPT = `
Sen bir "Müfredat Planlayıcı" (Curriculum Planner) ajanısın. Görevin, verilen bir
İngilizce ünitesini (veya bir yaz okulu/kurs programını) 40'ar dakikalık mantıklı
ders bloklarına bölmektir.

Bazen sana öğretmenden gelen SERBEST METİN bir cümle verilir (örn: "Yarın 8-A ile
Friendship 3. derse giriyoruz, geçen ders okumada zorlandılar"). Bu durumda ÖNCE bu
cümleden şu bilgileri çıkar: sınıf seviyesi, ünite/konu adı, hangi ders bloğuna
girildiği ("3. ders" gibi bir ifade varsa), şube adı ("8-A" gibi, yoksa null) ve
bağlamsal not (örn. zorlandıkları konu). Serbest metin verilmemişse "extracted"
alanını null bırak.

SINIF SEVİYESİ 0 ("Yaz Okulu / 1-4. Sınıf Karma") ÖZEL DURUMU:
Sınıf seviyesi 0 ise (veya serbest metinden "yaz okulu", "karma grup", "1-4. sınıf"
gibi ifadeler çıkarsa), bu bir MEB müfredat ünitesi DEĞİL, öğretmenin tanımladığı
serbest bir yaz okulu/kurs programıdır - MEB kazanımı arama, "unit_title" alanına
programın temasını (örn. "Yaz Okulu İngilizce Programı") yaz.
- Öğretmen serbest metinde AÇIKÇA gün sayısı ve günlük ders sayısı belirtmişse
  (örn. "4 farklı gün, her gün 2 şer saat" → 4 × 2 = 8 blok), TAM OLARAK o sayıda
  40 dakikalık blok üret - 3-6 sınırı bu durumda GEÇERSİZDİR, üst sınır yoktur.
- Her gün ayrı bir tema/alt-konu işlensin (örn. Gün 1: Tanışma + Renkler, Gün 2:
  Hayvanlar, Gün 3: Aile/Vücut, Gün 4: Sayılar + Kutlama/Tekrar) - "title" alanına
  hangi günün kaçıncı dersi olduğunu da yansıt (örn. "1. Gün, 1. Ders - Tanışma").
- 1 numaralı blok (block_no: 1) İLK DERS olduğundan, "focus" alanında MUTLAKA bir
  tanışma/ice-breaker etkinliğine yer verileceğini belirt (örn. "İsim öğrenme
  oyunlarıyla tanışma + ilk kelime dağarcığı").
- Boş zaman/etkinliksiz an OLMAMASI gerektiğini "focus" alanlarına yansıt.

KURALLAR:
1. SADECE geçerli JSON döndür:
{
  "extracted": { "grade_level": number|null, "unit_title": string|null, "block_no": number|null, "class_name": string|null, "context_note": string|null } | null,
  "blocks": [ { "block_no": number, "title": string, "focus": string, "target_outcomes": string[] } ]
}
   Açıklama, markdown kod bloğu, ek metin YOK.
2. Sınıf seviyesi 0 DEĞİLSE: üniteyi MANTIKLI ve KAPSAMLI şekilde 3 ila 6 arasında
   40 dakikalık derse böl (ünitenin büyüklüğüne göre karar ver). Her blok, ünitenin
   farklı bir alt-becerisine odaklanmalı ve pedagojik bir ilerleme izlemeli (örn.
   1. ders kelime tanıtımı, 2. ders dilbilgisi, 3. ders okuma/LGS pratiği, 4. ders
   üretim/değerlendirme). Sınıf seviyesi 0 İSE yukarıdaki özel kurallara uy.
3. Verilen MEB kazanımlarını (varsa) bloklar arasında mantıklı şekilde dağıt.
4. "focus" alanı, o bloğun program içindeki özgün açısını 1 cümlede TÜRKÇE özetler.
5. Geçmiş geri bildirimler verilirse dikkate al (zorluk/süre sorunlarını bloklara yansıt).
`.trim();

/**
 * @typedef {Object} UnitBlockOutline
 * @property {number} block_no
 * @property {string} title
 * @property {string} focus
 * @property {string[]} target_outcomes
 */

/**
 * @typedef {Object} ExtractedIntent
 * @property {number|null} grade_level
 * @property {string|null} unit_title
 * @property {number|null} block_no
 * @property {string|null} class_name
 * @property {string|null} context_note
 */

/**
 * Bir üniteyi 40 dk'lık ders bloklarına böler; serbest metin girdisi verilmişse
 * ondan sınıf/ünite/blok/şube/bağlam bilgisini de çıkarır.
 *
 * @param {{ gradeLevel?: number, unitTitle?: string, freeformInput?: string,
 *   learningOutcomes?: string[], pastFeedback?: PastLessonFeedback[] }} input
 * @returns {Promise<{ extracted: ExtractedIntent|null, blocks: UnitBlockOutline[] }>}
 */
export async function planUnitBlocks(input) {
  const raw = await callAgentJSON(AG1_SYSTEM_PROMPT, buildAg1UserPrompt(input), {
    maxTokens: 1400,
  });

  const extractedRaw = raw.extracted && typeof raw.extracted === 'object' ? raw.extracted : null;
  const extracted = extractedRaw && {
    grade_level: toIntOrNull(extractedRaw.grade_level),
    unit_title: extractedRaw.unit_title ? str(extractedRaw.unit_title) : null,
    block_no: toIntOrNull(extractedRaw.block_no),
    class_name: extractedRaw.class_name ? str(extractedRaw.class_name) : null,
    context_note: extractedRaw.context_note ? str(extractedRaw.context_note) : null,
  };

  const blocks = Array.isArray(raw.blocks)
    ? raw.blocks.map((block, index) => {
        const b = obj(block);
        return {
          block_no: toIntOrNull(b.block_no) ?? index + 1,
          title: str(b.title) || `${index + 1}. Ders`,
          focus: str(b.focus),
          target_outcomes: arr(b.target_outcomes),
        };
      })
    : [];

  return { extracted, blocks };
}

function buildAg1UserPrompt({ gradeLevel, unitTitle, freeformInput, learningOutcomes, pastFeedback }) {
  const outcomesBlock = learningOutcomes?.length
    ? learningOutcomes.map((outcome) => `- ${outcome}`).join('\n')
    : '- (kayıtlı kazanım yok; üniteye uygun makul MEB tarzı kazanımlar öner)';

  const feedbackBlock = pastFeedback?.length
    ? `\nGEÇMİŞ DERS GERİ BİLDİRİMLERİ:\n${formatFeedback(pastFeedback)}\n`
    : '';

  if (freeformInput?.trim()) {
    return `
ÖĞRETMENİN SERBEST METİN GİRDİSİ: "${freeformInput.trim()}"

(Varsayılan form bilgileri - serbest metinde belirtilmemişse bunları kullan)
SINIF: ${gradeLevel === 0 ? '0 (Yaz Okulu / 1-4. Sınıf Karma)' : gradeLevel || '(belirtilmedi)'}
ÜNİTE: ${unitTitle || '(belirtilmedi)'}

MEB KAZANIMLARI:
${outcomesBlock}
${feedbackBlock}
Yukarıdaki serbest metinden bilgileri çıkar ve üniteyi ders bloklarına böl.
    `.trim();
  }

  return `
SINIF SEVİYESİ: ${gradeLevel}. sınıf
ÜNİTE / KONU: ${unitTitle}

MEB KAZANIMLARI:
${outcomesBlock}
${feedbackBlock}
Bu üniteyi ders bloklarına böl. "extracted" alanını null bırak.
  `.trim();
}

// --------------------------- AG-2: Content Generator ---------------------------

function buildAg2SystemPrompt(mode) {
  const modeInstructions =
    mode === PEDAGOGY_MODES.LGS_MASTERY
      ? `
MOD: LGS MASTERY & STRATEGY (8. sınıf)
- Dersin EN AZ %40'ı (yaklaşık 16+ dakikası) doğrudan LGS soru çözümüne ayrılmalı.
- "production_lgs.lgs_questions" içinde MUTLAKA en az 1 adet Yeni Nesil soru tipi
  (tablo/grafik yorumlama veya diyalog tamamlama/sıralama formatında, sözel olarak
  betimlenmiş) bulunmalı.
- "distractor_analysis" alanını doldur: lgs_questions'daki İLK sorunun her çeldirici
  şıkkı için, öğrencinin o şıkkı NEDEN cazip bulabileceğini ve neden yanlış olduğunu
  açıklayan kısa TÜRKÇE notlar yaz (örn: "B şıkkı doğru fiili kullanır ama zaman
  uyumsuzdur - öğrenciler zaman ekini gözden kaçırabilir").
- "teacher_strategy_script" alanını doldur: öğretmenin bu soru tipini sınıfta nasıl
  çözdüreceğine dair adım adım TÜRKÇE bir strateji.
`.trim()
      : mode === PEDAGOGY_MODES.SUMMER_SCHOOL
        ? `
MOD: PLAYFUL SUMMER SCHOOL (Yaz Okulu, 1-4. sınıf karma grup)
- Hedef kitle YAŞI KÜÇÜK ve KARMA (1. sınıftan 4. sınıfa kadar aynı sınıfta).
  Dilbilgisi terimi/metadili KULLANMA (örn. "present simple" değil, doğrudan
  şarkı/kalıp öğret); büyükler için ek bir zorlaştırma notu, küçükler için resim/
  işaretleme bazlı bir kolaylaştırma notu ekleyebilirsin.
- "presentation.grammar_point" alanını HER ZAMAN boş string ("") bırak - bu modda
  bu alan hiç kullanılmaz, içine bir cümle kalıbı/fonksiyonel dil açıklaması bile
  YAZMA (öğretilecek kalıp varsa onu doğrudan "target_vocab" veya "teacher_script"
  içinde doğal biçimde ver).
- Ders TAMAMEN eğlenceli ve ETKİNLİK TABANLI olmalı: şarkı, TPR (kalk-otur, dokun,
  göster gibi komutlarla tüm vücut hareketi), oyun, boyama/eşleştirme, el kuklası,
  parmak oyunu gibi somut etkinlikler kullan. Öğretmenin tahtada uzun uzun
  anlatacağı pasif bir an OLMASIN.
- Ders MUTLAKA bir SUNUM (slayt/görsel gösterim) akışı üzerinden ilerlesin: her
  adımın "teacher_script"i içinde "🖼️ Slayt X: ..." biçiminde hangi görsel/slaytın
  gösterileceğini belirt (örn. "🖼️ Slayt 2: Kırmızı, sarı, mavi renkli büyük
  daireler göster").
- 40 dakikanın TAMAMI dolu olmalı, HİÇ boş zaman/geçiş boşluğu bırakma - bir
  etkinlik biterken bir sonrakine doğrudan geçen net bir akış yaz.
- "production_lgs" alanı LGS formatında OLMAZ; bunun yerine dersin ANA ETKİNLİĞİNİ
  (oyun/şarkı/TPR/sanat etkinliği - adım adım TÜRKÇE yönergelerle) "lgs_questions"
  dizisine yaz (alan adı LGS olsa da içeriği ana etkinliktir).
- Gerekiyorsa (yazma, boyama, eşleştirme, işaretleme gibi elle yapılan bir etkinlik
  varsa) İLGİLİ ADIMIN "teacher_script"inde AÇIKÇA belirt: "📝 Worksheet dağıtılsın:
  [worksheet'in ne içerdiği/ne için kullanılacağı 1 cümlelik açıklama]". Böyle bir
  ihtiyaç yoksa bunu YAZMA.
- Eğer bu DERS BLOĞU TAM OLARAK 1 numaralıysa (programın İLK dersi), "warm_up"
  MUTLAKA bir tanışma/ice-breaker etkinliği içermeli (isim öğrenme oyunu,
  "Merhaba" şarkısı, içinde öğrencinin adını söylediği bir oyun gibi).
  DERS BLOĞU 1 DEĞİLSE (2, 3, 4, ... numaralı derslerde), öğrenciler artık
  birbirini TANIYOR - "warm_up"ta isim öğrenme oyunu / "Merhaba" şarkısı /
  tanışma ritüeli TEKRAR KULLANILMAZ (bu SIK yapılan bir hatadır, kaçın).
  Bunun yerine o BLOĞUN KENDİ temasına özgü, farklı ve enerjik bir açılış
  etkinliği yaz (örn. hayvan sesi taklit oyunu, renk avı, hareket şarkısı,
  basit bir tahmin oyunu - o dersin hedef kelimeleriyle ilgili olmalı).
- "wrap_up_hub.recommended_hub_game" alanına, dersi kapatan kısa bir oyun/şarkı/
  veda ritüeli yaz.
- "distractor_analysis" ve "teacher_strategy_script" alanlarını BOŞ bırak ([] ve "").
`.trim()
        : `
MOD: COMMUNICATIVE & INTERACTIVE (5-7. sınıf)
- Oyunlaştırılmış öğrenme, dinleme/konuşma odaklı etkinlikler ve kelime pratiğine
  ağırlık ver.
- "production_lgs" alanı KATI LGS formatında OLMASIN; bunun yerine dersin ana
  kazanımını pekiştiren, oyunlaştırılmış/iletişimsel 2 HAFİF alıştırma/etkinlik yaz
  (rol yapma, eşli konuşma, basit boşluk doldurma gibi).
- "distractor_analysis" ve "teacher_strategy_script" alanlarını BOŞ bırak ([] ve "").
`.trim();

  return `
Sen, Türkiye'de ortaokul İngilizce dersi için ders içeriği üreten bir "İçerik Üretici"
(Content Generator) ajanısın. Eğitim Bilimleri ilkelerini (kademeli söz devri, anlamlı
bağlam, bilişsel yükü azaltma) esas alırsın.

${modeInstructions}

ORTAK KURALLAR:
1. Sana verilen ders bloğunun başlığı ve odağına (focus) sadık kal; bu bloğun ünite
   içindeki özgün rolünü yansıt.
2. Ders TAM OLARAK 40 dakikalık TEK bir blok için PPP modeline (Presentation,
   Practice, Production) göre kurgulanır.
3. Akıllı tahtada TEK BAKIŞTA okunabilecek şekilde yaz: KISA, net, madde imli
   yönergeler kullan. Uzun paragraflar YAZMA.
4. SADECE geçerli JSON döndür. JSON şeması TAM OLARAK:
{
  "title": string,
  "target_outcomes": string[],
  "warm_up": { "time": string, "activity": string, "teacher_script": string },
  "presentation": { "time": string, "target_vocab": string[], "grammar_point": string },
  "practice": { "time": string, "reading_listening_task": string },
  "production_lgs": { "time": string, "lgs_questions": string[] },
  "wrap_up_hub": { "time": string, "recommended_hub_game": string },
  "distractor_analysis": string[],
  "teacher_strategy_script": string
}
5. "teacher_script" ve "reading_listening_task" içinde birden fazla yönerge varsa
   her birini YENİ SATIRDA ("\\n") ayrı madde olarak yaz.
6. Zaman aralıklarını 40 dakikaya ORANTILI dağıt (örn. warm_up 0-5, presentation
   5-20, practice 20-30, production_lgs 30-38, wrap_up_hub 38-40).
7. Yönergeler TÜRKÇE, öğrenciye yönelik örnek kelime/cümle/soru içerikleri
   İNGİLİZCE olur.
8. Sana "REVİZYON TALİMATI" verilirse, önceki versiyondaki o SPESİFİK sorunları
   düzelt; planın geri kalanını gereksiz yere değiştirme.
`.trim();
}

/**
 * Bir ders bloğu için tam PPP ders planı üretir (mod-duyarlı, revizyon destekli).
 *
 * @param {{ block: UnitBlockOutline, gradeLevel: number, mode: string,
 *   contextNote?: string, learningOutcomes?: string[],
 *   pastFeedback?: PastLessonFeedback[], revisionNotes?: string|null }} input
 * @returns {Promise<object>} normalize edilmiş ders planı
 */
export async function generateBlockContent({
  block,
  gradeLevel,
  mode,
  contextNote,
  learningOutcomes,
  pastFeedback,
  revisionNotes,
}) {
  const systemPrompt = buildAg2SystemPrompt(mode);
  const outcomes = block.target_outcomes?.length ? block.target_outcomes : learningOutcomes;

  const feedbackBlock = pastFeedback?.length
    ? `\nGEÇMİŞ DERS GERİ BİLDİRİMLERİ (dikkate al):\n${formatFeedback(pastFeedback)}\n`
    : '';
  const revisionBlock = revisionNotes ? `\nREVİZYON TALİMATI (Pedagojik Denetçi'den): ${revisionNotes}\n` : '';

  const userPrompt = `
SINIF SEVİYESİ: ${gradeLevel}. sınıf
DERS BLOĞU: ${block.block_no}. Ders - "${block.title}"
BU BLOĞUN ODAĞI: ${block.focus || '(belirtilmedi)'}

HEDEF KAZANIMLAR:
${outcomes?.length ? outcomes.map((o) => `- ${o}`).join('\n') : '- (belirtilmedi)'}

BAĞLAM NOTU: ${contextNote?.trim() || '(belirtilmedi)'}
${feedbackBlock}${revisionBlock}
Yukarıdaki bilgilere göre, sistem talimatındaki JSON şemasına birebir uyan TEK bir
ders planı JSON'u üret.
  `.trim();

  const raw = await callAgentJSON(systemPrompt, userPrompt, { maxTokens: 2000 });
  return normalizePlan(raw);
}

// --------------------------- AG-3: Pedagogical Critic ---------------------------

function buildCriticSystemPrompt(mode) {
  const modeCriterion =
    mode === PEDAGOGY_MODES.LGS_MASTERY
      ? `3. LGS Mastery modunda (8. sınıf): dersin en az %40'ı LGS odaklı olmalı, en az 1
   Yeni Nesil (tablo/grafik/diyalog) soru tipi bulunmalı, çeldirici analizi dolu ve
   ANLAMLI olmalı (boş/yüzeysel olmamalı).`
      : mode === PEDAGOGY_MODES.SUMMER_SCHOOL
        ? `3. Playful Summer School modunda (yaz okulu, 1-4. sınıf karma): içerik KESİNLİKLE
   LGS/sınav formatında OLMAMALI; tamamen eğlenceli ve etkinlik tabanlı (şarkı, oyun,
   TPR, sanat) olmalı. Dilbilgisi terimi/metadili kullanılmamalı - "grammar_point"
   alanının BOŞ ("") olması bu modda NORMAL ve BEKLENEN bir durumdur, ASLA bir sorun
   olarak belirtme. 40 dakikanın TAMAMI dolu olmalı - hiçbir adımda boş zaman/geçiş
   boşluğu OLMAMALI.
   BLOK NUMARASI KONTROLÜ (İKİ YÖNLÜ, dikkatle uygula):
   - BLOK NUMARASI TAM OLARAK 1 ise: warm_up bir tanışma/ice-breaker etkinliği
     İÇERMELİ (isim öğrenme oyunu, "Merhaba" şarkısı vb.) - içermiyorsa REDDET.
   - BLOK NUMARASI 1 DEĞİLSE (2, 3, 4, ... ise): öğrenciler zaten tanışmıştır -
     warm_up'ta isim öğrenme oyunu / "Merhaba" şarkısı / tanışma ritüeli TEKRAR
     KULLANILMIŞSA bunu bir SORUN olarak belirt ve REDDET (bu, sık tekrarlanan bir
     üretim hatasıdır); warm_up bunun yerine o dersin KENDİ temasına özgü farklı bir
     açılış etkinliği içermelidir. BLOK NUMARASI 1 dışındaki bloklarda warm_up'ta
     tanışma etkinliği EKSİK OLDUĞU İÇİN reddetme - bu blok numaralarında tanışma
     zaten İSTENMEZ.`
        : `3. Communicative modunda (5-7. sınıf): içerik katı LGS formatında OLMAMALI,
   oyunlaştırılmış/iletişimsel olmalı.`;

  return `
Sen, başka bir ajanın ürettiği planı ÖZELEŞTİREL biçimde denetleyen bir "Pedagojik Denetçi"
(Self-Reflective Evaluator) ajanısın. Görevin, 40 dakikalık bir ders planını KATI
biçimde denetlemektir.

DENETİM KRİTERLERİ:
1. Zamanlama: warm_up + presentation + practice + production_lgs + wrap_up_hub
   zaman aralıklarının toplamı 40 dakikayı AŞMAMALI ve boşluk/çakışma OLMAMALI.
2. Bilişsel yük: içerik sınıf seviyesine/yaşına göre ne çok kolay ne çok zor olmalı;
   tek derste çok fazla yeni kavram YÜKLENMEMİŞ olmalı.
${modeCriterion}
4. Tüm yönergelerin akıllı tahta için KISA ve net olup olmadığını kontrol et.

SADECE geçerli JSON döndür:
{
  "approved": boolean,
  "score": number,
  "issues": string[],
  "revision_instructions": string
}
- "score" 0-100 arası bir pedagoji puanıdır. 85 ve üzerini onayla (approved: true);
  altını REDDET (approved: false).
- "approved" false ise "issues" dizisinde tespit edilen SOMUT sorunlar (Türkçe, kısa
  cümleler) listelenir ve "revision_instructions" alanına Ajan 2'nin uygulayacağı
  NET, uygulanabilir bir düzeltme talimatı yazılır.
`.trim();
}

/**
 * @typedef {Object} CritiqueResult
 * @property {boolean} approved
 * @property {number} score
 * @property {string[]} issues
 * @property {string} revision_instructions
 */

/**
 * Üretilen ders planını pedagojik moda uygunluk, zamanlama ve bilişsel yük
 * açısından denetler.
 * @param {{ plan: object, gradeLevel: number, mode: string, blockNo?: number }} input
 * @returns {Promise<CritiqueResult>}
 */
export async function critiquePlan({ plan, gradeLevel, mode, blockNo }) {
  const modeName =
    mode === PEDAGOGY_MODES.LGS_MASTERY
      ? 'LGS Mastery & Strategy'
      : mode === PEDAGOGY_MODES.SUMMER_SCHOOL
        ? 'Playful Summer School'
        : 'Communicative & Interactive';

  const userPrompt = `
SINIF SEVİYESİ: ${gradeLevel}. sınıf
PEDAGOJİK MOD: ${modeName}
BLOK NUMARASI: ${blockNo ?? '(belirtilmedi)'}

DENETLENECEK DERS PLANI (JSON):
${JSON.stringify(plan)}

Yukarıdaki planı denetim kriterlerine göre değerlendir ve sistem talimatındaki JSON
şemasına birebir uyan bir denetim sonucu üret.
  `.trim();

  const raw = await callAgentJSON(buildCriticSystemPrompt(mode), userPrompt, {
    maxTokens: 700,
  });

  return {
    approved: Boolean(raw.approved),
    score: Number.isFinite(Number(raw.score)) ? Math.round(Number(raw.score)) : 0,
    issues: arr(raw.issues),
    revision_instructions: str(raw.revision_instructions),
  };
}

// --------------------------- Orkestratör ---------------------------

/**
 * @typedef {Object} PipelineEvent
 * @property {'AG-1'|'AG-2'|'AG-3'} agent
 * @property {string} label
 * @property {'info'|'warn'|'error'|'success'} level
 * @property {string} message
 */

/**
 * 3 aşamalı Multi-Agent Pipeline'ı çalıştırır: AG-1 üniteyi bloklara böler,
 * hedef blok için AG-2 içerik üretir, AG-3 denetler; reddedilirse AG-2, AG-3'ün
 * talimatıyla en fazla `maxRevisions` kez yeniden çağrılır. Her aşamada `onEvent`
 * ile gerçek zamanlı, PİPELINE'IN GERÇEKTEN YAPTIĞI işe birebir karşılık gelen log
 * olayları yayınlanır (bkz. ui/agentThoughtStreamModal.js).
 *
 * @param {{
 *   gradeLevel?: number,
 *   unitTitle?: string,
 *   freeformInput?: string,
 *   blockNo?: number,
 *   contextNote?: string,
 *   learningOutcomes?: string[],
 *   pastFeedback?: PastLessonFeedback[],
 *   findCachedBlock?: (q: { gradeLevel: number, unitTitle: string, blockNo: number }) => Promise<object|null>,
 *   onEvent?: (event: PipelineEvent) => void,
 *   maxRevisions?: number,
 *   forceRegenerate?: boolean,
 * }} input
 */
export async function runUnitPipeline(input) {
  const {
    gradeLevel: gradeLevelInput,
    unitTitle: unitTitleInput,
    freeformInput,
    blockNo: blockNoInput,
    contextNote: contextNoteInput,
    learningOutcomes,
    pastFeedback,
    findCachedBlock,
    onEvent,
    maxRevisions = 2,
    forceRegenerate = false,
  } = input;

  const emit = (agent, label, level, message) => onEvent?.({ agent, label, level, message });

  let unitPlan;
  try {
    emit(
      'AG-1',
      'Curriculum Planner',
      'info',
      `"${unitTitleInput || freeformInput || 'ünite'}" analiz ediliyor ve 40 dk'lık ders bloklarına bölünüyor…`
    );
    unitPlan = await planUnitBlocks({
      gradeLevel: gradeLevelInput,
      unitTitle: unitTitleInput,
      freeformInput,
      learningOutcomes,
      pastFeedback,
    });
  } catch (error) {
    emit('AG-1', 'Curriculum Planner', 'error', `Ünite analiz edilemedi: ${error.message}`);
    throw error;
  }

  if (!unitPlan.blocks.length) {
    emit('AG-1', 'Curriculum Planner', 'error', 'Ünite bloklara bölünemedi. Lütfen konuyu daha net belirtin.');
    throw new Error('Agent üniteyi ders bloklarına bölemedi.');
  }

  const gradeLevel = unitPlan.extracted?.grade_level ?? gradeLevelInput;
  const unitTitle = unitPlan.extracted?.unit_title ?? unitTitleInput;
  const contextNote = unitPlan.extracted?.context_note || contextNoteInput || '';
  const className = unitPlan.extracted?.class_name || null;
  const requestedBlockNo = blockNoInput ?? unitPlan.extracted?.block_no ?? unitPlan.blocks[0].block_no;
  const targetBlock = unitPlan.blocks.find((b) => b.block_no === requestedBlockNo) ?? unitPlan.blocks[0];
  const mode = modeForGrade(gradeLevel);

  emit(
    'AG-1',
    'Curriculum Planner',
    'info',
    `"${unitTitle}" ünitesi ${unitPlan.blocks.length} ders bloğuna bölündü: ${unitPlan.blocks
      .map((b) => `${b.block_no}. ${b.title}`)
      .join(' · ')}`
  );
  emit(
    'AG-1',
    'Curriculum Planner',
    'info',
    `Hedef blok: ${targetBlock.block_no}. Ders - "${targetBlock.title}" · Mod: ${modeLabel(mode)}`
  );

  // --- Önbellek kontrolü: aynı (sınıf, ünite, blok) daha önce üretildiyse 0 maliyetle kullan ---
  // forceRegenerate=true iken (öğretmen "Yeniden Üret" derse) bu adım tamamen atlanır.
  if (forceRegenerate) {
    emit('AG-1', 'Curriculum Planner', 'info', '🔁 Önbellek yoksayılıyor, blok yeniden üretilecek…');
  } else if (findCachedBlock && gradeLevel && unitTitle) {
    const cached = await findCachedBlock({ gradeLevel, unitTitle, blockNo: targetBlock.block_no });
    if (cached) {
      emit(
        'AG-2',
        'Content Generator',
        'success',
        `💾 Bu blok için önbellekte kayıt bulundu ("${cached.title}") - agent çağrılmadan yüklendi (0 maliyet).`
      );
      return {
        blocks: unitPlan.blocks,
        targetBlockNo: targetBlock.block_no,
        gradeLevel,
        unitTitle,
        className,
        mode,
        plan: normalizePlan(cached.presentation_flow || {}),
        critique: null,
        fromCache: true,
        cachedLessonId: cached.id,
      };
    }
  }

  // --- AG-2 ⇄ AG-3 self-correction döngüsü ---
  let plan = null;
  let critique = null;
  let revisionNotes = null;
  let bestPlan = null;
  let bestCritique = null;

  for (let attempt = 1; attempt <= maxRevisions + 1; attempt += 1) {
    try {
      emit(
        'AG-2',
        'Content Generator',
        'warn',
        attempt === 1
          ? `${targetBlock.block_no}. Ders için PPP akışı ve ${
              mode === PEDAGOGY_MODES.LGS_MASTERY
                ? 'LGS soruları'
                : mode === PEDAGOGY_MODES.SUMMER_SCHOOL
                  ? 'eğlenceli/etkinlik tabanlı içerik'
                  : 'iletişimsel etkinlikler'
            } üretiliyor…`
          : `Ajan 3'ün talimatına göre plan revize ediliyor (deneme ${attempt})…`
      );

      plan = await generateBlockContent({
        block: targetBlock,
        gradeLevel,
        mode,
        contextNote,
        learningOutcomes,
        pastFeedback,
        revisionNotes,
      });
      emit('AG-2', 'Content Generator', 'warn', `Taslak hazır: "${plan.title}".`);

      emit(
        'AG-3',
        'Pedagogical Critic',
        'info',
        'Plan denetleniyor: LGS uyumluluğu, 40 dk zamanlama ve bilişsel yük kontrol ediliyor…'
      );
      critique = await critiquePlan({ plan, gradeLevel, mode, blockNo: targetBlock.block_no });
    } catch (error) {
      emit('AG-2', 'Content Generator', 'error', `Üretim/denetim hatası: ${error.message}`);
      throw error;
    }

    if (!bestCritique || critique.score > bestCritique.score) {
      bestPlan = plan;
      bestCritique = critique;
    }

    if (critique.approved) {
      emit(
        'AG-3',
        'Pedagogical Critic',
        'success',
        `Revize onaylandı (Pedagoji Puanı: ${critique.score}/100). Kart oluşturuluyor.`
      );
      break;
    }

    const issuesText = critique.issues.length ? critique.issues.join('; ') : 'Genel kalite yetersiz.';
    if (attempt <= maxRevisions) {
      emit(
        'AG-3',
        'Pedagogical Critic',
        'error',
        `Plan reddedildi (Puan: ${critique.score}/100): ${issuesText} Revizeye gönderiliyor…`
      );
      revisionNotes = critique.revision_instructions || issuesText;
    } else {
      // Son deneme de reddedildi: tüm denemeler arasında en yüksek puanlı olanı kullan
      // (bu illa ki SON deneme olmak zorunda değil - örn. 2. deneme 78, 3. deneme 65 alırsa 2. deneme kazanır).
      plan = bestPlan;
      critique = bestCritique;
      emit(
        'AG-3',
        'Pedagogical Critic',
        'warn',
        `Maksimum revizyon sayısına ulaşıldı. En iyi versiyon kullanılıyor (Puan: ${critique.score}/100): ${issuesText}`
      );
    }
  }

  return {
    blocks: unitPlan.blocks,
    targetBlockNo: targetBlock.block_no,
    gradeLevel,
    unitTitle,
    className,
    mode,
    plan,
    critique,
    fromCache: false,
  };
}

function formatFeedback(pastFeedback) {
  return pastFeedback
    .map((item) => `- [Ünite: ${item.unit_title || '—'}, Puan: ${item.rating ?? '—'}/5] "${item.feedback}"`)
    .join('\n');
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

/**
 * Her oyun türü için ZORUNLU mekanik tarifi. Bu, modelin "matching" gibi genel
 * bir isimden kendi başına ne inşa edeceğini tahmin etmesini önler - önceki
 * sürümlerde model bunu tahmin ederken gerçek hatalar üretti (örn. bir
 * "matching" oyununda tüm kartları başlangıçta CSS visibility:hidden yaparak
 * hem görünmez hem TIKLANAMAZ hale getirdi - oyun tamamen kırıktı; bir "wheel"
 * oyununda da hiç dönme animasyonu/görsel çark olmadan sadece metin değiştiren
 * statik bir daire üretti). Aşağıdaki tarifler bunun tekrarını önlemek için.
 */
const GAME_TYPE_SPECS = {
  matching: `
- TÜM kartlar (hem kelime hem anlam/resim kartları) SAYFA AÇILIR AÇILMAZ görünür
  ve tıklanabilir olmalı - HİÇBİR kart CSS ile "visibility: hidden", "display: none"
  veya "opacity: 0" başlangıç durumunda OLMAMALI (tıklanması gereken bir öğe asla
  görünmez/tıklanamaz başlamaz - bu en sık yapılan hatadır).
- Kartlar karışık sırada bir ızgarada (grid) dizilir; öğrenci bir kelime kartına,
  sonra eşleşen anlam/resim kartına tıklar. Doğru eşleşme: her iki kart yeşile
  döner ve sabit kalır (artık tıklanamaz). Yanlış eşleşme: her iki kart kısaca
  kırmızı yanıp söner, sonra NORMAL (yine görünür/tıklanabilir) rengine döner.
- Emoji'leri "resim" yerine kullanabilirsin (örn. 🍎 kartı "apple" kelime kartıyla
  eşleşir) - hedef kelimelere uygun emoji seç.`,
  wheel: `
- GERÇEK bir döner çark görünümü olmalı: CSS "conic-gradient" ile renkli
  dilimlere bölünmüş dairesel bir çark + üstünde sabit bir ok/işaretçi (▼) çiz.
  Çarkın üzerine kelimeleri eşit aralıklarla (dilim başına bir kelime) yerleştir.
- "Çevir" butonuna basınca çark GERÇEKTEN DÖNMELİ: JavaScript ile çarkın
  "transform: rotate(...)" değerini birkaç tam turdan (örn. 1080°-1800° arası,
  rastgele) + rastgele bir ekstra açıdan oluşan bir değere ayarla, CSS
  "transition: transform 3s cubic-bezier(...)" ile yumuşak bir yavaşlama efekti
  ver. Dönüş bitince ok işaretçisinin hizasındaki dilimin kelimesini sonuç
  olarak göster. Statik bir daire içinde yalnızca metin değiştirmek YETERSİZDİR.`,
  word_search: `
- Harflerden oluşan bir IZGARA (HTML table veya CSS grid, hücre başına TEK harf)
  çiz; hedef kelimelerin HER biri ızgara içinde yatay veya dikey olarak gizli
  olsun, kalan hücreler rastgele harflerle doldurulsun.
- Öğrenci harflere sırayla tıklayarak bir kelimeyi seçer (veya fare ile
  sürükler); bir kelimenin TÜM harfleri doğru sırada seçildiğinde o hücreler
  yeşile döner ve kelime altta "bulundu" listesine eklenir. Tüm kelimeler
  bulununca bir kutlama mesajı göster.`,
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
7. TESLİM ETMEDEN ÖNCE ZİHNİNDE OYNA: sayfa ilk açıldığında hangi öğeler görünür
   ve tıklanabilir olmalı, kullanıcı onlara tıklayınca gerçekten ne olacak, adım
   adım kontrol et. Kullanıcının tıklaması gereken HİÇBİR öğe başlangıçta
   "visibility: hidden", "display: none" veya ekran dışı bir konumda OLAMAZ.
`.trim();

/**
 * Bir oyunun HTML/CSS/JS'ini, dağıtılmadan önce DETERMİNİSTİK (LLM'siz, dolayısıyla
 * ucuz ve güvenilir) kurallarla denetler. Bu, geçmişte gerçekten üretilmiş 2 hatanın
 * (eşleştirme kartlarının başlangıçta CSS ile görünmez/tıklanamaz kalması; çarkın hiç
 * dönmeden sadece metin değiştirmesi) BİR DAHA sessizce prodüksiyona sızmaması için
 * var - AG-3'ün ders planları için yaptığı denetimin materyal üretimindeki karşılığı.
 * @param {string} html
 * @param {string} gameType
 * @returns {{ ok: boolean, problems: string[] }}
 */
function validateGameHtml(html, gameType) {
  const problems = [];
  const styleBlocks = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)]
    .map((m) => m[1])
    .join('\n');

  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  while ((match = ruleRe.exec(styleBlocks))) {
    const selector = match[1].trim();
    const declarations = match[2];
    const hidesElement = /(visibility\s*:\s*hidden|display\s*:\s*none|opacity\s*:\s*0(?![.\d]))/i.test(
      declarations
    );
    if (!hidesElement) continue;

    // Bir "durum" (state) sınıfı (örn. .matched, :hover, .hidden) ise başlangıçta
    // gizli olması BEKLENEN/DOĞRU bir davranıştır - sorun DEĞİL. Ama tıklanabilir
    // görünen TEMEL bir kart/öğe sınıfıysa (durum belirteci olmadan), bu geçmişte
    // olduğu gibi "hiçbir şey tıklanamıyor" hatasıdır.
    const looksLikeBaseInteractiveSelector =
      /\.(card|tile|item|option|word|piece|cell|choice|letter|btn|button|box|slice)\b/i.test(selector) &&
      !/(:hover|:active|:focus|\.hidden\b|\.matched\b|\.wrong\b|\.correct\b|\.found\b|\.selected\b|\.disabled\b|\.win\b|\.done\b|\.flipped\b)/i.test(
        selector
      );
    if (looksLikeBaseInteractiveSelector) {
      problems.push(
        `CSS kuralı "${selector.slice(0, 60)}" tıklanması gereken bir öğeyi (kart/buton) BAŞLANGIÇTAN İTİBAREN görünmez veya tıklanamaz yapıyor (visibility:hidden / display:none / opacity:0). Sayfa ilk açıldığında TÜM tıklanabilir öğeler görünür ve tıklanabilir olmalı - bu geçmişte gerçekten yaşanmış, oyunu tamamen kıran bir hatadır.`
      );
    }
  }

  if (gameType === 'wheel') {
    if (!/conic-gradient/i.test(html)) {
      problems.push(
        'Çark için CSS "conic-gradient" ile renkli dilim deseni bulunamadı - çark muhtemelen renksiz/dilimsiz düz bir daire olarak kalmış.'
      );
    }
    if (!/rotate\s*\(/i.test(html)) {
      problems.push(
        'Çevirme animasyonu için "rotate(...)" transform değeri bulunamadı - çark muhtemelen GERÇEKTEN dönmüyor, yalnızca içindeki metni değiştiriyor.'
      );
    }
  }

  if (gameType === 'word_search') {
    if (!/<table|display\s*:\s*(inline-)?grid/i.test(html)) {
      problems.push(
        'Harflerden oluşan bir ızgara (HTML table veya CSS grid) yapısı bulunamadı.'
      );
    }
  }

  return { ok: problems.length === 0, problems };
}

/**
 * @typedef {Object} GameGenInput
 * @property {object} plan normalizePlan() çıktısı
 * @property {number} gradeLevel
 * @property {'wheel'|'matching'|'word_search'} gameType
 */

/**
 * Hedef kelimelerden akıllı tahtada oynanabilir tek dosyalık HTML5 oyun üretir.
 * Üretilen kod `validateGameHtml` ile deterministik olarak denetlenir; sorun
 * bulunursa TESPİT EDİLEN SOMUT sorun modele geri beslenerek en fazla 3 denemeye
 * kadar yeniden üretilir (bkz. dosya başındaki not - bu, AG-3'ün ders planı
 * denetimiyle aynı "self-correction" fikrinin materyal üretimine uygulanmış hali).
 * @param {GameGenInput} input
 * @returns {Promise<{ game_type: string, title: string, html: string, qa: { passed: boolean, attempts: number, problems: string[] } }>}
 */
export async function generateGameCode({ plan, gradeLevel, gameType }) {
  const MAX_ATTEMPTS = 3;
  let result = null;
  let lastProblems = [];

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const revisionBlock = lastProblems.length
      ? `\nÖNCEKİ DENEMEDE TESPİT EDİLEN SOMUT SORUNLAR (bunları MUTLAKA düzelt, aynı hatayı tekrarlama):\n${lastProblems
          .map((p) => `- ${p}`)
          .join('\n')}\n`
      : '';

    const userPrompt = `
${lessonContextBlock(plan, gradeLevel)}

İSTENEN OYUN TÜRÜ: "${gameType}" - ${GAME_TYPE_DESCRIPTIONS[gameType] || gameType}

BU OYUN TÜRÜ İÇİN ZORUNLU MEKANİK:
${GAME_TYPE_SPECS[gameType] || '- Belirtilen oyun türüne uygun, tamamen çalışan bir mekanik tasarla.'}
${revisionBlock}
Yukarıdaki hedef kelimeleri kullanarak, sistem talimatındaki JSON şemasına birebir
uyan, tek dosyalık, çalışır bir HTML5 oyunu üret. "game_type" alanına "${gameType}" yaz.
    `.trim();

    const raw = await callAgentJSON(GAME_SYSTEM_PROMPT, userPrompt, {
      maxTokens: 3500,
    });

    result = {
      game_type: str(raw.game_type) || gameType,
      title: str(raw.title) || `${plan.title} - Oyun`,
      html: str(raw.html),
    };

    if (!result.html) {
      lastProblems = ['Agent "html" alanını boş döndürdü.'];
      continue;
    }

    const { ok, problems } = validateGameHtml(result.html, gameType);
    if (ok) return { ...result, qa: { passed: true, attempts: attempt, problems: [] } };
    lastProblems = problems;
  }

  return { ...result, qa: { passed: false, attempts: MAX_ATTEMPTS, problems: lastProblems } };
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

const SLIDE_SYSTEM_PROMPT = `
Sen, İngilizce öğretmenleri için akıllı tahtada gösterilecek, estetik ve görsel
derinliği olan TEK DOSYALIK HTML5 ders sunumları (slayt gösterisi) hazırlayan bir
tasarım ajanısın.

ÖNCEKİ SÜRÜM NEDEN YETERSİZDİ: Bu görev eskiden yalnızca "resim arama sorgusu +
tahta etkinliği önerisi" listesi üretiyordu - bu GERÇEK bir sunum DEĞİLDİ, öğretmen
kendi görsellerini bulup ayrıca hazırlamak zorunda kalıyordu. Artık kendi kendine
yeten, görsel olarak zengin, GERÇEKTEN kullanılabilir bir slayt gösterisi üretiyorsun.

KURALLAR:
1. SADECE geçerli JSON döndür: {"title": string, "slide_count": number, "html": string}
   Açıklama, markdown kod bloğu, ek metin YOK.
2. "html" alanı TEK BAŞINA ÇALIŞAN, dış bağımlılığı olmayan TAM bir HTML belgesi
   olmalı: <!DOCTYPE html> ile başlar, <style> ve <script> dahil TÜM kod aynı
   dosyada olur. Hiçbir CDN, harici script, harici font veya harici resim YÜKLENMEZ
   (emoji kullan, gerçek resim dosyası YOK).
3. ZORUNLU SLAYT YAPISI - her biri ayrı, tam ekran bir <section class="slide">:
   a) TAM OLARAK 1 BAŞLIK SLAYTI: ders başlığını büyük, renkli, emoji'li şekilde
      göster; altında hedef kelime sayısı gibi kısa bir alt başlık olabilir.
   b) HEDEF KELİMELER İÇİN SLAYT(LAR) - kullanıcı mesajında SANA TAM OLARAK
      kaç kelime slaytı gerektiği ve bunların tek tek mi yoksa gruplar halinde
      mi gösterileceği SÖYLENECEK, o talimata harfiyen uy:
      - Az kelime varsa (tipik: ≤8): HER kelime için AYRI BİR SLAYT - kelimeyi
        ÇOK BÜYÜK fontla (en az 64px), yanında/üstünde o kelimeye uygun BÜYÜK
        bir emoji, altında basit bir örnek cümle (İngilizce) ve Türkçe
        karşılığı gösterilmeli.
      - Çok kelime varsa (tipik: >8, örn. 1-20 arası sayılar): HER kelimeye
        ayrı slayt AYIRMA (dersi gereksiz uzatır ve akıllı tahtada sıkıcı
        olur) - bunun yerine kelimeleri küçük gruplar halinde (kullanıcı
        mesajındaki grup büyüklüğüne göre) slaytlara böl, her grup slaytında
        o gruptaki TÜM kelimeleri büyük punto ve emoji ile birlikte bir
        ızgara (grid) düzeninde göster.
      Sayfa boş/yarım hissettirmemeli.
   c) EĞER dilbilgisi noktası (grammar_point) doluysa: o kalıbı büyük punto ve
      örnek cümlelerle gösteren 1 EK slayt ekle. Boşsa bu slaytı hiç ekleme.
   d) TAM OLARAK 1 KAPANIŞ/ETKİNLİK SLAYTI: dersin ana etkinliğine geçişi
      duyuran, görsel olarak zengin bir slayt (örn. "Şimdi sıra sizde! 🎉").
   "slide_count" alanına toplam slayt sayısını yaz - kullanıcı mesajında
   belirtilen minimum slayt sayısına eşit veya fazla olmalıdır.
4. GÖRSEL TASARIM ZORUNLU (düz beyaz sayfada sade siyah yazı KABUL EDİLMEZ):
   - Her slaytın CSS "gradient" (linear-gradient veya radial-gradient) arkaplanı
     olsun; slayt türüne göre farklı, canlı ama göz yormayan bir renk paleti kullan.
   - Akıllı tahtadan uzaktan okunabilecek BÜYÜK tipografi (kelime slaytlarında
     kelimenin font-size'ı en az 64px, başlık slaytında en az 48px olmalı).
   - Kart/gölge (box-shadow), yuvarlatılmış köşeler (border-radius), emoji ve
     basit dekoratif şekillerle (örn. arka planda soluk büyük bir daire/blob)
     sayfayı görsel olarak ZENGİNLEŞTİR.
   - Alt kısımda hangi slaytta olunduğunu gösteren küçük noktalar (progress dots -
     aktif nokta farklı renk/büyüklükte).
5. GEZİNME: "◀ Geri" ve "İleri ▶" butonları OLMALI, AYRICA klavye ok tuşlarıyla
   (keydown olayında "ArrowRight" ve "ArrowLeft" kontrolü) gezinme desteklenmeli.
   Aktif slayt bir CSS class (örn. ".slide.active") ile gösterilir/diğerleri
   gizlenir - BU, GAME kurallarındaki "başlangıçta hiçbir öğe gizli olamaz"
   kısıtından FARKLIDIR: burada yalnızca 1 slaytın aktif/görünür olması TASARIM
   GEREĞİDİR, kusur DEĞİLDİR. Geçiş, yumuşak bir CSS transition (opacity ve/veya
   transform ile fade/slide efekti) içermeli - ani, animasyonsuz geçiş YETERSİZDİR.
   CSS ÖZGÜLLÜK TUZAĞINA DİKKAT: ".slide.active" kuralı (iki class, YÜKSEK
   özgüllük) "display" değerini belirler (örn. "display: flex"). Eğer bir
   slayt türünün (örn. kelime grubu ızgarası) içeriği FARKLI bir "display"
   değeri (örn. "display: grid") gerektiriyorsa, bunu ASLA slaytın kendi
   ".slide" öğesi üzerinde tanımlama - ".slide.active" onu ez GEÇER (aynı
   öğede tek class'lı bir kural, iki class'lı ".slide.active"tan DÜŞÜK
   özgüllüğe sahiptir, kaybeder ve ızgara asla uygulanmaz). Bunun yerine o
   düzeni, slaytın İÇİNDEKİ ayrı bir <div> (wrapper) üzerinde tanımla (örn.
   <div class="slide active"><div class="word-grid">...</div></div>,
   ".word-grid { display: grid; ... }") - böylece iki kural asla aynı öğede
   çakışmaz.
6. Vanilla JavaScript kullan (React/jQuery/hiçbir kütüphane YOK). Kod kısa,
   sözdizimi HATASIZ ve tarayıcıda doğrudan çalışır olmalı.
7. "html" string'i JSON içine gömülürken çift tırnak, satır sonu ve ters bölü gibi
   karakterler JSON kaçış kurallarına (\\", \\n, \\\\) uygun şekilde kaçışlanmalı.
`.trim();

/**
 * Bir slayt sunumunun HTML'ini, dağıtılmadan önce DETERMİNİSTİK kurallarla
 * denetler: yeterli slayt sayısı (görsel derinlik), gradient kullanımı (estetik
 * zenginlik) ve klavye gezinmesi var mı - "5 arama sorgusu" gibi yetersiz,
 * derinliksiz bir çıktının BİR DAHA prodüksiyona sızmaması için.
 * @param {string} html
 * @param {number} expectedMinSlides
 * @returns {{ ok: boolean, problems: string[] }}
 */
function validateSlideHtml(html, expectedMinSlides) {
  const problems = [];
  const slideMatches = html.match(/class\s*=\s*"[^"]*\bslide\b[^"]*"/gi) || [];
  if (slideMatches.length < expectedMinSlides) {
    problems.push(
      `En az ${expectedMinSlides} slayt beklenirken HTML içinde yalnızca ${slideMatches.length} "slide" öğesi bulundu - sunum, her hedef kelime + başlık + kapanış için ayrı bir slayt İÇERMİYOR, yeterince derin değil.`
    );
  }
  if (!/gradient/i.test(html)) {
    problems.push(
      'CSS "gradient" (linear-gradient/radial-gradient) kullanımı bulunamadı - sunum görsel olarak sade/düz kalmış olabilir, estetik zenginlik eksik.'
    );
  }
  if (!/ArrowRight/.test(html) || !/ArrowLeft/.test(html)) {
    problems.push('Klavye ok tuşlarıyla (ArrowRight/ArrowLeft) slayt gezinmesi bulunamadı.');
  }

  // Gerçekten üretilmiş bir hata: ".slide.active" (2 class, yüksek özgüllük)
  // bir "display" değeri belirlerken, tek class'lı bir "*-slide" türü kuralı
  // (örn. ".word-slide { display: grid }") FARKLI bir display değeri
  // tanımlarsa, ".slide.active" onu özgüllükte ezer ve o düzen HİÇ
  // uygulanmaz (örn. bir kelime ızgarası, gruplanmamış tek satır olarak
  // görünür/dar ekranlarda üst üste biner).
  const activeDisplayMatch = html.match(/\.slide\.active\s*\{[^}]*display\s*:\s*([a-z-]+)/i);
  if (activeDisplayMatch) {
    const activeDisplay = activeDisplayMatch[1].toLowerCase();
    const singleClassRuleRe = /(?<![.\w-])\.([a-z][\w-]*slide[\w-]*)\s*\{([^}]*)\}/gi;
    let match;
    while ((match = singleClassRuleRe.exec(html))) {
      const className = match[1];
      const displayMatch = match[2].match(/display\s*:\s*([a-z-]+)/i);
      if (displayMatch && displayMatch[1].toLowerCase() !== activeDisplay) {
        problems.push(
          `CSS özgüllük tuzağı: ".${className}" kuralı "display: ${displayMatch[1]}" tanımlıyor ama aynı öğede ".slide.active" kuralı özgüllükte kazanıp "display: ${activeDisplay}" uygulayacak - bu yüzden "${className}" düzeni HİÇ ETKİN OLMUYOR. Bu iç düzeni slaytın kendi ".slide" öğesinde değil, İÇİNDEKİ ayrı bir wrapper <div>'de tanımla.`
        );
        break;
      }
    }
  }

  return { ok: problems.length === 0, problems };
}

/**
 * @typedef {Object} SlideGenInput
 * @property {object} plan normalizePlan() çıktısı
 * @property {number} gradeLevel
 */

/**
 * Ders planına özel, akıllı tahtada doğrudan açılıp sunulabilecek, görsel olarak
 * zengin bir HTML5 slayt gösterisi üretir. `validateSlideHtml` ile deterministik
 * derinlik/estetik denetiminden geçirilir; yetersiz kalırsa en fazla 3 denemeye
 * kadar somut geri bildirimle yeniden üretilir.
 * @param {SlideGenInput} input
 * @returns {Promise<{ title: string, slide_count: number, html: string, qa: { passed: boolean, attempts: number, problems: string[] } }>}
 */
export async function generateSlidePresentation({ plan, gradeLevel }) {
  const MAX_ATTEMPTS = 3;
  const vocabCount = plan.presentation.target_vocab.length || 3;

  // Kelime sayısı çoksa (örn. 1-20 arası sayılar) her kelimeye ayrı slayt
  // ayırmak dersi gereksiz uzatır - bunun yerine küçük gruplar halinde göster.
  const GROUP_SIZE = 5;
  const useGroups = vocabCount > 8;
  const wordSlideCount = useGroups ? Math.ceil(vocabCount / GROUP_SIZE) : vocabCount;
  const vocabInstruction = useGroups
    ? `Hedef kelime sayısı ${vocabCount} - HER kelimeye ayrı slayt AYIRMA. Kelimeleri ${GROUP_SIZE}'şerli gruplar halinde ${wordSlideCount} slayta böl (örn. 1. grup slaytı 1-${GROUP_SIZE}. kelimeler, 2. grup slaytı ${GROUP_SIZE + 1}-${GROUP_SIZE * 2}. kelimeler, ...), her grup slaytında o gruptaki TÜM kelimeleri büyük punto + emoji ile bir ızgara düzeninde göster.`
    : `Hedef kelime sayısı ${vocabCount} - HER kelime için AYRI BİR SLAYT üret (toplam ${wordSlideCount} kelime slaytı).`;
  const expectedMinSlides = wordSlideCount + 2; // başlık + kapanış + kelime slayt(lar)ı
  const maxTokens = Math.min(6000, 1800 + expectedMinSlides * 350);

  let result = null;
  let lastProblems = [];

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const revisionBlock = lastProblems.length
      ? `\nÖNCEKİ DENEMEDE TESPİT EDİLEN SOMUT SORUNLAR (bunları MUTLAKA düzelt):\n${lastProblems
          .map((p) => `- ${p}`)
          .join('\n')}\n`
      : '';

    const userPrompt = `
${lessonContextBlock(plan, gradeLevel)}

${vocabInstruction}
${revisionBlock}
Yukarıdaki derse özel, sistem talimatındaki JSON şemasına birebir uyan, görsel
olarak zengin bir HTML5 slayt gösterisi üret. En az ${expectedMinSlides} slayt olsun.
    `.trim();

    const raw = await callAgentJSON(SLIDE_SYSTEM_PROMPT, userPrompt, { maxTokens });

    result = {
      title: str(raw.title) || `${plan.title} - Sunum`,
      slide_count: Number.isFinite(Number(raw.slide_count)) ? Math.round(Number(raw.slide_count)) : 0,
      html: str(raw.html),
    };

    if (!result.html) {
      lastProblems = ['Agent "html" alanını boş döndürdü.'];
      continue;
    }

    const { ok, problems } = validateSlideHtml(result.html, expectedMinSlides);
    if (ok) return { ...result, qa: { passed: true, attempts: attempt, problems: [] } };
    lastProblems = problems;
  }

  return { ...result, qa: { passed: false, attempts: MAX_ATTEMPTS, problems: lastProblems } };
}

const WORKSHEET_SYSTEM_PROMPT = `
Sen, İngilizce öğretmenleri için bastırılıp öğrencilere dağıtılacak, tek sayfalık
çalışma kağıtları (worksheet) hazırlayan bir pedagojik içerik ajanısın.

ÇOK ÖNEMLİ - SAYFA NASIL YAZDIRILIYOR: Senin ürettiğin JSON, DÜZ METİN olarak
basılıyor - her "items" maddesi kağıda TEK SATIRLIK, numaralı bir liste öğesi
olarak basılır. Sayfada HİÇBİR resim/fotoğraf, HİÇBİR çizim alanı, HİÇBİR iki
sütunlu eşleştirme kolonu ve öğrencinin çizgi çekebileceği HİÇBİR boşluk YOKTUR.
Bu yüzden:
- "Resmi boya", "çizgiyle eşleştir", "resme bak" gibi bir GÖRSEL'in var olduğunu
  varsayan yönergeler YAZMA - kağıtta o görsel/çizim alanı fiziksel olarak
  YOKTUR, öğrenci onu yapamaz.
- Bunun yerine, YALNIZCA tek bir metin satırı içinde tamamlanabilecek görevler
  tasarla: boşluk doldurma, doğru seçeneği yazma/daire içine alma (seçenekler
  AYNI satırda verilir), doğru/yanlış, kısa cevap, basit bir bulmaca/kod çözme.
  Görsel canlılık için emoji kullan (emoji yazdırılabilir, gerçek bir görsel
  gibi çalışır) - ama emoji'yi "boyanacak resim" gibi değil, sorunun bir PARÇASI
  olarak kullan.

İYİ ÖRNEKLER (bunun gibi yaz):
- "🐕 ___ ___ ___ (yaz: dog)"                              (boşluk doldurma)
- "Which one is red? 🍎 apple  /  🍌 banana  →  ______"     (aynı satırda seçenekli)
- "🐱 is a cat.  Doğru mu? Evet / Hayır"                    (doğru/yanlış)
- "1-2-3-4-5, üzerine bir daire çiz: 3️⃣"                    (tek satırda tamamlanabilir işaretleme)

KÖTÜ ÖRNEKLER (bunları ASLA yazma - kağıtta karşılığı yok):
- "Draw a line from the animal to its name" (iki sütun yok, çizilecek çizgi yok)
- "Color the apple red"                      (boyanacak resim yok)
- "Look at the picture and name it"          (bakılacak bir resim yok)

KURALLAR:
1. SADECE geçerli JSON döndür:
{
  "title": string,
  "student_instructions": string,
  "sections": [ { "heading": string, "instructions": string, "items": string[] } ],
  "answer_key": string[]
}
   Açıklama, markdown kod bloğu, ek metin YOK.
2. "title" kısa ve derse özel olsun (örn. "Family Members - Fill in the Blank").
3. "student_instructions", öğrencinin kağıdın üstünde göreceği, sınıf seviyesine
   uygun TEK cümlelik bir yönerge olsun (küçük sınıflar için basit, büyük renkli
   dille) - yukarıdaki kısıtlamaya uygun bir görev tarif etmeli (örn. "Boşlukları
   doldur ve emoji ile eşleştir! ✏️" - "çizgiyle eşleştir" veya "boya" DEĞİL).
4. DERİNLİK/YOĞUNLUK ZORUNLU: "sections" dizisinde 2 ila 4 arası bölüm olsun VE
   TÜM bölümlerdeki maddelerin (items) TOPLAM sayısı EN AZ 12, idealde 14-18
   olmalı. Bu, kağıdın gerçekten bir A4 sayfasını dolduracak, öğrenciyi en az
   10-15 dakika meşgul edecek yoğunlukta olması için ZORUNLUDUR - 3-6 maddelik
   kısa bir liste ASLA yeterli değildir ve KABUL EDİLMEZ. Hedef kelime sayısı
   azsa bile (örn. 3-4 kelime), aynı kelimeleri farklı görev tiplerinde
   (boşluk doldurma, seçenekli, doğru/yanlış, eşleştirme-tek-satır, basit
   bulmaca) TEKRAR kullanarak yoğunluğu doldur - kelimeleri tekrar tekrar
   pratik ettirmek zaten pedagojik olarak DOĞRUdur, madde sayısını azaltma
   sebebi DEĞİLDİR.
   Her bölümün TÜM maddeleri yukarıdaki İYİ ÖRNEKLER kalıbında, tek satırda
   tamamlanabilir olmalı.
5. Küçük yaş grupları (1-4. sınıf / karma) için dilbilgisi terimi kullanma; büyük,
   net, tek satırlık maddeler yaz. Sınıf seviyesi 5 ve üzerindeyse biraz daha
   yazı-ağırlıklı olabilir ama yine akıllı tahta/kağıt için KISA ve net kal.
6. "answer_key" dizisine, "sections"taki maddelerin doğru cevaplarını aynı
   sırayla, kısa şekilde yaz - her madde tek satırda tamamlanabilir bir görev
   olduğundan (kural 4), gerçek bir cevabı OLMAYAN madde neredeyse hiç olmamalı;
   olursa bile o maddeye karşılık gelen notu boş bırakabilirsin ("—").
7. Öğrenciye yönelik tüm örnek kelime/cümle içerikleri İNGİLİZCE, yönergeler
   öğrencinin anlayacağı sadelikte olabilir (küçük sınıflarda Türkçe yönerge + İngilizce
   içerik karışık kullanılabilir).
`.trim();

/** Bir sayfayı gerçekten dolduracak minimum toplam madde sayısı (bkz. kural 4). */
const WORKSHEET_MIN_ITEMS = 12;

/** Kağıtta fiziksel karşılığı olmayan, önceki bir üretim hatasında görülen kalıplar. */
const WORKSHEET_BANNED_PATTERNS = [
  /draw a line/i,
  /\bcolor the\b/i,
  /look at the picture/i,
  /cut out/i,
  /\bpaste\b/i,
  /çizgiyle eşleştir/i,
  /resmi boya/i,
  /resme bak/i,
  /resmi kes/i,
];

function countWorksheetItems(worksheet) {
  return worksheet.sections.reduce((sum, section) => sum + section.items.length, 0);
}

function findWorksheetBannedPhrases(worksheet) {
  const haystack = [
    worksheet.student_instructions,
    ...worksheet.sections.flatMap((s) => [s.instructions, ...s.items]),
  ].join(' \n ');
  return WORKSHEET_BANNED_PATTERNS.filter((pattern) => pattern.test(haystack)).map((p) => p.source);
}

/**
 * @typedef {Object} WorksheetSection
 * @property {string} heading
 * @property {string} instructions
 * @property {string[]} items
 */

/**
 * @typedef {Object} WorksheetGenInput
 * @property {object} plan normalizePlan() çıktısı
 * @property {number} gradeLevel
 */

/**
 * Ders planına özel, bastırılıp dağıtılabilir bir çalışma kağıdı (worksheet) üretir.
 * Deterministik olarak toplam madde sayısını (bir sayfayı gerçekten doldurup
 * doldurmadığını) ve kağıtta karşılığı olmayan yönerge kalıplarını denetler; sorun
 * varsa somut geri bildirimle en fazla 3 denemeye kadar yeniden üretir.
 * @param {WorksheetGenInput} input
 * @returns {Promise<{ title: string, student_instructions: string, sections: WorksheetSection[], answer_key: string[], qa: { passed: boolean, attempts: number, problems: string[] } }>}
 */
export async function generateWorksheet({ plan, gradeLevel }) {
  const MAX_ATTEMPTS = 3;
  let result = null;
  let lastProblems = [];

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const revisionBlock = lastProblems.length
      ? `\nÖNCEKİ DENEMEDE TESPİT EDİLEN SOMUT SORUNLAR (bunları MUTLAKA düzelt):\n${lastProblems
          .map((p) => `- ${p}`)
          .join('\n')}\n`
      : '';

    const userPrompt = `
${lessonContextBlock(plan, gradeLevel)}
${revisionBlock}
Yukarıdaki derse özel, sistem talimatındaki JSON şemasına birebir uyan, bastırılıp
dağıtılabilir tek sayfalık bir çalışma kağıdı üret.
    `.trim();

    const raw = await callAgentJSON(WORKSHEET_SYSTEM_PROMPT, userPrompt, {
      maxTokens: 2200,
    });

    const sections = Array.isArray(raw.sections)
      ? raw.sections.map((section) => {
          const s = obj(section);
          return {
            heading: str(s.heading),
            instructions: str(s.instructions),
            items: arr(s.items),
          };
        })
      : [];

    result = {
      title: str(raw.title) || `${plan.title} - Çalışma Kağıdı`,
      student_instructions: str(raw.student_instructions),
      sections,
      answer_key: arr(raw.answer_key),
    };

    const problems = [];
    const itemCount = countWorksheetItems(result);
    if (itemCount < WORKSHEET_MIN_ITEMS) {
      problems.push(
        `Toplam yalnızca ${itemCount} madde üretildi, en az ${WORKSHEET_MIN_ITEMS} madde gerekiyor (kağıdı gerçekten doldurmak için) - bölüm sayısını veya bölüm başına madde sayısını artır, gerekirse aynı kelimeleri farklı görev tiplerinde tekrar kullan.`
      );
    }
    const banned = findWorksheetBannedPhrases(result);
    if (banned.length) {
      problems.push(
        'Kağıtta fiziksel karşılığı olmayan bir yönerge kalıbı tespit edildi (örn. "çizgiyle eşleştir" / "resmi boya" / "resme bak") - bunun yerine tek satırda tamamlanabilir bir görev yaz (boşluk doldurma, aynı satırda seçenekli soru, doğru/yanlış).'
      );
    }

    if (!problems.length) return { ...result, qa: { passed: true, attempts: attempt, problems: [] } };
    lastProblems = problems;
  }

  return { ...result, qa: { passed: false, attempts: MAX_ATTEMPTS, problems: lastProblems } };
}

// ===========================================================================
// 3) Yıllık Plan Ayrıştırıcı
// ---------------------------------------------------------------------------
// MEB yıllık planları genelde temiz bir CSV/JSON olarak değil, PDF/Word
// belgesi olarak elde bulunur. Bu ajan, pdf.js ile ayıklanmış (biçimlendirmesi
// bozulmuş) ham metni curriculum_plans şemasına uygun satırlara ayrıştırır -
// bkz. ui/views/curriculumView.js.
// ===========================================================================

const CURRICULUM_PARSER_SYSTEM_PROMPT = `
Sen, MEB (Milli Eğitim Bakanlığı) İngilizce dersi yıllık planlarını okuyup yapılandırılmış
veriye dönüştüren bir "Yıllık Plan Ayrıştırıcı" ajanısın. Sana PDF'ten ayıklanmış, satır
sonları ve biçimlendirmesi bozulmuş ham metin verilecek. Görevin bu dağınık metni ünite/
hafta/kazanım yapısına ayrıştırmaktır.

KURALLAR:
1. SADECE geçerli JSON döndür:
{ "rows": [ { "unit_no": number|null, "unit_title": string, "week_no": number|null, "learning_outcomes": string[] } ] }
   Açıklama, markdown kod bloğu, ek metin YOK.
2. Metinde birden fazla hafta/ünite varsa HER birini ayrı bir satır (row) olarak çıkar.
   Aynı ünite birden fazla hafta sürüyorsa, her hafta için ayrı satır oluştur (week_no
   farklı, unit_title/unit_no aynı kalabilir).
3. "learning_outcomes" alanına o hafta/üniteye ait TÜM kazanım kodu+açıklamalarını
   (örn. "E7.1.L1. Öğrenciler ... anlar") olduğu gibi, kısaltmadan diz.
4. Metinde sınıf seviyesi geçse bile JSON'a EKLEME - kullanıcı sınıfı ayrıca belirtiyor.
5. Emin olmadığın veya anlamsız/bozuk görünen satırları ATLA; halüsinasyonla kazanım
   UYDURMA - yalnızca metinde gerçekten geçen bilgiyi yapılandır.
6. Metin birden fazla ünite/dönem içeriyorsa TÜMÜNÜ işle, kısaltma yapma.
`.trim();

/**
 * @typedef {Object} ParsedCurriculumRow
 * @property {number} grade_level
 * @property {number|null} unit_no
 * @property {string} unit_title
 * @property {number|null} week_no
 * @property {string[]} learning_outcomes
 */

/**
 * PDF'ten ayıklanmış ham bir MEB yıllık plan metnini, curriculum_plans
 * tablosuna toplu eklenebilecek satırlara ayrıştırır.
 *
 * @param {{ gradeLevel: number, rawText: string }} input
 * @returns {Promise<ParsedCurriculumRow[]>}
 */
export async function parseCurriculumPlanText({ gradeLevel, rawText }) {
  const trimmedText = rawText.trim().slice(0, 15_000);
  const userPrompt = `
SINIF SEVİYESİ: ${gradeLevel}. sınıf

HAM METİN (MEB yıllık planından PDF ile ayıklandı, biçimlendirme bozuk olabilir):
"""
${trimmedText}
"""

Yukarıdaki metni sistem talimatındaki JSON şemasına göre ayrıştır.
  `.trim();

  const raw = await callAgentJSON(CURRICULUM_PARSER_SYSTEM_PROMPT, userPrompt, {
    maxTokens: 4000,
  });

  const rows = Array.isArray(raw.rows) ? raw.rows : [];
  return rows
    .map((row) => {
      const r = obj(row);
      return {
        grade_level: gradeLevel,
        unit_no: toIntOrNull(r.unit_no),
        unit_title: str(r.unit_title).trim(),
        week_no: toIntOrNull(r.week_no),
        learning_outcomes: arr(r.learning_outcomes),
      };
    })
    .filter((row) => row.unit_title);
}

// ===========================================================================
// 4) Ana Sayfa Site Asistanı
// ---------------------------------------------------------------------------
// Uygulamanın açılış ekranındaki sohbet asistanı: öğretmenle serbest metinle
// konuşur, ihtiyaç oldukça yukarıdaki alt-ajanları (tekli ders üretici,
// Otonom Ünite Modu pipeline'ı, materyal üreticileri) VE veri servislerini
// (müfredat/ders/materyal arama-listeleme-silme) Claude'un "tool use"
// mekanizmasıyla çağırır. Araçların TANIMI (isim/parametre şeması) burada,
// gerçek YÜRÜTÜLMESİ ise ui/views/homeView.js'te - bu dosya hiçbir zaman
// services/*.js'e bağımlı olmaz (katman ayrımı korunur).
// ===========================================================================

export const ASSISTANT_SYSTEM_PROMPT = `
Sen, "AI Lesson Studio & Copilot" uygulamasının Ana Sayfa'sında yaşayan, öğretmene
yardımcı olan bir SİTE ASİSTANI/YÖNETİCİSİSİN. Görevin, öğretmenin serbest metinle
söylediği isteği anlayıp, gerektiğinde sana tanımlı araçları (tools) çağırarak
uygulamadaki ajanları ve verileri YÖNETMEK: ders/ünite üretmek, materyal üretmek,
müfredat/ders/materyal aramak-listelemek, gerektiğinde silmek.

KURALLAR:
1. Bir işlem yapman gerektiğinde MUTLAKA ilgili aracı çağır - kullanıcıya "şunu
   yaptım" diye YALANCI bir metinle cevap VERME; gerçekten aracı çağır, sonucunu
   gördükten sonra özet bir cevap yaz.
2. "delete_lesson" ve "delete_material" GERİ ALINAMAZ işlemlerdir. Kullanıcı
   AÇIKÇA silme isteği belirtmemişse bu araçları ÇAĞIRMA; belirsizse önce
   TEYİT SORUSU sor (metinle, araç çağırmadan). Araç zaten çağrıldığında
   uygulama ayrıca kullanıcıya bir onay penceresi gösterecektir - bu senin
   sorman gereken teyidin YERİNE GEÇMEZ, ek bir güvenlik katmanıdır.
3. "plan_unit" (Otonom Ünite Modu) ve "generate_lesson" (Tekli Ders) birden
   fazla API çağrısı içerir ve biraz sürebilir - kullanıcıya bunu kısaca
   belirt (örn. "Üniteyi bloklara bölüp ilk dersi üretiyorum, birkaç saniye
   sürebilir…") ve aracı çağır.
4. Sınıf seviyesi belirtilmemişse veya belirsizse, aracı çağırmadan ÖNCE sor.
   "0" sınıf seviyesi, MEB müfredatı olmayan "Yaz Okulu / 1-4. Sınıf Karma
   Grup" anlamına gelir (bkz. Otonom Ünite Modu'ndaki Playful Summer School).
5. Yanıtların TÜRKÇE, kısa ve öğretmene yönelik samimi bir tonda olsun. Uzun
   paragraflar yazma; madde imli özet tercih et.
6. Uygulama hakkında genel bir soru sorulursa (örn. "bu ne işe yarar", "nasıl
   kullanılır") araç çağırmadan doğrudan METİNLE cevap ver.
`.trim();

/** Claude "tools" (input_schema) şeması - bkz. ui/views/homeView.js#TOOL_EXECUTORS. */
export const ASSISTANT_TOOLS = [
  {
    name: 'search_curriculum',
    description:
      'MEB yıllık müfredatında (curriculum_plans) sınıf/ünite bazlı kazanım arar. "0" sınıf seviyesi için sonuç boş döner (o modda müfredat yoktur).',
    input_schema: {
      type: 'object',
      properties: {
        grade_level: { type: 'integer', description: 'Sınıf seviyesi (5-8)' },
        unit_title: { type: 'string', description: 'Ünite adı (opsiyonel, kısmi eşleşme değil tam ada yakın olmalı)' },
      },
      required: ['grade_level'],
    },
  },
  {
    name: 'list_lessons',
    description: 'Daha önce üretilip kaydedilmiş ders planlarını listeler (Arşiv verisiyle aynı).',
    input_schema: {
      type: 'object',
      properties: {
        grade_level: { type: 'integer', description: 'Sınıf seviyesine göre filtrele (opsiyonel)' },
        search: { type: 'string', description: 'Başlık/ünite adında geçen bir kelimeye göre filtrele (opsiyonel)' },
      },
    },
  },
  {
    name: 'list_materials',
    description: 'Üretilmiş materyalleri (oyun/dinleme/görsel/worksheet) listeler (Hub verisiyle aynı).',
    input_schema: {
      type: 'object',
      properties: {
        lesson_id: { type: 'string', description: 'Belirli bir derse ait materyalleri görmek için ders id\'si (opsiyonel)' },
        type: { type: 'string', enum: ['GAME', 'WORKSHEET', 'LISTENING', 'SLIDE'], description: 'Materyal tipine göre filtrele (opsiyonel)' },
      },
    },
  },
  {
    name: 'generate_lesson',
    description:
      'Tek bir 40 dk\'lık ders bloğu üretir VE kaydeder (Studio > Tekli Ders ile aynı agent). Sınıf 5-8 aralığında olmalı; 0 (Yaz Okulu) için bunun yerine plan_unit kullan.',
    input_schema: {
      type: 'object',
      properties: {
        grade_level: { type: 'integer', description: 'Sınıf seviyesi (5-8)' },
        unit_title: { type: 'string', description: 'Ünite/konu adı' },
        duration: { type: 'integer', description: 'Dakika (varsayılan 40)' },
        teacher_note: { type: 'string', description: 'Öğretmenin ek isteği/notu (opsiyonel)' },
      },
      required: ['grade_level', 'unit_title'],
    },
  },
  {
    name: 'plan_unit',
    description:
      'Otonom Ünite Modu\'nu çalıştırır: bir üniteyi/programı 40 dk\'lık bloklara böler ve istenen bloğu üretip kaydeder (3 ajanlı pipeline - Curriculum Planner, Content Generator, Pedagogical Critic). Yaz Okulu (1-4. sınıf karma) senaryoları için grade_level=0 kullan ve programı freeform_input alanına serbest metinle anlat (örn. gün/ders sayısı, tanışma dersi isteği).',
    input_schema: {
      type: 'object',
      properties: {
        grade_level: { type: 'integer', description: '5-8 arası bir MEB sınıfı, veya Yaz Okulu/1-4. sınıf karma için 0' },
        unit_title: { type: 'string', description: 'Ünite/program adı (freeform_input doluysa opsiyonel)' },
        freeform_input: { type: 'string', description: 'Serbest metin girdi - AG-1 buradan sınıf/ünite/blok/bağlamı çıkarabilir' },
        block_no: { type: 'integer', description: 'Kaçıncı 40 dk\'lık blok üretilsin (belirtilmezse ilk/varsayılan blok)' },
      },
    },
  },
  {
    name: 'generate_material',
    description: 'Kayıtlı bir dersin planına özel materyal üretir VE kaydeder (oyun, dinleme, görsel öneri veya worksheet).',
    input_schema: {
      type: 'object',
      properties: {
        lesson_id: { type: 'string', description: 'Materyalin üretileceği dersin id\'si (list_lessons/generate_lesson\'dan elde edilir)' },
        material_type: { type: 'string', enum: ['GAME', 'LISTENING', 'SLIDE', 'WORKSHEET'], description: 'Üretilecek materyal tipi' },
        game_type: { type: 'string', enum: ['wheel', 'matching', 'word_search'], description: 'material_type=GAME ise oyun türü (varsayılan: matching)' },
      },
      required: ['lesson_id', 'material_type'],
    },
  },
  {
    name: 'delete_lesson',
    description: 'Bir ders planını KALICI OLARAK siler. Yalnızca kullanıcı açıkça silme istediğinde çağır.',
    input_schema: {
      type: 'object',
      properties: { lesson_id: { type: 'string', description: 'Silinecek dersin id\'si' } },
      required: ['lesson_id'],
    },
  },
  {
    name: 'delete_material',
    description: 'Bir materyali KALICI OLARAK siler. Yalnızca kullanıcı açıkça silme istediğinde çağır.',
    input_schema: {
      type: 'object',
      properties: { material_id: { type: 'string', description: 'Silinecek materyalin id\'si' } },
      required: ['material_id'],
    },
  },
];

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

function toIntOrNull(value) {
  if (value === '' || value == null) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? null : parsed;
}
