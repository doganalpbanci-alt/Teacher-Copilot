/**
 * lessonCard.js
 * ---------------------------------------------------------------------------
 * Agent'ın ürettiği yapılandırılmış (structured) ders planını, akıllı tahta
 * dostu, zaman çizelgeli, ikonlu bir kart olarak render eder.
 */

import { esc } from './dom.js';

function steps(mode) {
  return [
    { key: 'warm_up', icon: '🔥', label: 'Warm-Up' },
    { key: 'presentation', icon: '🎯', label: 'Presentation' },
    { key: 'practice', icon: '🎧', label: 'Practice' },
    mode === 'summer_school'
      ? { key: 'production_lgs', icon: '🎨', label: 'Ana Etkinlik' }
      : { key: 'production_lgs', icon: '📝', label: 'Production (LGS)' },
    { key: 'wrap_up_hub', icon: '🎮', label: 'Wrap-Up & Hub' },
  ];
}

/**
 * Studio'daki üretim sonucu için: başlık/meta + zaman çizelgesi + kaydet/
 * dışa aktar/materyal üretici aksiyonlarının tamamını içeren tam kart.
 *
 * @param {object} plan normalizePlan() çıktısı (bkz. agentEngine.js)
 * @param {{ gradeLevel?: number, unitTitle?: string, duration?: number, mode?: string }} [meta]
 * @returns {string} HTML
 */
export function renderLessonCardHTML(plan, meta = {}) {
  return `
    <article class="lesson-output-card">
      <header class="card__head">
        <div>
          <h3 class="lesson-output-card__title">${esc(plan.title)}</h3>
          <div class="lesson-card__meta">
            ${meta.gradeLevel ? `<span class="pill pill--primary">${esc(meta.gradeLevel)}. sınıf</span>` : ''}
            ${meta.unitTitle ? `<span class="pill">${esc(meta.unitTitle)}</span>` : ''}
            ${meta.duration ? `<span class="pill">⏱️ ${esc(meta.duration)} dk</span>` : ''}
          </div>
        </div>
      </header>

      ${renderTimelineHTML(plan, meta.mode)}

      <div class="form-actions">
        <button class="btn btn--primary" type="button" id="btn-save-plan">💾 Supabase'e Kaydet</button>
        <button class="btn" type="button" id="btn-copy-plan">📋 JSON Kopyala</button>
        <button class="btn" type="button" id="btn-export-plan">⬇️ Dışa Aktar (JSON)</button>
      </div>

      <div class="field">
        <span class="field__label">🧪 Materyal Üret</span>
        <div class="form-actions">
          <button class="btn" type="button" id="btn-gen-game">🎮 HTML5 Oyun Kodu Üret</button>
          <button class="btn" type="button" id="btn-gen-listening">🎧 Listening Metni Üret</button>
          <button class="btn" type="button" id="btn-gen-visual">📺 Görsel &amp; Materyal Önerisi</button>
          <button class="btn" type="button" id="btn-gen-worksheet">📝 Worksheet Üret</button>
        </div>
      </div>
    </article>
  `;
}

/**
 * Yalnızca hedef kazanımlar + zaman çizelgesi (aksiyon butonu yok). Arşivde
 * salt-okunur görünüm için kullanılır - bkz. ui/views/archiveView.js.
 *
 * @param {object} plan normalizePlan() çıktısı
 * @param {string} [mode] pedagojik mod (bkz. agentEngine.js#PEDAGOGY_MODES) - yalnızca
 *   "production_lgs" adımının etiketini/ikonunu belirlemek için kullanılır
 * @returns {string} HTML
 */
export function renderTimelineHTML(plan, mode) {
  const hasLgsStrategy = Boolean(plan.distractor_analysis?.length || plan.teacher_strategy_script);

  return `
    ${
      plan.target_outcomes.length
        ? `
      <div class="field">
        <span class="field__label">🎯 Hedef Kazanımlar</span>
        <ul class="outcome-list">
          ${plan.target_outcomes.map((outcome) => `<li>${esc(outcome)}</li>`).join('')}
        </ul>
      </div>`
        : ''
    }

    <div class="lesson-timeline">
      ${steps(mode)
        .map((step) => renderStep(step, plan[step.key], mode))
        .join('')}
      ${
        hasLgsStrategy
          ? renderStep(
              { key: 'lgs_strategy', icon: '🎓', label: 'LGS Strateji & Çeldirici Analizi' },
              {
                time: '',
                distractor_analysis: plan.distractor_analysis,
                teacher_strategy_script: plan.teacher_strategy_script,
              }
            )
          : ''
      }
    </div>
  `;
}

function renderStep(step, data, mode) {
  const lines = buildLines(step.key, data, mode);

  return `
    <div class="timeline-step">
      <div class="timeline-step__icon">${step.icon}</div>
      <div class="timeline-step__body">
        <div class="timeline-step__head">
          <span class="timeline-step__title">${esc(step.label)}</span>
          ${data.time ? `<span class="pill pill--accent">${esc(data.time)}</span>` : ''}
        </div>
        ${
          lines.length
            ? `<ul class="timeline-step__list">${lines.map((line) => `<li>${line}</li>`).join('')}</ul>`
            : '<p class="muted">—</p>'
        }
      </div>
    </div>`;
}

function buildLines(stepKey, data, mode) {
  switch (stepKey) {
    case 'warm_up':
      return [
        data.activity && `<strong>Etkinlik:</strong> ${esc(data.activity)}`,
        ...toBullets(data.teacher_script, 'Öğretmen repliği'),
      ].filter(Boolean);

    case 'presentation':
      return [
        data.grammar_point && `<strong>Dilbilgisi:</strong> ${esc(data.grammar_point)}`,
        data.target_vocab.length
          ? `<strong>Hedef kelimeler:</strong> ${data.target_vocab.map(esc).join(', ')}`
          : '',
      ].filter(Boolean);

    case 'practice':
      return toBullets(data.reading_listening_task);

    case 'production_lgs':
      return data.lgs_questions.map((question, index) =>
        mode === 'summer_school'
          ? `<strong>Adım ${index + 1}:</strong> ${esc(question).replaceAll('\n', '<br/>')}`
          : `<strong>Soru ${index + 1}:</strong> ${esc(question).replaceAll('\n', '<br/>')}`
      );

    case 'wrap_up_hub':
      return [
        data.recommended_hub_game && `<strong>Önerilen Hub oyunu:</strong> ${esc(data.recommended_hub_game)}`,
      ].filter(Boolean);

    case 'lgs_strategy':
      return [
        ...data.distractor_analysis.map(
          (note, index) => `<strong>Çeldirici ${index + 1}:</strong> ${esc(note)}`
        ),
        ...toBullets(data.teacher_strategy_script, 'Öğretmen stratejisi'),
      ].filter(Boolean);

    default:
      return [];
  }
}

function toBullets(text, prefixLabel) {
  if (!text) return [];
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  return lines.map((line) =>
    prefixLabel ? `<strong>${esc(prefixLabel)}:</strong> ${esc(line)}` : esc(line)
  );
}
