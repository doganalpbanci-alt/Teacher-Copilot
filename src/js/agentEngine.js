/**
 * agentEngine.js
 * ---------------------------------------------------------------------------
 * Pedagojik Ders Planlayıcı Agent Engine.
 *
 * MİMARİ NOTU: Proje şu an GitHub Pages gibi sunucu içermeyen bir statik
 * ortamda yayınlandığından, OpenAI Chat Completions API'si doğrudan
 * istemciden (BYOK) çağrılır. Anahtar yalnızca kullanıcının kendi
 * tarayıcısında (localStorage, bkz. services/apiKeyStore.js) tutulur.
 * İleride bir backend/serverless katmana geçildiğinde, bu dosyadaki
 * `generateLessonPlan` fonksiyonu; anahtarı sunucu tarafında saklayan bir
 * proxy endpoint'ine istek atacak şekilde değiştirilebilir - çağıran kod
 * (studioView.js) hiç değişmeden kalır.
 */

import { getApiKey, getModel } from './services/apiKeyStore.js';

const OPENAI_ENDPOINT = 'https://api.openai.com/v1/chat/completions';
const REQUEST_TIMEOUT_MS = 60_000;

const SYSTEM_PROMPT = `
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
`.trim();

/**
 * @typedef {Object} LessonPlanInput
 * @property {number} gradeLevel
 * @property {string} unitTitle
 * @property {number} duration
 * @property {string} [teacherNote]
 * @property {string[]} [learningOutcomes]
 */

/**
 * Agent'tan yapılandırılmış (structured) bir ders planı üretir.
 * @param {LessonPlanInput} input
 * @returns {Promise<object>} normalize edilmiş ders planı (bkz. normalizePlan)
 */
export async function generateLessonPlan(input) {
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
        temperature: 0.6,
        max_tokens: 1800,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: buildUserPrompt(input) },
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

  let parsed;
  try {
    parsed = JSON.parse(extractJson(rawContent));
  } catch {
    throw new Error('Agent yanıtı geçerli bir JSON değil. Lütfen tekrar deneyin.');
  }

  return normalizePlan(parsed);
}

function buildUserPrompt({ gradeLevel, unitTitle, duration, teacherNote, learningOutcomes }) {
  const outcomesBlock = learningOutcomes?.length
    ? learningOutcomes.map((outcome) => `- ${outcome}`).join('\n')
    : '- (Bu ünite için müfredat tablosunda kayıtlı kazanım bulunamadı; konuya uygun, makul MEB tarzı kazanımlar öner.)';

  return `
SINIF SEVİYESİ: ${gradeLevel}. sınıf
ÜNİTE / KONU: ${unitTitle}
DERS BLOĞU SÜRESİ: ${duration} dakika

MEB KAZANIMLARI:
${outcomesBlock}

ÖĞRETMEN NOTU / EK İSTEM: ${teacherNote?.trim() || '(belirtilmedi)'}

Yukarıdaki bilgilere göre, sistem talimatındaki JSON şemasına birebir uyan TEK bir ders planı JSON'u üret.
  `.trim();
}

/** response_format=json_object garanti etse de, olası ```json çitlerine karşı savunma. */
function extractJson(raw) {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fenced ? fenced[1] : trimmed;
}

/** Model çıktısını render katmanının güvenle tüketebileceği sabit bir şekle indirger. */
function normalizePlan(raw) {
  const obj = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
  const arr = (value) =>
    Array.isArray(value) ? value.filter((item) => item != null).map(String) : value ? [String(value)] : [];
  const str = (value) => (value == null ? '' : String(value));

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
