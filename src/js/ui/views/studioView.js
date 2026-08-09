/**
 * studioView.js - 🪄 Ders Planla (AI Studio)
 * ---------------------------------------------------------------------------
 * Formdan alınan parametrelerle agentEngine.generateLessonPlan() çağrılır,
 * sonuç sağ panelde canlı bir ders kartı olarak gösterilir ve isteğe bağlı
 * olarak `lesson_plans` tablosuna kaydedilir.
 */

import { setHTML, qs, esc, toast } from '../dom.js';
import { downloadJSON, slugify } from '../../utils/download.js';
import { generateLessonPlan, modeForGrade } from '../../agentEngine.js';
import { hasApiKey } from '../../services/apiKeyStore.js';
import { openApiSettingsModal } from '../apiSettingsModal.js';
import { renderLessonCardHTML } from '../lessonCard.js';
import {
  openGameGeneratorModal,
  openListeningGeneratorModal,
  openSlidePresentationModal,
  openWorksheetGeneratorModal,
} from '../materialGeneratorModal.js';
import { mountAutonomousUnitPanel } from '../autonomousUnitPanel.js';
import { mountBulkGeneratePanel } from '../bulkGeneratePanel.js';
import * as curriculum from '../../services/curriculumService.js';
import * as lessons from '../../services/lessonService.js';

export const meta = {
  title: 'Ders Planla (AI Studio)',
  subtitle: 'Sınıf, ünite ve süreyi seçin; agent PPP tabanlı ders planını üretsin.',
};

const GRADES = [5, 6, 7, 8];

export async function render(root) {
  setHTML(root, template());

  initModeToggle(root);

  const form = qs('#studio-form', root);
  const gradeSelect = qs('#studio-grade', root);
  const unitSelect = qs('#studio-unit', root);
  const manualUnitInput = qs('#studio-unit-manual', root);
  const durationInput = qs('#studio-duration', root);
  const notesInput = qs('#studio-notes', root);
  const submitBtn = qs('#btn-agent', root);
  const outputContainer = qs('#lesson-output', root);

  let curriculumPlans = [];
  let lastPlan = null;
  let lastMeta = null;
  let lastSavedLessonId = null;

  gradeSelect.addEventListener('change', loadUnits);
  form.addEventListener('submit', handleGenerate);

  await loadUnits();

  /** Seçili sınıfın ünitelerini müfredat tablosundan doldurur. */
  async function loadUnits() {
    const gradeLevel = Number(gradeSelect.value);
    unitSelect.innerHTML = '<option value="">Yükleniyor…</option>';

    try {
      curriculumPlans = await curriculum.listPlans({ gradeLevel });
      const units = [...new Set(curriculumPlans.map((plan) => plan.unit_title).filter(Boolean))];

      unitSelect.innerHTML =
        `<option value="">— Ünite seçin —</option>` +
        units.map((unit) => `<option value="${esc(unit)}">${esc(unit)}</option>`).join('');

      qs('#unit-hint', root).textContent = units.length
        ? `${units.length} ünite müfredattan yüklendi.`
        : 'Bu sınıf için müfredat yüklenmemiş. Aşağıdan konuyu elle yazabilirsiniz.';
    } catch (error) {
      console.error(error);
      curriculumPlans = [];
      unitSelect.innerHTML = '<option value="">Yüklenemedi</option>';
    }
  }

  /** Seçili sınıf + ünite için müfredattaki kazanımları toplar. */
  function outcomesForUnit(gradeLevel, unitTitle) {
    return [
      ...new Set(
        curriculumPlans
          .filter((plan) => plan.grade_level === gradeLevel && plan.unit_title === unitTitle)
          .flatMap((plan) => plan.learning_outcomes ?? [])
      ),
    ];
  }

  /**
   * Agent'ın "geçmiş dönütleri dikkate al" kuralına beslemek üzere, aynı
   * sınıf için daha önce girilmiş öğretmen geri bildirimlerini toplar
   * (aynı ünitedekiler öncelikli, en fazla 5 kayıt).
   */
  async function pastFeedbackFor(gradeLevel, unitTitle) {
    try {
      const all = await lessons.listLessons({ gradeLevel });
      const withFeedback = all.filter((lesson) => lesson.teacher_feedback?.trim());
      const sameUnit = withFeedback.filter((lesson) => lesson.unit_title === unitTitle);
      const rest = withFeedback.filter((lesson) => lesson.unit_title !== unitTitle);
      return [...sameUnit, ...rest].slice(0, 5).map((lesson) => ({
        title: lesson.title,
        unit_title: lesson.unit_title,
        rating: lesson.rating,
        feedback: lesson.teacher_feedback,
      }));
    } catch (error) {
      console.error(error);
      return [];
    }
  }

  async function handleGenerate(event) {
    event.preventDefault();

    const gradeLevel = Number(gradeSelect.value);
    const duration = Number(durationInput.value) || 40;
    const unitTitle = manualUnitInput.value.trim() || unitSelect.value;
    const teacherNote = notesInput.value.trim();

    if (!unitTitle) {
      toast('Lütfen bir ünite/konu seçin veya elle yazın.', 'error');
      return;
    }

    if (!hasApiKey()) {
      toast('Önce sağ üstteki "⚙️ API Ayarları" ile Anthropic anahtarınızı girin.', 'error');
      openApiSettingsModal();
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = '⏳ Agent çalışıyor…';
    outputContainer.innerHTML = `
      <article class="card">
        <div class="empty">
          <span class="empty__icon">🪄</span>
          <span>Ders planı üretiliyor…</span>
          <span class="muted">Bu işlem birkaç saniye sürebilir.</span>
        </div>
      </article>`;

    try {
      const pastFeedback = await pastFeedbackFor(gradeLevel, unitTitle);
      const plan = await generateLessonPlan({
        gradeLevel,
        unitTitle,
        duration,
        teacherNote,
        learningOutcomes: outcomesForUnit(gradeLevel, unitTitle),
        pastFeedback,
      });

      lastPlan = plan;
      lastMeta = { gradeLevel, unitTitle, duration, mode: modeForGrade(gradeLevel) };
      lastSavedLessonId = null;
      renderPlan();
      toast(
        pastFeedback.length
          ? `Ders planı üretildi (${pastFeedback.length} geçmiş geri bildirim dikkate alındı).`
          : 'Ders planı üretildi.',
        'success'
      );
    } catch (error) {
      console.error(error);
      outputContainer.innerHTML = `<div class="alert alert--warn"><span class="alert__icon">⚠️</span><span>${esc(error.message)}</span></div>`;
      toast(`Agent hatası: ${error.message}`, 'error');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = '🪄 Agent ile Planla';
    }
  }

  function renderPlan() {
    outputContainer.innerHTML = renderLessonCardHTML(lastPlan, lastMeta);
    qs('#btn-save-plan', outputContainer).addEventListener('click', handleSave);
    qs('#btn-copy-plan', outputContainer).addEventListener('click', handleCopy);
    qs('#btn-export-plan', outputContainer).addEventListener('click', () =>
      downloadJSON(lastPlan, `ders-plani-${slugify(lastPlan.title)}.json`)
    );
    qs('#btn-gen-game', outputContainer).addEventListener('click', () =>
      openGameGeneratorModal(lastPlan, lastMeta, () => lastSavedLessonId)
    );
    qs('#btn-gen-listening', outputContainer).addEventListener('click', () =>
      openListeningGeneratorModal(lastPlan, lastMeta, () => lastSavedLessonId)
    );
    qs('#btn-gen-visual', outputContainer).addEventListener('click', () =>
      openSlidePresentationModal(lastPlan, lastMeta, () => lastSavedLessonId)
    );
    qs('#btn-gen-worksheet', outputContainer).addEventListener('click', () =>
      openWorksheetGeneratorModal(lastPlan, lastMeta, () => lastSavedLessonId)
    );
  }

  async function handleSave() {
    if (!lastPlan) return;
    const saveBtn = qs('#btn-save-plan', outputContainer);
    saveBtn.disabled = true;
    saveBtn.textContent = '⏳ Kaydediliyor…';

    try {
      const saved = await lessons.createLesson({
        title: lastPlan.title,
        grade_level: lastMeta.gradeLevel,
        unit_title: lastMeta.unitTitle,
        duration: lastMeta.duration,
        presentation_flow: lastPlan,
        listening_script: lastPlan.practice.reading_listening_task || null,
        game_data: { recommended_hub_game: lastPlan.wrap_up_hub.recommended_hub_game || null },
      });
      lastSavedLessonId = saved.id;
      toast(`"${saved.title}" Supabase'e kaydedildi. Artık materyalleri derse bağlayabilirsiniz.`, 'success');
    } catch (error) {
      console.error(error);
      toast(`Kaydedilemedi: ${error.message}`, 'error');
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = "💾 Supabase'e Kaydet";
    }
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(JSON.stringify(lastPlan, null, 2));
      toast('JSON panoya kopyalandı.', 'success');
    } catch {
      toast('Kopyalama bu tarayıcıda desteklenmiyor.', 'error');
    }
  }
}

/** Tekli Ders / Otonom Ünite Modu segmented control'ünü bağlar. */
function initModeToggle(root) {
  const toggleButtons = [...root.querySelectorAll('#studio-mode-toggle [data-mode]')];
  const singleModeEl = qs('#studio-single-mode', root);
  const autoModeEl = qs('#studio-auto-mode', root);
  const bulkModeEl = qs('#studio-bulk-mode', root);
  let autoMounted = false;
  let bulkMounted = false;

  toggleButtons.forEach((button) =>
    button.addEventListener('click', () => switchMode(button.dataset.mode))
  );

  function switchMode(mode) {
    toggleButtons.forEach((button) => button.classList.toggle('is-active', button.dataset.mode === mode));
    singleModeEl.hidden = mode !== 'single';
    autoModeEl.hidden = mode !== 'auto';
    bulkModeEl.hidden = mode !== 'bulk';

    if (mode === 'auto' && !autoMounted) {
      autoMounted = true;
      mountAutonomousUnitPanel(autoModeEl);
    }
    if (mode === 'bulk' && !bulkMounted) {
      bulkMounted = true;
      mountBulkGeneratePanel(bulkModeEl);
    }
  }
}

function template() {
  return `
    <div class="mode-toggle" id="studio-mode-toggle" role="tablist">
      <button class="mode-toggle__item is-active" type="button" data-mode="single" role="tab">🎯 Tekli Ders</button>
      <button class="mode-toggle__item" type="button" data-mode="auto" role="tab">🤖 Otonom Ünite Modu</button>
      <button class="mode-toggle__item" type="button" data-mode="bulk" role="tab">📦 Toplu Üret</button>
    </div>

    <div id="studio-single-mode">
      <div class="studio-layout">
        <!-- --------------------------- Form --------------------------- -->
        <article class="card">
          <div class="card__head">
            <div>
              <h2 class="card__title">🎯 Ders Parametreleri</h2>
              <p class="card__desc">Agent bu bilgilere göre PPP tabanlı, tek bloklu ders planı üretir.</p>
            </div>
          </div>

          <form class="stack" id="studio-form">
            <div class="form-row">
              <div class="field">
                <label class="field__label" for="studio-grade">Sınıf seviyesi</label>
                <select class="select" id="studio-grade" name="grade_level">
                  ${GRADES.map((g) => `<option value="${g}" ${g === 7 ? 'selected' : ''}>${g}. sınıf</option>`).join('')}
                </select>
              </div>

              <div class="field">
                <label class="field__label" for="studio-duration">Ders bloğu süresi (dk)</label>
                <input class="input" id="studio-duration" name="duration" type="number" min="20" max="120" step="5" value="40" />
              </div>
            </div>

            <div class="field">
              <label class="field__label" for="studio-unit">Ünite / Konu (müfredattan seç)</label>
              <select class="select" id="studio-unit" name="unit_title"></select>
              <span class="field__hint" id="unit-hint">—</span>
            </div>

            <div class="field">
              <label class="field__label" for="studio-unit-manual">…veya konuyu elle yazın</label>
              <input class="input" id="studio-unit-manual" placeholder="Örn: Appearance - Describing People" />
              <span class="field__hint">Doluysa bu alan, yukarıdaki müfredat seçimine göre önceliklidir.</span>
            </div>

            <div class="field">
              <label class="field__label" for="studio-notes">Ek öğretmen notu / istemi</label>
              <textarea class="textarea" id="studio-notes" name="notes" placeholder="Örn: Kelime ağırlıklı olsun · LGS paragrafı içersin · görsel materyal öner"></textarea>
            </div>

            <div class="form-actions">
              <button class="btn btn--primary btn--block" type="submit" id="btn-agent">🪄 Agent ile Planla</button>
            </div>
          </form>
        </article>

        <!-- ------------------------- Canlı ders kartı ------------------------- -->
        <div class="stack" id="lesson-output">
          <article class="card">
            <div class="empty">
              <span class="empty__icon">🪄</span>
              <span>Ders planı burada görünecek</span>
              <span class="muted">Soldaki formu doldurup "Agent ile Planla" butonuna basın.</span>
            </div>
          </article>
        </div>
      </div>
    </div>

    <div id="studio-auto-mode" hidden></div>
    <div id="studio-bulk-mode" hidden></div>
  `;
}
