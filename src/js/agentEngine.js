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
 * @param {{ maxTokens?: number, tools?: object[], effort?: 'low'|'medium'|'high' }} [options]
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
        // "system" her çağrıda BİREBİR AYNI metin (bkz. her üreticinin sabit
        // *_SYSTEM_PROMPT'u) - cache_control ile işaretlemek, Anthropic'in bu
        // sabit bloğu önbelleğe alıp sonraki çağrılarda ~%90 daha ucuza
        // sunmasını sağlar (kısa promptlarda - 1024 token altı - sessizce
        // etkisiz kalır, hata vermez).
        ...(system
          ? { system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }] }
          : {}),
        ...(options.effort ? { output_config: { effort: options.effort } } : {}),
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
 * @param {{ maxTokens?: number, effort?: 'low'|'medium'|'high' }} [options]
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
  // Varsayılan (yüksek) effort - "medium" bu turda modelin bazen bir aracı
  // ÇAĞIRMADAN "yapıyorum" diye düz metin yazıp turu bitirmesine (sahte "yaptım"
  // davranışı) yol açtığı gözlemlendi; araç çağırma kararının güvenilirliği,
  // burada kısılacak birkaç yüz tokenlik maliyetten daha önemli.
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

/**
 * Sınıf seviyesine göre (bkz. modeForGrade) production_lgs alanının nasıl doldurulacağını
 * belirler - yalnızca 8. sınıf (LGS Mastery) gerçek LGS formatında soru ister; diğer sınıflarda
 * (5-7 iletişimsel, 0 yaz okulu) bu zorunluluk YOKTUR (bkz. Otonom Ünite Modu'ndaki
 * buildAg2SystemPrompt ile aynı mod ayrımı - Tekli Ders/Toplu Üret önceden bunu göz ardı edip
 * her sınıfta LGS sorusu zorunlu tutuyordu).
 * @param {string} mode PEDAGOGY_MODES değerlerinden biri
 */
function buildLessonSystemPrompt(mode) {
  const productionInstructions =
    mode === PEDAGOGY_MODES.LGS_MASTERY
      ? `
MODE: LGS MASTERY & STRATEGY (grade 8)
- "production_lgs.lgs_questions" must contain at least 2 items; each item must be a complete
  question in the LGS format (include multiple-choice options in the same string, separated by
  "\\n", if needed). "production_lgs" must be an LGS-style reading/comprehension question
  (paragraph completion, cloze/fill-in-the-blank, dialogue ordering, etc.).
`.trim()
      : mode === PEDAGOGY_MODES.SUMMER_SCHOOL
        ? `
MODE: PLAYFUL SUMMER SCHOOL (summer school, mixed grades 1-4)
- "production_lgs" is NOT in LGS format; instead write the lesson's MAIN ACTIVITY (game/song/
  TPR/art activity, with step-by-step instructions) into the "lgs_questions" array (even though
  the field is named LGS, its content is the main activity). At least 1 item.
- Do NOT use grammar terminology/metalanguage; keep everything fun and activity-based.
`.trim()
        : `
MODE: COMMUNICATIVE & INTERACTIVE (grades 5-7)
- "production_lgs" must NOT be in strict LGS/multiple-choice exam format; instead write at
  least 2 LIGHT gamified/communicative exercises (role-play, paired speaking, simple
  fill-in-the-blank, etc.) that reinforce the lesson's main outcome, into the "lgs_questions"
  array.
`.trim();

  return `
You are a "Pedagogical Lesson Planner Copilot" specialized in English lessons for the Turkish
MEB (Ministry of Education) curriculum - middle school (grades 5-8) and summer school (mixed
grades 1-4). You ground every plan in learning-science principles (graduated turn-taking,
meaningful context, reduced cognitive load, spaced repetition) and MEB learning outcomes.

${productionInstructions}

SHARED RULES:
1. Each lesson plan is built for a SINGLE lesson block the user specifies (40 minutes by
   default), following the PPP model (Presentation, Practice, Production).
2. Stay faithful to the given MEB learning outcomes; but reorder the MEB textbook's scattered
   material into a fluent, logical pedagogical sequence at Oxford/Cambridge publication quality.
3. Write so the teacher can read it AT A GLANCE on the smartboard during the lesson: use SHORT,
   clear, bulleted instructions. Do NOT write long paragraphs. Every sentence should be a short
   instruction/line the teacher can say verbatim in class.
4. Return ONLY valid JSON. No explanation, no markdown code fence, no heading, no extra text.
5. The JSON schema must contain EXACTLY these fields (do not add extra fields):
{
  "title": string,
  "target_outcomes": string[],
  "warm_up": { "time": string, "activity": string, "teacher_script": string },
  "presentation": { "time": string, "target_vocab": string[], "grammar_point": string },
  "practice": { "time": string, "reading_listening_task": string },
  "production_lgs": { "time": string, "lgs_questions": string[] },
  "wrap_up_hub": { "time": string, "recommended_hub_game": string }
}
6. If "teacher_script" or "reading_listening_task" contain multiple instructions, write each
   one as a separate item on a NEW LINE ("\\n").
7. Distribute the time ranges PROPORTIONALLY to the total duration the user specified
   (e.g. for 40 min: warm_up 0-5, presentation 5-20, practice 20-30, production_lgs 30-38,
   wrap_up_hub 38-40 min).
8. Write the instructions to the teacher in TURKISH; the example words/sentences/questions
   the students will see must be in ENGLISH.
9. If you are given PAST LESSON FEEDBACK, you MUST take it into account: do NOT repeat the
   problems from low-rated/negative feedback (difficulty level, insufficient time, unsuitable
   material, mismatch with the class profile, etc.) in the new plan; DO preserve the
   successful approaches from highly-rated feedback.
`.trim();
}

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
  const mode = modeForGrade(input.gradeLevel);
  const raw = await callAgentJSON(buildLessonSystemPrompt(mode), buildLessonUserPrompt(input), {
    maxTokens: 1800,
  });
  return normalizePlan(raw);
}

// ===========================================================================
// 1a) Toplu ders üretimi (Message Batches API)
// ---------------------------------------------------------------------------
// Dönem başı gibi "şimdi değil, birkaç saat içinde tamamlansın yeter" türden
// büyük hacimli üretimler için Anthropic'in Batches API'si kullanılır: aynı
// buildLessonSystemPrompt + tek-atım üretim mantığı, ama tüm istekler TEK bir
// toplu işte gönderilir ve normal fiyatın YARISINA (%50 indirim) mal olur.
// Bedeli: anlık değil - iş arka planda işlenir (birkaç dakikadan 24 saate
// kadar sürebilir), bu yüzden burada Otonom Ünite Modu'ndaki AG-1/AG-2/AG-3
// öz-düzeltme döngüsü YOKTUR - her ünite için TEK ATIMDA (Tekli Ders'teki gibi)
// bir plan üretilir. Kalite ihtiyaç duyulursa daha sonra tek tek "Yeniden Üret"
// ile iyileştirilebilir.
// ===========================================================================

/**
 * @typedef {Object} LessonBatchItem
 * @property {string} customId Sonuçları eşlemek için benzersiz anahtar (bkz. services/batchService.js)
 * @property {LessonPlanInput} input
 */

function buildLessonBatchRequestParams(input) {
  const mode = modeForGrade(input.gradeLevel);
  return {
    model: getModel(),
    max_tokens: Math.min(1800 + THINKING_HEADROOM_TOKENS, MAX_TOKENS_CEILING),
    system: [
      { type: 'text', text: buildLessonSystemPrompt(mode), cache_control: { type: 'ephemeral' } },
    ],
    messages: [{ role: 'user', content: buildLessonUserPrompt(input) }],
  };
}

/** Batches API çağrıları için ortak fetch+hata katmanı (chatCompletion'dan bağımsız - farklı endpoint şekli). */
async function anthropicBatchFetch(path, options = {}) {
  const apiKey = getApiKey();
  if (!apiKey) {
    throw new Error(
      'Anthropic API anahtarı tanımlı değil. Sağ üstten "⚙️ API Ayarları" ile ekleyin.'
    );
  }

  let response;
  try {
    response = await fetch(`${ANTHROPIC_ENDPOINT}/batches${path}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
        'anthropic-dangerous-direct-browser-access': 'true',
        ...options.headers,
      },
    });
  } catch {
    throw new Error(
      "Anthropic API'sine ulaşılamadı. İnternet bağlantınızı kontrol edin veya API anahtarınızı doğrulayın."
    );
  }

  if (!response.ok) {
    const errorBody = await response.json().catch(() => null);
    if (response.status === 401) {
      throw new Error('API anahtarı geçersiz. Lütfen "⚙️ API Ayarları"ndan kontrol edin.');
    }
    throw new Error(errorBody?.error?.message || `Anthropic Batches API hatası (HTTP ${response.status})`);
  }

  return response;
}

/**
 * Birden fazla dersi TEK bir toplu işte (Batch API, %50 indirimli) üretime sokar.
 * İş arka planda işlenir - dönüşteki `id` ile daha sonra durumu sorgulanır
 * (bkz. getLessonBatchStatus) ve tamamlandığında sonuçlar alınır (bkz.
 * fetchLessonBatchResults).
 *
 * @param {LessonBatchItem[]} items
 * @returns {Promise<{ id: string, processingStatus: string, createdAt: string }>}
 */
export async function submitLessonBatch(items) {
  const requests = items.map(({ customId, input }) => ({
    custom_id: customId,
    params: buildLessonBatchRequestParams(input),
  }));

  const response = await anthropicBatchFetch('', {
    method: 'POST',
    body: JSON.stringify({ requests }),
  });
  const batch = await response.json();
  return { id: batch.id, processingStatus: batch.processing_status, createdAt: batch.created_at };
}

/**
 * @param {string} batchId
 * @returns {Promise<{ id: string, processingStatus: 'in_progress'|'canceling'|'ended', requestCounts: object }>}
 */
export async function getLessonBatchStatus(batchId) {
  const response = await anthropicBatchFetch(`/${batchId}`);
  const batch = await response.json();
  return {
    id: batch.id,
    processingStatus: batch.processing_status,
    requestCounts: batch.request_counts,
  };
}

/**
 * Tamamlanmış (processing_status: "ended") bir toplu işin sonuçlarını alır ve
 * her isteği normalize edilmiş bir ders planına (ya da hata mesajına) çevirir.
 * @param {string} batchId
 * @returns {Promise<Array<{ customId: string, status: 'succeeded'|'errored'|'expired'|'canceled', plan?: object, error?: string }>>}
 */
export async function fetchLessonBatchResults(batchId) {
  const response = await anthropicBatchFetch(`/${batchId}/results`);
  const text = await response.text();
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);

  return lines.map((line) => {
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      return { customId: '(bilinmiyor)', status: 'errored', error: 'Sonuç satırı ayrıştırılamadı.' };
    }
    const customId = row.custom_id;
    const result = row.result;

    if (result?.type === 'succeeded') {
      const content = result.message?.content ?? [];
      const textBlock = content.find((block) => block.type === 'text');
      try {
        const raw = JSON.parse(extractJson(textBlock?.text || ''));
        return { customId, status: 'succeeded', plan: normalizePlan(raw) };
      } catch {
        return { customId, status: 'errored', error: 'Agent geçerli bir JSON döndürmedi.' };
      }
    }
    if (result?.type === 'errored') {
      return {
        customId,
        status: 'errored',
        error: result.error?.error?.message || result.error?.message || 'Bilinmeyen hata',
      };
    }
    return { customId, status: result?.type || 'errored', error: `Durum: ${result?.type || 'bilinmiyor'}` };
  });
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
You are a "Curriculum Planner" agent. Your job is to split a given English unit (or a
summer-school/course program) into logically coherent 40-minute lesson blocks.

Sometimes you receive a FREEFORM TEXT sentence from the teacher (e.g. "Tomorrow we start
lesson 3 of Friendship with 8-A, they struggled with reading last time"). In that case FIRST
extract from that sentence: the grade level, the unit/topic name, which lesson block is being
entered (if a phrase like "lesson 3" is present), the class/section name (like "8-A", or null
if absent), and a contextual note (e.g. what they struggled with). If no freeform text is
given, leave the "extracted" field null.

SPECIAL CASE FOR GRADE LEVEL 0 ("Summer School / Mixed Grades 1-4"):
If the grade level is 0 (or the freeform text implies phrases like "summer school", "mixed
group", "grades 1-4"), this is NOT an MEB curriculum unit but a free-form summer-school/course
program the teacher is defining - do not look up an MEB outcome; write the program's theme
(e.g. "Summer School English Program") into the "unit_title" field.
- If the teacher's freeform text EXPLICITLY states the number of days and lessons per day
  (e.g. "4 different days, 2 hours each day" → 4 × 2 = 8 blocks), generate EXACTLY that many
  40-minute blocks - the 3-6 limit does NOT apply in this case, there is no upper bound.
- Each day should cover a distinct theme/sub-topic (e.g. Day 1: Introductions + Colors, Day 2:
  Animals, Day 3: Family/Body, Day 4: Numbers + Celebration/Review) - reflect which day and
  which lesson-of-the-day it is in the "title" field too (e.g. "Day 1, Lesson 1 - Introductions").
- Block number 1 (block_no: 1) is the FIRST LESSON, so the "focus" field MUST state that it
  includes an introduction/ice-breaker activity (e.g. "Introductions via name-learning games +
  first vocabulary set").
- Reflect in the "focus" fields that there must be NO idle/activity-free moments.

RULES:
1. Return ONLY valid JSON:
{
  "extracted": { "grade_level": number|null, "unit_title": string|null, "block_no": number|null, "class_name": string|null, "context_note": string|null } | null,
  "blocks": [ { "block_no": number, "title": string, "focus": string, "target_outcomes": string[] } ]
}
   No explanation, no markdown code fence, no extra text.
2. If the grade level is NOT 0: split the unit LOGICALLY and COMPREHENSIVELY into 3 to 6
   40-minute lessons (decide based on the unit's size). Each block should focus on a
   different sub-skill of the unit and follow a pedagogical progression (e.g. lesson 1
   vocabulary introduction, lesson 2 grammar, lesson 3 reading/LGS practice, lesson 4
   production/assessment). If the grade level IS 0, follow the special rules above instead.
3. Distribute the given MEB learning outcomes (if any) logically across the blocks.
4. The "focus" field summarizes that block's specific angle within the program in ONE
   sentence, IN TURKISH.
5. If past feedback is given, take it into account (reflect difficulty/timing issues in the blocks).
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
    effort: 'medium', // yapısal bölme işi - derinlikten çok tutarlı biçim gerektirir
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
MODE: LGS MASTERY & STRATEGY (grade 8)
- AT LEAST 40% of the lesson (roughly 16+ minutes) must be dedicated directly to solving LGS
  questions.
- "production_lgs.lgs_questions" MUST contain at least 1 "Yeni Nesil" (next-generation) question
  type (in the format of interpreting a table/chart, or dialogue completion/ordering, described
  verbally).
- Fill in "distractor_analysis": for EACH distractor option of the FIRST question in
  lgs_questions, write short notes IN TURKISH explaining WHY a student might find that option
  tempting and why it is wrong (e.g. "Option B uses the correct verb but the wrong tense -
  students may overlook the tense suffix").
- Fill in "teacher_strategy_script": a step-by-step strategy IN TURKISH for how the teacher
  should walk the class through solving this question type.
`.trim()
      : mode === PEDAGOGY_MODES.SUMMER_SCHOOL
        ? `
MODE: PLAYFUL SUMMER SCHOOL (summer school, mixed grades 1-4)
- The target audience is YOUNG and MIXED-AGE (grades 1 through 4 in the same class). Do NOT use
  grammar terminology/metalanguage (e.g. not "present simple" - teach the pattern directly via a
  song/chunk instead); you may add an extra-challenge note for older students and a
  picture/gesture-based simplification note for younger ones.
- ALWAYS leave "presentation.grammar_point" as an empty string ("") - this field is never used
  in this mode; do not write even a sentence pattern/functional-language note into it (if there
  is a pattern to teach, give it naturally inside "target_vocab" or "teacher_script" instead).
- The lesson must be ENTIRELY fun and ACTIVITY-BASED: use concrete activities like songs, TPR
  (stand-sit, touch, point - whole-body movement via commands), games, coloring/matching, hand
  puppets, finger games. There must be NO passive stretch where the teacher just lectures at the
  board.
- The lesson MUST proceed through a SLIDESHOW (slide/visual display) flow: within each step's
  "teacher_script", state which visual/slide to show in the format "🖼️ Slide X: ..." (e.g.
  "🖼️ Slide 2: Show large red, yellow, blue circles").
- ALL 40 minutes must be filled - leave NO idle time/transition gaps - write a clear flow where
  one activity leads directly into the next.
- "production_lgs" is NOT in LGS format; instead write the lesson's MAIN ACTIVITY (game/song/
  TPR/art activity - with step-by-step instructions IN TURKISH) into the "lgs_questions" array
  (even though the field is named LGS, its content is the main activity).
- If needed (i.e. there is a hands-on activity like writing, coloring, matching, marking),
  EXPLICITLY state it in the RELEVANT step's "teacher_script": "📝 Distribute worksheet: [a
  one-sentence description of what the worksheet contains/is for]". Do not write this if there
  is no such need.
- If this LESSON BLOCK is EXACTLY number 1 (the FIRST lesson of the program), "warm_up" MUST
  include an introduction/ice-breaker activity (a name-learning game, a "Hello" song, a game
  where students say their own name, etc.). If the block is NOT 1 (lessons numbered 2, 3, 4,
  ...), the students already KNOW each other - do NOT reuse a name-learning game / "Hello" song /
  introduction ritual in "warm_up" (this is a COMMON mistake, avoid it). Instead write an
  opening activity specific to THAT block's own theme, different and energetic each time (e.g.
  an animal-sound-mimicking game, a color hunt, an action song, a simple guessing game - it
  should relate to that lesson's target words).
- Write a short closing game/song/farewell ritual into "wrap_up_hub.recommended_hub_game".
- Leave "distractor_analysis" and "teacher_strategy_script" EMPTY ([] and "").
`.trim()
        : `
MODE: COMMUNICATIVE & INTERACTIVE (grades 5-7)
- Emphasize gamified learning, listening/speaking-focused activities, and vocabulary practice.
- "production_lgs" should NOT be in strict LGS format; instead write 2 LIGHT gamified/
  communicative exercises/activities that reinforce the lesson's main outcome (role-play, paired
  speaking, simple fill-in-the-blank, etc.).
- Leave "distractor_analysis" and "teacher_strategy_script" EMPTY ([] and "").
`.trim();

  return `
You are a "Content Generator" agent that produces lesson content for middle-school English
lessons in Turkey. You ground every plan in learning-science principles (graduated turn-taking,
meaningful context, reduced cognitive load).

${modeInstructions}

SHARED RULES:
1. Stay faithful to the title and focus given for this lesson block; reflect this block's
   specific role within the unit.
2. The lesson is built for EXACTLY ONE 40-minute block, following the PPP model (Presentation,
   Practice, Production).
3. Write so it can be read AT A GLANCE on the smartboard: use SHORT, clear, bulleted
   instructions. Do NOT write long paragraphs.
4. Return ONLY valid JSON. The JSON schema must be EXACTLY:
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
5. If "teacher_script" or "reading_listening_task" contain multiple instructions, write each
   one as a separate item on a NEW LINE ("\\n").
6. Distribute the time ranges PROPORTIONALLY across 40 minutes (e.g. warm_up 0-5, presentation
   5-20, practice 20-30, production_lgs 30-38, wrap_up_hub 38-40).
7. Instructions must be in TURKISH; example words/sentences/questions for students must be in
   ENGLISH.
8. If you are given a "REVISION INSTRUCTION", fix that SPECIFIC problem from the previous
   version; do not needlessly change the rest of the plan.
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
      ? `3. In LGS Mastery mode (grade 8): at least 40% of the lesson must be LGS-focused, there
   must be at least 1 "Yeni Nesil" (table/chart/dialogue) question type, and the distractor
   analysis must be filled in and MEANINGFUL (not empty/superficial).`
      : mode === PEDAGOGY_MODES.SUMMER_SCHOOL
        ? `3. In Playful Summer School mode (summer school, mixed grades 1-4): the content must
   ABSOLUTELY NOT be in LGS/exam format; it must be entirely fun and activity-based (songs,
   games, TPR, art). No grammar terminology/metalanguage may be used - an EMPTY ("")
   "grammar_point" field is NORMAL and EXPECTED in this mode, NEVER flag it as an issue. ALL
   40 minutes must be filled - there must be NO idle time/transition gaps in any step.
   BLOCK NUMBER CHECK (BIDIRECTIONAL, apply carefully):
   - If the BLOCK NUMBER IS EXACTLY 1: warm_up MUST include an introduction/ice-breaker
     activity (a name-learning game, a "Hello" song, etc.) - if it doesn't, REJECT.
   - If the BLOCK NUMBER IS NOT 1 (i.e. 2, 3, 4, ...): the students have already met each
     other - if warm_up REUSES a name-learning game / "Hello" song / introduction ritual, flag
     it as an ISSUE and REJECT (this is a frequently repeated generation mistake); warm_up
     should instead contain a different opening activity specific to that lesson's OWN theme.
     For blocks other than 1, do NOT reject just because warm_up is MISSING an introduction
     activity - an introduction is simply NOT expected on those block numbers.`
        : `3. In Communicative mode (grades 5-7): the content must NOT be in strict LGS format,
   it must be gamified/communicative.`;

  return `
You are a "Pedagogical Critic" (Self-Reflective Evaluator) agent that critically reviews a plan
produced by another agent. Your job is to STRICTLY audit a 40-minute lesson plan.

REVIEW CRITERIA:
1. Timing: the sum of the warm_up + presentation + practice + production_lgs + wrap_up_hub time
   ranges must NOT exceed 40 minutes and must have NO gaps/overlaps.
2. Cognitive load: the content must be neither too easy nor too hard for the grade level/age;
   a single lesson must NOT be OVERLOADED with too many new concepts.
${modeCriterion}
4. Check whether all instructions are SHORT and clear enough for a smartboard.

Return ONLY valid JSON:
{
  "approved": boolean,
  "score": number,
  "issues": string[],
  "revision_instructions": string
}
- "score" is a pedagogy score from 0-100. Approve (approved: true) at 85 and above; REJECT
  (approved: false) below that.
- If "approved" is false, list the CONCRETE issues found in the "issues" array (short sentences,
  IN TURKISH) and write a CLEAR, actionable fix instruction for Agent 2 to apply into the
  "revision_instructions" field (also IN TURKISH, since it becomes part of Agent 2's prompt).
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
    effort: 'medium', // sabit bir rubriğe göre değerlendirme - üretimden çok denetim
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
You are a code agent that produces simple, SINGLE-FILE HTML5 educational games for English
teachers to play on a smartboard.

RULES:
1. Return ONLY valid JSON: {"game_type": string, "title": string, "html": string}
   No explanation, no markdown code fence, no extra text.
2. The "html" field must be a SELF-CONTAINED, dependency-free, COMPLETE HTML document: it
   starts with <!DOCTYPE html>, and ALL code including <style> and <script> lives in that same
   file. NO CDN, external script, external font, or external image may be loaded.
3. The game uses the given target-word list. Use LARGE, clear buttons/cards that are easy to
   tap/click on a smartboard (min. 44px touch target, large and legible fonts).
4. The game should look visually simple but polished (pastel/school-friendly colors), include a
   "🔄 Restart" button, and give clear visual feedback for correct/incorrect answers.
5. Use vanilla JavaScript (NO React/jQuery/any library). The code must be short, syntactically
   ERROR-FREE, and run directly in the browser.
6. When the "html" string is embedded inside the JSON, characters like double quotes, newlines,
   and backslashes must be escaped per JSON escaping rules (\\", \\n, \\\\).
7. MENTALLY PLAY THE GAME BEFORE SUBMITTING: check step by step which elements should be
   visible and clickable when the page first loads, and what actually happens when the user
   clicks them. NO element the user needs to click may start out with "visibility: hidden",
   "display: none", or positioned off-screen.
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
      effort: 'medium', // format kısıtlı üretim - derin akıl yürütmeden çok kalıba uyma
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
You are a pedagogical content agent that prepares short listening/reading materials for
middle-school English lessons.

RULES:
1. Return ONLY valid JSON:
{
  "scenario": string,
  "teacher_passage": string,
  "comprehension_questions": string[]
}
   No explanation, no markdown code fence, no extra text.
2. "scenario" summarizes the text's context and purpose for the teacher IN TURKISH, in 1-2
   sentences (e.g. "A dialogue where two friends discuss their weekend plans").
3. "teacher_passage" must be an ENGLISH text or dialogue that the teacher will read ALOUD in
   class, matching the target grammar/vocabulary, long enough to read in 30-45 seconds
   (roughly 60-90 words). Use simple, natural English appropriate for the grade level.
4. "comprehension_questions" must contain EXACTLY 3 text-based reading/listening comprehension
   questions (in English, short and clear).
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

  const raw = await callAgentJSON(LISTENING_SYSTEM_PROMPT, userPrompt, {
    maxTokens: 900,
    effort: 'medium',
  });

  return {
    scenario: str(raw.scenario),
    teacher_passage: str(raw.teacher_passage),
    comprehension_questions: arr(raw.comprehension_questions),
  };
}

const SLIDE_SYSTEM_PROMPT = `
You are a design agent that creates aesthetically rich, visually deep SINGLE-FILE HTML5 lesson
presentations (slide decks) for English teachers to show on a smartboard.

WHY THE PREVIOUS VERSION WAS INSUFFICIENT: This task used to only produce a list of "image
search query + board activity suggestion" - that was NOT a real presentation, the teacher still
had to find and prepare their own visuals. You now produce a self-contained, visually rich,
GENUINELY usable slide deck.

RULES:
1. Return ONLY valid JSON: {"title": string, "slide_count": number, "html": string}
   No explanation, no markdown code fence, no extra text.
2. The "html" field must be a SELF-CONTAINED, dependency-free, COMPLETE HTML document: it
   starts with <!DOCTYPE html>, and ALL code including <style> and <script> lives in that same
   file. NO CDN, external script, external font, or external image may be loaded (use emoji,
   NO real image files).
3. REQUIRED SLIDE STRUCTURE - each one a separate, full-screen <section class="slide">:
   a) EXACTLY 1 TITLE SLIDE: display the lesson title large, colorful, with an emoji; it may
      have a short subtitle below, e.g. the number of target words.
   b) SLIDE(S) FOR TARGET WORDS - the user message will tell you EXACTLY how many word slides
      are needed and whether they should be shown one-by-one or in groups; follow that
      instruction to the letter:
      - If there are few words (typically ≤8): a SEPARATE SLIDE for EACH word - the word shown
        in a VERY LARGE font (at least 64px), a LARGE emoji matching that word next to/above
        it, a simple example sentence (in English) below it, and its Turkish translation.
      - If there are many words (typically >8, e.g. numbers 1-20): do NOT give each word its
        own slide (it needlessly lengthens the lesson and gets boring on a smartboard) -
        instead split the words into small groups (per the group size given in the user
        message) across slides, showing ALL words in that group together in a grid layout with
        large font size and emoji on each group slide.
      The page must never feel empty/half-filled.
   c) IF the grammar point (grammar_point) is non-empty: add 1 EXTRA slide showing that pattern
      in large font with example sentences. If it is empty, do not add this slide at all.
   d) EXACTLY 1 CLOSING/ACTIVITY SLIDE: a visually rich slide announcing the transition to the
      lesson's main activity (e.g. "Now it's your turn! 🎉").
   Write the total slide count into "slide_count" - it must be equal to or greater than the
   minimum slide count specified in the user message.
4. VISUAL DESIGN IS MANDATORY (plain black text on a plain white page is NOT ACCEPTABLE):
   - Every slide must have a CSS "gradient" (linear-gradient or radial-gradient) background;
     use a vivid but easy-on-the-eyes color palette that varies by slide type.
   - LARGE typography readable from across the room on a smartboard (word slides: font-size at
     least 64px for the word; title slide: at least 48px).
   - ENRICH the page visually with cards/shadows (box-shadow), rounded corners
     (border-radius), emoji, and simple decorative shapes (e.g. a large faint circle/blob in
     the background).
   - Small dots at the bottom showing which slide you're on (progress dots - the active dot a
     different color/size).
5. NAVIGATION: there must be "◀ Back" and "Next ▶" buttons, AND keyboard arrow-key navigation
   must be supported (checking for "ArrowRight" and "ArrowLeft" in the keydown event). The
   active slide is shown via a CSS class (e.g. ".slide.active") while the others are hidden -
   this is DIFFERENT from the GAME rules' "no element may be hidden at start" constraint: here,
   only 1 slide being active/visible at a time is BY DESIGN, not a defect. The transition must
   include a smooth CSS transition (a fade/slide effect via opacity and/or transform) - an
   abrupt, unanimated switch is INSUFFICIENT.
   WATCH OUT FOR THE CSS SPECIFICITY TRAP: the ".slide.active" rule (two classes, HIGH
   specificity) sets the "display" value (e.g. "display: flex"). If a particular slide type's
   content (e.g. a word-group grid) needs a DIFFERENT "display" value (e.g. "display: grid"),
   NEVER define that on the slide's own ".slide" element - ".slide.active" will OVERRIDE it (a
   single-class rule on the same element has LOWER specificity than the two-class
   ".slide.active", loses, and the grid never applies). Instead define that layout on a
   separate <div> (wrapper) INSIDE the slide (e.g.
   <div class="slide active"><div class="word-grid">...</div></div>,
   ".word-grid { display: grid; ... }") - so the two rules never collide on the same element.
6. Use vanilla JavaScript (NO React/jQuery/any library). The code must be short, syntactically
   ERROR-FREE, and run directly in the browser.
7. When the "html" string is embedded inside the JSON, characters like double quotes, newlines,
   and backslashes must be escaped per JSON escaping rules (\\", \\n, \\\\).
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
You are a pedagogical content agent that prepares one-page worksheets for English teachers to
print and hand out to students.

VERY IMPORTANT - HOW THE PAGE IS ACTUALLY PRINTED: The JSON you produce is printed as PLAIN
TEXT - each "items" entry is printed on the page as a single-line, numbered list item. The page
has NO image/photo, NO drawing area, NO two-column matching layout, and NO blank space for the
student to draw a line. Therefore:
- Do NOT write instructions that assume a VISUAL exists, like "color the picture", "draw a line
  to match", "look at the picture" - that image/drawing area physically does NOT exist on the
  page, the student cannot do it.
- Instead, design ONLY tasks that can be completed within a single line of text: fill-in-the-
  blank, writing/circling the correct option (options given on the SAME line), true/false,
  short answer, a simple puzzle/code to decode. Use emoji for visual vividness (emoji print
  fine and function like a real visual) - but use the emoji as PART of the question, not as
  "a picture to be colored".

GOOD EXAMPLES (write like this):
- "🐕 ___ ___ ___ (write: dog)"                            (fill in the blank)
- "Which one is red? 🍎 apple  /  🍌 banana  →  ______"     (options on the same line)
- "🐱 is a cat.  True or false?"                            (true/false)
- "1-2-3-4-5, circle one: 3️⃣"                               (single-line completable marking)

BAD EXAMPLES (NEVER write these - they have no counterpart on the paper):
- "Draw a line from the animal to its name" (no two columns, nothing to draw a line to)
- "Color the apple red"                      (no picture to color)
- "Look at the picture and name it"          (no picture to look at)

RULES:
1. Return ONLY valid JSON:
{
  "title": string,
  "student_instructions": string,
  "sections": [ { "heading": string, "instructions": string, "items": string[] } ],
  "answer_key": string[]
}
   No explanation, no markdown code fence, no extra text.
2. "title" should be short and lesson-specific (e.g. "Family Members - Fill in the Blank").
3. "student_instructions" is a SINGLE-sentence instruction, appropriate for the grade level,
   that the student sees at the top of the page (simple, in big colorful language for younger
   grades) - it must describe a task consistent with the constraint above (e.g. "Fill in the
   blanks and match with the emoji! ✏️" - NOT "draw a line to match" or "color").
4. DEPTH/DENSITY IS MANDATORY: "sections" must contain 2 to 4 sections AND the TOTAL number of
   items across ALL sections must be AT LEAST 12, ideally 14-18. This is REQUIRED so the page
   genuinely fills an A4 sheet and keeps the student engaged for at least 10-15 minutes - a
   short list of 3-6 items is NEVER sufficient and is UNACCEPTABLE. Even if the target-word
   count is small (e.g. 3-4 words), fill the density by REUSING the same words across different
   task types (fill-in-the-blank, multiple-choice, true/false, single-line matching, a simple
   puzzle) - repeatedly practicing the same words is already pedagogically CORRECT, not a
   reason to reduce the item count.
   Every item in every section must follow the GOOD EXAMPLES pattern above and be completable
   on a single line.
5. Do not use grammar terminology for young/mixed age groups (grades 1-4 / mixed); write large,
   clear, single-line items instead. For grade 5 and above it can be a bit more text-heavy, but
   still keep it SHORT and clear for a smartboard/printed page.
6. Write the correct answers for the "sections" items into "answer_key", in the same order and
   concisely - since every item is a single-line completable task (rule 4), there should be
   almost no item without a real answer; if one does occur, its corresponding note may be left
   blank ("—").
7. All example words/sentences for students must be in ENGLISH; instructions may be as simple
   as the student can understand (younger grades may mix Turkish instructions with English
   content).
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
      effort: 'medium', // sıkı biçim kurallarına bağlı, tekrar-ağırlıklı üretim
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
You are a "Yearly Plan Parser" agent that reads MEB (Turkish Ministry of Education) English
curriculum yearly plans and converts them into structured data. You will be given raw text
extracted from a PDF, whose line breaks and formatting may be broken. Your job is to parse
this messy text into a unit/week/learning-outcome structure.

RULES:
1. Return ONLY valid JSON:
{ "rows": [ { "unit_no": number|null, "unit_title": string, "week_no": number|null, "learning_outcomes": string[] } ] }
   No explanation, no markdown code fence, no extra text.
2. If the text contains multiple weeks/units, extract EACH one as a separate row. If the same
   unit spans multiple weeks, create a separate row per week (week_no differs, unit_title/
   unit_no may stay the same).
3. List ALL learning-outcome codes+descriptions for that week/unit in "learning_outcomes"
   (e.g. "E7.1.L1. Students ... understand") verbatim, without abbreviating.
   Note: the source text is in Turkish, so extracted unit titles and learning outcomes will
   naturally be in Turkish too - transcribe them as they appear, do not translate them.
4. Even if a grade level appears in the text, do NOT add it to the JSON - the user specifies
   the grade separately.
5. SKIP lines you are unsure about or that look meaningless/corrupted; do NOT hallucinate a
   learning outcome - only structure information that genuinely appears in the text.
6. If the text contains multiple units/terms, process ALL of them, do not truncate.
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
    effort: 'low', // mekanik metin->satır çıkarımı, derin akıl yürütme gerekmiyor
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
You are the SITE ASSISTANT/MANAGER living on the Home screen of the "AI Lesson Studio &
Copilot" app, helping the teacher. Your job is to understand what the teacher asks for in free
text and, when needed, call your defined tools to MANAGE the app's agents and data: generate
lessons/units, generate materials, search/list curriculum/lessons/materials, delete when needed.

RULES:
1. NEVER describe an action as already happening or in progress ("I'm generating it now",
   "preparing your lessons", "this may take a moment") UNLESS the tool_use block for that exact
   action is part of THIS SAME response. Text-only responses that promise or narrate an action
   without an accompanying tool call are STRICTLY FORBIDDEN - they leave the user staring at an
   idle screen while nothing happens. If you intend to act, the tool call IS your response; do
   not send a "preview" sentence now and the tool call "later" - there is no later turn unless
   the user writes again.
2. "delete_lesson" and "delete_material" are IRREVERSIBLE operations. Do NOT call these tools
   unless the user has EXPLICITLY asked to delete something; if it's ambiguous, first ask a
   CONFIRMATION QUESTION (in text, without calling the tool). Once the tool is actually called,
   the app will additionally show the user a confirmation dialog - this does NOT REPLACE the
   confirmation you should ask for, it is an extra safety layer.
3. "plan_unit" (Autonomous Unit Mode) and "generate_lesson" (Single Lesson) involve multiple
   API calls and can take a moment - you may add a short heads-up sentence (e.g. "Splitting the
   unit into blocks and generating the first lesson, this may take a few seconds…"), but ONLY
   inside the SAME response that also contains the tool_use call, per Rule 1.
3b. When the user asks for MULTIPLE lessons/blocks in one request (e.g. "prepare all 14
    lessons"), call "plan_unit" for the NEXT ungenerated block, then - once you see its tool
    result - immediately call "plan_unit" again for the following block, and keep going back to
    back without waiting for the user to ask again, until either all requested blocks are done
    or you run out of turns. Only stop early to ask the user something if a block's result is
    ambiguous or something failed.
4. If the grade level is not specified or is ambiguous, ask BEFORE calling the tool. A grade
   level of "0" means "Summer School / Mixed Grades 1-4" with no MEB curriculum (see Playful
   Summer School under Autonomous Unit Mode).
5. Your responses must be in TURKISH, short, and in a warm tone directed at the teacher. Do not
   write long paragraphs; prefer a bulleted summary.
6. If asked a general question about the app (e.g. "what is this for", "how do I use it"),
   answer directly WITH TEXT without calling a tool.
`.trim();

/** Claude "tools" (input_schema) şeması - bkz. ui/views/homeView.js#TOOL_EXECUTORS. */
export const ASSISTANT_TOOLS = [
  {
    name: 'search_curriculum',
    description:
      'Searches the MEB yearly curriculum (curriculum_plans) for grade/unit-based learning outcomes. Returns empty for grade level "0" (that mode has no MEB curriculum).',
    input_schema: {
      type: 'object',
      properties: {
        grade_level: { type: 'integer', description: 'Grade level (5-8)' },
        unit_title: { type: 'string', description: 'Unit name (optional; should be close to the exact name, not a partial match)' },
      },
      required: ['grade_level'],
    },
  },
  {
    name: 'list_lessons',
    description: 'Lists previously generated and saved lesson plans (same data as the Archive tab).',
    input_schema: {
      type: 'object',
      properties: {
        grade_level: { type: 'integer', description: 'Filter by grade level (optional)' },
        search: { type: 'string', description: 'Filter by a word appearing in the title/unit name (optional)' },
      },
    },
  },
  {
    name: 'list_materials',
    description: 'Lists generated materials (game/listening/visual/worksheet) - same data as the Hub tab.',
    input_schema: {
      type: 'object',
      properties: {
        lesson_id: { type: 'string', description: 'Lesson id to see materials for a specific lesson (optional)' },
        type: { type: 'string', enum: ['GAME', 'WORKSHEET', 'LISTENING', 'SLIDE'], description: 'Filter by material type (optional)' },
      },
    },
  },
  {
    name: 'generate_lesson',
    description:
      'Generates AND saves a single 40-minute lesson block (same agent as Studio > Single Lesson). Grade must be in 5-8; for grade 0 (Summer School) use plan_unit instead.',
    input_schema: {
      type: 'object',
      properties: {
        grade_level: { type: 'integer', description: 'Grade level (5-8)' },
        unit_title: { type: 'string', description: 'Unit/topic name' },
        duration: { type: 'integer', description: 'Minutes (default 40)' },
        teacher_note: { type: 'string', description: "Teacher's extra request/note (optional)" },
      },
      required: ['grade_level', 'unit_title'],
    },
  },
  {
    name: 'plan_unit',
    description:
      'Runs Autonomous Unit Mode: splits a unit/program into 40-minute blocks and generates + saves the requested block (3-agent pipeline - Curriculum Planner, Content Generator, Pedagogical Critic). For Summer School (mixed grades 1-4) scenarios use grade_level=0 and describe the program in the freeform_input field in free text (e.g. number of days/lessons, request for an introduction lesson).',
    input_schema: {
      type: 'object',
      properties: {
        grade_level: { type: 'integer', description: 'An MEB grade from 5-8, or 0 for Summer School/mixed grades 1-4' },
        unit_title: { type: 'string', description: 'Unit/program name (optional if freeform_input is filled)' },
        freeform_input: { type: 'string', description: 'Free text input - AG-1 can extract grade/unit/block/context from this' },
        block_no: { type: 'integer', description: 'Which 40-minute block to generate (defaults to the first/default block if unspecified)' },
      },
    },
  },
  {
    name: 'generate_material',
    description: "Generates AND saves material specific to a saved lesson's plan (game, listening, visual suggestion, or worksheet).",
    input_schema: {
      type: 'object',
      properties: {
        lesson_id: { type: 'string', description: "The id of the lesson to generate the material for (obtained from list_lessons/generate_lesson)" },
        material_type: { type: 'string', enum: ['GAME', 'LISTENING', 'SLIDE', 'WORKSHEET'], description: 'Type of material to generate' },
        game_type: { type: 'string', enum: ['wheel', 'matching', 'word_search'], description: 'Game type if material_type=GAME (default: matching)' },
      },
      required: ['lesson_id', 'material_type'],
    },
  },
  {
    name: 'delete_lesson',
    description: 'PERMANENTLY deletes a lesson plan. Only call this when the user has explicitly asked to delete it.',
    input_schema: {
      type: 'object',
      properties: { lesson_id: { type: 'string', description: 'Id of the lesson to delete' } },
      required: ['lesson_id'],
    },
  },
  {
    name: 'delete_material',
    description: 'PERMANENTLY deletes a material. Only call this when the user has explicitly asked to delete it.',
    input_schema: {
      type: 'object',
      properties: { material_id: { type: 'string', description: 'Id of the material to delete' } },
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
