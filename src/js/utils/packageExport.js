/**
 * packageExport.js - ders planı + materyalleri, öğretmenin sabah çıktı alıp
 * doğrudan derse girebileceği, kendi kendine yeten dosyalara dönüştürür ve
 * bunları tek bir .zip paketi olarak indirir.
 * ---------------------------------------------------------------------------
 * NEDEN .zip, .rar DEĞİL: .rar kapalı kaynaklı bir formattır - tarayıcıda
 * (veya Node'da bağımlılıksız) yazan özgür/ücretsiz bir kütüphane yoktur.
 * .zip ise açık bir standarttır, Windows/Mac/iOS/Android hepsinde ek bir
 * uygulama kurmadan doğrudan açılır - aynı amacı (tek dosyada toplu indirme)
 * eksiksiz karşılar.
 *
 * Her materyal tipi, çift tıklanınca tarayıcıda doğrudan açılan bağımsız bir
 * .html dosyasına dönüşür (GAME/SLIDE zaten böyle üretiliyor - bkz.
 * agentEngine.js; WORKSHEET/LISTENING için burada bir yazdırma şablonu var).
 */

import { esc } from '../ui/dom.js';
import { slugify } from './download.js';

/** @param {object} plan normalizePlan() çıktısı */
function planStepsHTML(plan) {
  const steps = [
    { icon: '🔥', label: 'Warm-Up', time: plan.warm_up?.time, body: [plan.warm_up?.activity, plan.warm_up?.teacher_script] },
    { icon: '🎯', label: 'Presentation', time: plan.presentation?.time, body: [
      plan.presentation?.target_vocab?.length ? `Hedef kelimeler: ${plan.presentation.target_vocab.join(', ')}` : null,
      plan.presentation?.grammar_point || null,
    ] },
    { icon: '🎧', label: 'Practice', time: plan.practice?.time, body: [plan.practice?.reading_listening_task] },
    { icon: '📝', label: 'Ana Etkinlik / Production', time: plan.production_lgs?.time, body: plan.production_lgs?.lgs_questions || [] },
    { icon: '🎮', label: 'Wrap-Up', time: plan.wrap_up_hub?.time, body: [plan.wrap_up_hub?.recommended_hub_game] },
  ];

  return steps
    .map((step) => {
      const lines = step.body.filter(Boolean).flatMap((text) => String(text).split('\n')).filter(Boolean);
      if (!lines.length) return '';
      return `
    <div class="step">
      <div class="step__head"><span class="step__icon">${step.icon}</span><b>${esc(step.label)}</b>${
        step.time ? `<span class="step__time">${esc(step.time)} dk</span>` : ''
      }</div>
      <ul>${lines.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>
    </div>`;
    })
    .join('');
}

/**
 * Ders planını, akıllı tahtada veya kağıt üzerinde kullanılabilecek, tek
 * başına açılan bir HTML belgesine dönüştürür.
 * @param {object} lesson Supabase `lesson_plans` satırı (veya eşdeğer localStore kaydı)
 * @returns {{ filename: string, html: string }}
 */
export function lessonPlanPrintHTML(lesson) {
  const plan = lesson.presentation_flow || {};
  const metaLine = [
    lesson.grade_level != null ? `${lesson.grade_level}. sınıf` : '',
    lesson.unit_title || '',
    lesson.duration ? `${lesson.duration} dk` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const outcomes = Array.isArray(plan.target_outcomes) ? plan.target_outcomes : [];

  const html = `<!DOCTYPE html>
<html lang="tr"><head><meta charset="utf-8"><title>${esc(lesson.title || plan.title || 'Ders Planı')}</title>
<style>
  body { font-family: 'Trebuchet MS', 'Segoe UI', sans-serif; color: #1f2933; padding: 32px; max-width: 760px; margin: 0 auto; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  .meta { color: #6b7280; font-size: 12.5px; margin-bottom: 18px; }
  .outcomes { margin: 0 0 20px; padding-left: 20px; font-size: 13px; color: #374151; }
  .step { margin-bottom: 18px; padding: 14px 16px; border: 1px solid #e5e7eb; border-radius: 10px; page-break-inside: avoid; }
  .step__head { display: flex; align-items: center; gap: 8px; font-size: 14.5px; margin-bottom: 6px; }
  .step__icon { font-size: 16px; }
  .step__time { margin-left: auto; color: #6b7280; font-size: 12px; font-family: monospace; }
  .step ul { margin: 0; padding-left: 20px; font-size: 13.5px; line-height: 1.7; }
  footer { margin-top: 28px; padding-top: 12px; border-top: 1px solid #e5e7eb; color: #9ca3af; font-size: 11px; }
</style></head>
<body>
  <h1>${esc(lesson.title || plan.title || 'Ders Planı')}</h1>
  ${metaLine ? `<div class="meta">${esc(metaLine)}</div>` : ''}
  ${outcomes.length ? `<ul class="outcomes">${outcomes.map((o) => `<li>${esc(o)}</li>`).join('')}</ul>` : ''}
  ${planStepsHTML(plan)}
  <footer>AI Lesson Studio &amp; Copilot ile üretildi.</footer>
</body></html>`;

  return { filename: `ders-plani-${slugify(lesson.title || plan.title, 'ders')}.html`, html };
}

const LISTENING_TEMPLATE_STYLE = `
  body { font-family: 'Trebuchet MS', 'Segoe UI', sans-serif; color: #1f2933; padding: 32px; max-width: 700px; margin: 0 auto; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .scenario { color: #6b7280; font-size: 13px; margin-bottom: 18px; }
  blockquote { margin: 0 0 20px; padding: 16px 18px; border-left: 3px solid #7c5cff; background: #f5f3ff; border-radius: 8px; font-style: italic; line-height: 1.7; }
  ol { padding-left: 20px; font-size: 13.5px; line-height: 1.8; }
`;

/**
 * Bir materyal kaydını, çift tıklanınca doğrudan tarayıcıda açılan bağımsız
 * bir dosyaya dönüştürür. GAME/SLIDE zaten kendi kendine yeten bir HTML
 * belgesi olduğundan doğrudan geçirilir; WORKSHEET/LISTENING için burada
 * basit bir yazdırma şablonu üretilir.
 * @param {{ id: string, type: string, content: object }} material
 * @returns {{ filename: string, html: string }|null} içerik eksikse null
 */
export function materialFileFor(material) {
  const content = material.content || {};
  const slug = slugify(content.title || material.type, material.type?.toLowerCase() || 'materyal');

  if (material.type === 'GAME' && content.html) {
    return { filename: `oyun-${slug}.html`, html: content.html };
  }

  if (material.type === 'SLIDE' && content.html) {
    return { filename: `sunum-${slug}.html`, html: content.html };
  }

  if (material.type === 'WORKSHEET' && Array.isArray(content.sections)) {
    const html = `<!DOCTYPE html>
<html lang="tr"><head><meta charset="utf-8"><title>${esc(content.title || 'Çalışma Kağıdı')}</title>
<style>
  body { font-family: 'Trebuchet MS', 'Segoe UI', sans-serif; color: #1f2933; padding: 28px; }
  h1 { font-size: 21px; margin: 0 0 4px; }
  .name-line { font-size: 13px; margin: 16px 0 20px; }
  .name-line span { display: inline-block; min-width: 160px; border-bottom: 1px solid #9ca3af; margin: 0 18px 0 6px; }
  .hint { font-size: 13px; margin-bottom: 16px; }
  .section { margin-bottom: 22px; page-break-inside: avoid; }
  .section h2 { font-size: 15px; border-bottom: 2px solid #1f2933; padding-bottom: 4px; margin-bottom: 8px; }
  .section p { font-size: 12px; color: #4b5563; margin: 0 0 6px; }
  .section ol { margin: 0; padding-left: 20px; font-size: 13px; line-height: 1.9; }
  .answers { margin-top: 24px; padding-top: 14px; border-top: 1px dashed #9ca3af; font-size: 12px; color: #4b5563; }
</style></head>
<body>
  <h1>${esc(content.title || 'Çalışma Kağıdı')}</h1>
  <div class="name-line">İsim: <span></span> Tarih: <span></span></div>
  ${content.student_instructions ? `<p class="hint">${esc(content.student_instructions)}</p>` : ''}
  ${content.sections
    .map(
      (section) => `
    <div class="section">
      <h2>${esc(section.heading || '')}</h2>
      ${section.instructions ? `<p>${esc(section.instructions)}</p>` : ''}
      <ol>${(section.items || []).map((item) => `<li>${esc(item)}</li>`).join('')}</ol>
    </div>`
    )
    .join('')}
  ${
    content.answer_key?.length
      ? `<div class="answers"><b>Cevap Anahtarı (öğretmen için):</b> ${content.answer_key.map(esc).join(' · ')}</div>`
      : ''
  }
</body></html>`;
    return { filename: `worksheet-${slug}.html`, html };
  }

  if (material.type === 'LISTENING' && content.teacher_passage) {
    const html = `<!DOCTYPE html>
<html lang="tr"><head><meta charset="utf-8"><title>Dinleme Materyali</title>
<style>${LISTENING_TEMPLATE_STYLE}</style></head>
<body>
  <h1>🎧 Dinleme Materyali</h1>
  ${content.scenario ? `<p class="scenario">${esc(content.scenario)}</p>` : ''}
  <blockquote>${esc(content.teacher_passage)}</blockquote>
  ${
    content.comprehension_questions?.length
      ? `<ol>${content.comprehension_questions.map((q) => `<li>${esc(q)}</li>`).join('')}</ol>`
      : ''
  }
</body></html>`;
    return { filename: `dinleme-${slug}.html`, html };
  }

  return null;
}

/**
 * Bir dersin planını + o derse bağlı tüm materyalleri, JSZip'in beklediği
 * `{ path, content }` dosya listesine dönüştürür (henüz zip'lemez - bkz.
 * services/exportService.js#downloadLessonZip, birden çok dersi tek pakette
 * birleştirirken klasör öneki eklemek için ayrı tutulur).
 * @param {object} lesson
 * @param {{ id: string, type: string, content: object }[]} materials
 * @returns {{ path: string, content: string }[]}
 */
export function lessonFileSet(lesson, materials) {
  const files = [lessonPlanPrintHTML(lesson)];
  for (const material of materials) {
    const file = materialFileFor(material);
    if (file) files.push(file);
  }
  return files.map((f) => ({ path: f.filename, content: f.html }));
}
