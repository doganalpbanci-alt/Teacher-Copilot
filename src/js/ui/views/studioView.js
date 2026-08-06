/**
 * studioView.js - 🪄 Ders Planla (AI Studio)
 * ---------------------------------------------------------------------------
 * Bu sürümde YALNIZCA arayüz iskeleti ve kayıt katmanı vardır.
 * "Agent ile Planla" butonu, ileride eklenecek AI katmanı için ayrılmıştır.
 */

import { setHTML, qs, esc, toast } from '../dom.js';
import { config } from '../../config.js';
import * as curriculum from '../../services/curriculumService.js';
import * as lessons from '../../services/lessonService.js';

export const meta = {
  title: 'Ders Planla (AI Studio)',
  subtitle: 'Konu ve süreyi seçin, ders planı iskeletini oluşturun.',
};

export async function render(root) {
  setHTML(root, template());

  const form = qs('#studio-form', root);
  const gradeSelect = qs('#studio-grade', root);
  const unitSelect = qs('#studio-unit', root);

  gradeSelect.addEventListener('change', loadUnits);
  form.addEventListener('submit', handleSubmit);
  qs('#btn-agent', root).addEventListener('click', () =>
    toast('AI Agent katmanı henüz bağlanmadı (sonraki adım).', 'info')
  );

  await loadUnits();

  /** Seçili sınıfın ünitelerini müfredat tablosundan doldurur. */
  async function loadUnits() {
    const gradeLevel = Number(gradeSelect.value);
    unitSelect.innerHTML = '<option value="">Yükleniyor…</option>';

    try {
      const plans = await curriculum.listPlans({ gradeLevel });
      const units = [...new Set(plans.map((plan) => plan.unit_title).filter(Boolean))];

      unitSelect.innerHTML =
        `<option value="">— Ünite seçin (opsiyonel) —</option>` +
        units.map((unit) => `<option value="${esc(unit)}">${esc(unit)}</option>`).join('');

      qs('#unit-hint', root).textContent = units.length
        ? `${units.length} ünite müfredattan yüklendi.`
        : 'Bu sınıf için müfredat yüklenmemiş. Önce "Müfredat" sekmesinden yükleyin.';
    } catch (error) {
      console.error(error);
      unitSelect.innerHTML = '<option value="">Yüklenemedi</option>';
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form));

    if (!data.title?.trim()) {
      toast('Ders başlığı zorunlu.', 'error');
      return;
    }

    try {
      const lesson = await lessons.createLesson({
        title: data.title,
        grade_level: data.grade_level,
        unit_title: data.unit_title || null,
        duration: data.duration,
        // AI katmanı bu alanları dolduracak; şimdilik boş iskelet:
        presentation_flow: { presentation: [], practice: [], production: [] },
        listening_script: null,
        game_data: {},
      });

      toast(`"${lesson.title}" taslağı kaydedildi.`, 'success');
      form.reset();
      gradeSelect.value = '7';
      qs('#studio-duration', root).value = config.app.defaultLessonDuration;
      await loadUnits();
    } catch (error) {
      console.error(error);
      toast(`Kaydedilemedi: ${error.message}`, 'error');
    }
  }
}

function template() {
  const duration = config.app.defaultLessonDuration;

  return `
    <div class="studio-layout">
      <!-- --------------------------- Form --------------------------- -->
      <article class="card">
        <div class="card__head">
          <div>
            <h2 class="card__title">🎯 Ders Parametreleri</h2>
            <p class="card__desc">Planlanacak dersin temel bilgileri.</p>
          </div>
        </div>

        <form class="stack" id="studio-form">
          <div class="field">
            <label class="field__label" for="studio-title">Ders başlığı *</label>
            <input class="input" id="studio-title" name="title" placeholder="Örn: Appearance - Describing People" required />
          </div>

          <div class="form-row">
            <div class="field">
              <label class="field__label" for="studio-grade">Sınıf</label>
              <select class="select" id="studio-grade" name="grade_level">
                ${[5, 6, 7, 8, 9, 10, 11, 12]
                  .map((g) => `<option value="${g}" ${g === 7 ? 'selected' : ''}>${g}. sınıf</option>`)
                  .join('')}
              </select>
            </div>

            <div class="field">
              <label class="field__label" for="studio-duration">Süre (dk)</label>
              <select class="select" id="studio-duration" name="duration">
                ${[40, 80, 120]
                  .map(
                    (d) =>
                      `<option value="${d}" ${d === duration ? 'selected' : ''}>${d} dakika</option>`
                  )
                  .join('')}
              </select>
            </div>
          </div>

          <div class="field">
            <label class="field__label" for="studio-unit">Ünite</label>
            <select class="select" id="studio-unit" name="unit_title"></select>
            <span class="field__hint" id="unit-hint">—</span>
          </div>

          <div class="field">
            <label class="field__label" for="studio-notes">Öğretmen notu</label>
            <textarea class="textarea" id="studio-notes" name="notes" placeholder="Sınıf seviyesi, ilgi alanları, kullanılacak materyaller…"></textarea>
            <span class="field__hint">Bu not ileride agent'a bağlam olarak iletilecek.</span>
          </div>

          <div class="form-actions">
            <button class="btn btn--primary" type="submit">💾 Taslağı Kaydet</button>
            <button class="btn" type="button" id="btn-agent">🪄 Agent ile Planla</button>
          </div>
        </form>
      </article>

      <!-- ------------------------- Önizleme ------------------------- -->
      <div class="stack">
        <article class="card">
          <div class="card__head">
            <div>
              <h2 class="card__title">🧩 PPP Akışı</h2>
              <p class="card__desc">Presentation → Practice → Production. Adımlar AI katmanı bağlandığında doldurulacak.</p>
            </div>
            <span class="pill pill--warn">Agent bağlı değil</span>
          </div>

          <div class="ppp-flow">
            <div class="ppp-step">
              <span class="ppp-step__no">Adım 1</span>
              <span class="ppp-step__title">Presentation</span>
              <span class="ppp-step__body">Konu sunumu, hedef dil yapısı, görsel destek.</span>
            </div>
            <div class="ppp-step">
              <span class="ppp-step__no">Adım 2</span>
              <span class="ppp-step__title">Practice</span>
              <span class="ppp-step__body">Kontrollü alıştırmalar, çalışma kağıdı, eşli çalışma.</span>
            </div>
            <div class="ppp-step">
              <span class="ppp-step__no">Adım 3</span>
              <span class="ppp-step__title">Production</span>
              <span class="ppp-step__body">Serbest üretim, oyun, sunum, değerlendirme.</span>
            </div>
          </div>
        </article>

        <article class="card">
          <div class="card__head">
            <h2 class="card__title">🎧 Dinleme Metni & 🎮 Oyun</h2>
          </div>
          <div class="grid grid--2">
            <div class="ppp-step">
              <span class="ppp-step__no">listening_script</span>
              <span class="ppp-step__body">Dinleme metni burada üretilecek.</span>
            </div>
            <div class="ppp-step">
              <span class="ppp-step__no">game_data</span>
              <span class="ppp-step__body">Oyun konfigürasyonu (JSONB) burada üretilecek.</span>
            </div>
          </div>
        </article>
      </div>
    </div>
  `;
}
