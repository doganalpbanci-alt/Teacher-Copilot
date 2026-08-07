/**
 * lessonEditForm.js
 * ---------------------------------------------------------------------------
 * Geçmiş Ders Arşivi'nde bir dersin içeriğini satır içi (inline) düzenlemek
 * için form render/okuma çifti. Eski/manuel taslak kayıtlarda
 * `presentation_flow` boş ya da farklı şekilli olabileceğinden,
 * agentEngine.normalizePlan() ile her zaman güncel şemaya indirgenir.
 */

import { esc } from './dom.js';
import { normalizePlan } from '../agentEngine.js';

/**
 * @param {import('../services/lessonService.js').LessonPlan} lesson
 * @returns {string} HTML - <form id="lesson-edit-form"> içerir
 */
export function renderLessonEditFormHTML(lesson) {
  const plan = normalizePlan(lesson.presentation_flow || {});

  return `
    <form class="stack" id="lesson-edit-form">
      <div class="form-row">
        <div class="field">
          <label class="field__label" for="edit-title">Başlık</label>
          <input class="input" id="edit-title" name="title" value="${esc(lesson.title)}" />
        </div>
        <div class="field">
          <label class="field__label" for="edit-duration">Süre (dk)</label>
          <input class="input" id="edit-duration" name="duration" type="number" min="20" max="120" step="5" value="${esc(lesson.duration)}" />
        </div>
      </div>

      <div class="field">
        <label class="field__label" for="edit-unit">Ünite</label>
        <input class="input" id="edit-unit" name="unit_title" value="${esc(lesson.unit_title ?? '')}" />
      </div>

      <div class="field">
        <label class="field__label" for="edit-outcomes">Hedef Kazanımlar (her satıra bir tane)</label>
        <textarea class="textarea" id="edit-outcomes" name="target_outcomes" rows="3">${esc(plan.target_outcomes.join('\n'))}</textarea>
      </div>

      <div class="field">
        <span class="field__label">🔥 Warm-Up</span>
        <div class="stack">
          <input class="input" name="warm_up.time" placeholder="Zaman (örn: 0-5 min)" value="${esc(plan.warm_up.time)}" />
          <textarea class="textarea" name="warm_up.activity" placeholder="Etkinlik" rows="2">${esc(plan.warm_up.activity)}</textarea>
          <textarea class="textarea" name="warm_up.teacher_script" placeholder="Öğretmen repliği (her satır ayrı madde)" rows="3">${esc(plan.warm_up.teacher_script)}</textarea>
        </div>
      </div>

      <div class="field">
        <span class="field__label">🎯 Presentation</span>
        <div class="stack">
          <input class="input" name="presentation.time" placeholder="Zaman" value="${esc(plan.presentation.time)}" />
          <input class="input" name="presentation.target_vocab" placeholder="Hedef kelimeler (virgülle ayrılmış)" value="${esc(plan.presentation.target_vocab.join(', '))}" />
          <textarea class="textarea" name="presentation.grammar_point" placeholder="Dilbilgisi noktası" rows="2">${esc(plan.presentation.grammar_point)}</textarea>
        </div>
      </div>

      <div class="field">
        <span class="field__label">🎧 Practice</span>
        <div class="stack">
          <input class="input" name="practice.time" placeholder="Zaman" value="${esc(plan.practice.time)}" />
          <textarea class="textarea" name="practice.reading_listening_task" placeholder="Okuma/dinleme görevi (her satır ayrı madde)" rows="3">${esc(plan.practice.reading_listening_task)}</textarea>
        </div>
      </div>

      <div class="field">
        <span class="field__label">📝 Production (LGS)</span>
        <div class="stack">
          <input class="input" name="production_lgs.time" placeholder="Zaman" value="${esc(plan.production_lgs.time)}" />
          <textarea class="textarea" name="production_lgs.lgs_questions" placeholder="LGS soruları (her satıra bir soru)" rows="4">${esc(plan.production_lgs.lgs_questions.join('\n'))}</textarea>
        </div>
      </div>

      <div class="field">
        <span class="field__label">🎮 Wrap-Up &amp; Hub</span>
        <div class="stack">
          <input class="input" name="wrap_up_hub.time" placeholder="Zaman" value="${esc(plan.wrap_up_hub.time)}" />
          <input class="input" name="wrap_up_hub.recommended_hub_game" placeholder="Önerilen Hub oyunu" value="${esc(plan.wrap_up_hub.recommended_hub_game)}" />
        </div>
      </div>

      <div class="field">
        <span class="field__label">🎓 LGS Strateji &amp; Çeldirici Analizi</span>
        <span class="field__hint">Yalnızca LGS Mastery modunda (8. sınıf, Otonom Ünite) doldurulur; diğer derslerde boş bırakılabilir.</span>
        <div class="stack">
          <textarea class="textarea" name="distractor_analysis" placeholder="Çeldirici analizi (her satır ayrı şık notu)" rows="3">${esc(plan.distractor_analysis.join('\n'))}</textarea>
          <textarea class="textarea" name="teacher_strategy_script" placeholder="Öğretmen soru çözüm stratejisi" rows="3">${esc(plan.teacher_strategy_script)}</textarea>
        </div>
      </div>

      <div class="form-actions">
        <button class="btn btn--primary" type="submit">💾 Değişiklikleri Kaydet</button>
        <button class="btn" type="button" data-cancel-edit>İptal</button>
      </div>
    </form>
  `;
}

/**
 * Formdaki güncel değerleri, `lessonService.updateLesson()`'a verilebilecek
 * bir patch objesine dönüştürür.
 * @param {HTMLFormElement} form
 * @returns {object}
 */
export function readLessonEditForm(form) {
  const value = (name) => form.querySelector(`[name="${name}"]`)?.value.trim() ?? '';
  const lines = (text) =>
    text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  const commaList = (text) =>
    text
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);

  const title = value('title') || 'Adsız Ders';

  const plan = {
    title,
    target_outcomes: lines(value('target_outcomes')),
    warm_up: {
      time: value('warm_up.time'),
      activity: value('warm_up.activity'),
      teacher_script: value('warm_up.teacher_script'),
    },
    presentation: {
      time: value('presentation.time'),
      target_vocab: commaList(value('presentation.target_vocab')),
      grammar_point: value('presentation.grammar_point'),
    },
    practice: {
      time: value('practice.time'),
      reading_listening_task: value('practice.reading_listening_task'),
    },
    production_lgs: {
      time: value('production_lgs.time'),
      lgs_questions: lines(value('production_lgs.lgs_questions')),
    },
    wrap_up_hub: {
      time: value('wrap_up_hub.time'),
      recommended_hub_game: value('wrap_up_hub.recommended_hub_game'),
    },
    distractor_analysis: lines(value('distractor_analysis')),
    teacher_strategy_script: value('teacher_strategy_script'),
  };

  return {
    title,
    unit_title: value('unit_title') || null,
    duration: Number(value('duration')) || 40,
    presentation_flow: plan,
    listening_script: plan.practice.reading_listening_task || null,
    game_data: { recommended_hub_game: plan.wrap_up_hub.recommended_hub_game || null },
  };
}
