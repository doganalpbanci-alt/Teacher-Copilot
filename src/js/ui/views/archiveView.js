/**
 * archiveView.js - 📚 Geçmiş Ders Arşivi
 * ---------------------------------------------------------------------------
 * Kaydedilmiş ders planlarını listeler, filtreler; bir karta tıklandığında
 * içeriği zaman çizelgeli olarak gösterir ve satır içi (inline) düzenlemeye
 * açar. Öğretmen geri bildirimi (feedback + puan), agentEngine'in yeni ders
 * planı üretirken dikkate aldığı "feedback loop"u besler (bkz. studioView.js).
 */

import { setHTML, qs, esc, toast, formatDate } from '../dom.js';
import { normalizePlan, modeForGrade } from '../../agentEngine.js';
import { renderTimelineHTML } from '../lessonCard.js';
import { renderLessonEditFormHTML, readLessonEditForm } from '../lessonEditForm.js';
import * as lessons from '../../services/lessonService.js';
import { downloadLessonZip, downloadLessonsZip } from '../../services/exportService.js';

export const meta = {
  title: 'Geçmiş Ders Arşivi',
  subtitle: 'Oluşturulan dersleri filtreleyin, detaylarını görün ve düzenleyin.',
};

export async function render(root) {
  setHTML(root, template());

  const search = qs('#archive-search', root);
  const grade = qs('#archive-grade', root);
  const rating = qs('#archive-rating', root);

  /** Son çekilen kayıtlar - kart genişletme/düzenleme burada arar (yeniden fetch etmez). */
  let currentLessons = [];

  search.addEventListener('input', debounce(refresh, 250));
  grade.addEventListener('change', refresh);
  rating.addEventListener('change', refresh);
  qs('#archive-reset', root).addEventListener('click', () => {
    search.value = '';
    grade.value = '';
    rating.value = '';
    refresh();
  });

  qs('#archive-download-all', root).addEventListener('click', async (event) => {
    if (!currentLessons.length) {
      toast('İndirilecek ders yok.', 'error');
      return;
    }
    const button = event.currentTarget;
    const originalText = button.textContent;
    button.disabled = true;
    try {
      await downloadLessonsZip(currentLessons, (done, total) => {
        button.textContent = `⏳ Hazırlanıyor… (${done}/${total})`;
      });
      toast(`${currentLessons.length} ders, planları ve materyalleriyle birlikte ZIP olarak indirildi.`, 'success');
    } catch (error) {
      console.error(error);
      toast(`Paket hazırlanamadı: ${error.message}`, 'error');
    } finally {
      button.disabled = false;
      button.textContent = originalText;
    }
  });

  await refresh();

  async function refresh() {
    const list = qs('#archive-list', root);
    list.innerHTML = `<div class="empty">Yükleniyor…</div>`;

    try {
      currentLessons = await lessons.listLessons({
        search: search.value,
        gradeLevel: grade.value ? Number(grade.value) : undefined,
        minRating: rating.value ? Number(rating.value) : undefined,
      });

      qs('#archive-count', root).textContent = `${currentLessons.length} ders`;

      if (!currentLessons.length) {
        list.innerHTML = `
          <div class="empty">
            <span class="empty__icon">🗂️</span>
            <span>Kayıtlı ders bulunamadı.</span>
            <span class="muted">"Ders Planla" sekmesinden yeni bir taslak oluşturun.</span>
          </div>`;
        return;
      }

      list.innerHTML = `<div class="grid grid--2">${currentLessons.map(lessonCardShell).join('')}</div>`;
      bindCardEvents(list);
    } catch (error) {
      console.error(error);
      list.innerHTML = `<div class="empty">Yüklenemedi: ${esc(error.message)}</div>`;
    }
  }

  function bindCardEvents(scope) {
    // Detaylar / Düzenle aç-kapa
    scope.querySelectorAll('[data-toggle-expand]').forEach((button) =>
      button.addEventListener('click', () => {
        const card = button.closest('.lesson-card');
        const lesson = currentLessons.find((item) => item.id === card.dataset.lessonId);
        const expandEl = qs('.lesson-card__expand', card);
        if (!expandEl.hidden) {
          expandEl.hidden = true;
          button.textContent = '🔍 Detaylar / Düzenle';
          return;
        }
        expandEl.hidden = false;
        button.textContent = '🔼 Detayları Gizle';
        renderViewMode(expandEl, lesson, card);
      })
    );

    // Yıldız puanlama
    scope.querySelectorAll('[data-rate]').forEach((star) =>
      star.addEventListener('click', async () => {
        const { rate, lesson } = star.dataset;
        try {
          await lessons.saveFeedback(lesson, { rating: Number(rate) });
          toast('Puan kaydedildi.', 'success');
          await refresh();
        } catch (error) {
          toast(`Kaydedilemedi: ${error.message}`, 'error');
        }
      })
    );

    // Geri bildirim formu
    scope.querySelectorAll('[data-feedback-form]').forEach((form) =>
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const id = form.dataset.feedbackForm;
        const value = qs('textarea', form).value.trim();
        try {
          await lessons.saveFeedback(id, { feedback: value });
          toast('Geri bildirim kaydedildi. Yeni derslerde bu dönüt dikkate alınacak.', 'success');
        } catch (error) {
          toast(`Kaydedilemedi: ${error.message}`, 'error');
        }
      })
    );

    // Paketi indir (ders planı + tüm bağlı materyaller, tek .zip)
    scope.querySelectorAll('[data-download-lesson]').forEach((button) =>
      button.addEventListener('click', async () => {
        const lesson = currentLessons.find((item) => item.id === button.dataset.downloadLesson);
        if (!lesson) return;
        const originalText = button.textContent;
        button.disabled = true;
        button.textContent = '⏳ Hazırlanıyor…';
        try {
          await downloadLessonZip(lesson);
        } catch (error) {
          console.error(error);
          toast(`Paket hazırlanamadı: ${error.message}`, 'error');
        } finally {
          button.disabled = false;
          button.textContent = originalText;
        }
      })
    );

    // Silme
    scope.querySelectorAll('[data-delete]').forEach((button) =>
      button.addEventListener('click', async () => {
        if (!confirm('Bu ders planı silinsin mi?')) return;
        try {
          await lessons.deleteLesson(button.dataset.delete);
          toast('Ders silindi.');
          await refresh();
        } catch (error) {
          toast(`Silinemedi: ${error.message}`, 'error');
        }
      })
    );
  }

  function renderViewMode(container, lesson, card) {
    const plan = normalizePlan(lesson.presentation_flow || {});
    container.innerHTML = `
      <div class="stack">
        ${renderTimelineHTML(plan, modeForGrade(lesson.grade_level))}
        <div class="form-actions">
          <button class="btn btn--primary" type="button" data-edit-mode>✏️ Düzenle</button>
        </div>
      </div>`;

    qs('[data-edit-mode]', container).addEventListener('click', () =>
      renderEditMode(container, lesson, card)
    );
  }

  function renderEditMode(container, lesson, card) {
    container.innerHTML = renderLessonEditFormHTML(lesson);
    const form = qs('#lesson-edit-form', container);

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const submitBtn = qs('button[type="submit"]', form);
      submitBtn.disabled = true;
      submitBtn.textContent = '⏳ Kaydediliyor…';

      try {
        const patch = readLessonEditForm(form);
        const updated = await lessons.updateLesson(lesson.id, patch);
        Object.assign(lesson, updated);
        qs('.lesson-card__title', card).textContent = updated.title;
        toast('Ders güncellendi.', 'success');
        renderViewMode(container, lesson, card);
      } catch (error) {
        console.error(error);
        toast(`Güncellenemedi: ${error.message}`, 'error');
        submitBtn.disabled = false;
        submitBtn.textContent = '💾 Değişiklikleri Kaydet';
      }
    });

    qs('[data-cancel-edit]', container).addEventListener('click', () =>
      renderViewMode(container, lesson, card)
    );
  }
}

function lessonCardShell(lesson) {
  return `
    <article class="lesson-card" data-lesson-id="${esc(lesson.id)}">
      <div class="row">
        <div class="lesson-card__title">${esc(lesson.title)}</div>
        <span class="spacer"></span>
        <button class="btn btn--sm" type="button" data-download-lesson="${esc(lesson.id)}" title="Ders planı + materyalleri .zip olarak indir">⬇️ İndir</button>
        <button class="btn btn--sm" type="button" data-toggle-expand>🔍 Detaylar / Düzenle</button>
      </div>

      <div class="lesson-card__meta">
        ${lesson.grade_level ? `<span class="pill pill--primary">${esc(lesson.grade_level)}. sınıf</span>` : ''}
        ${lesson.unit_title ? `<span class="pill">${esc(lesson.unit_title)}</span>` : ''}
        <span class="pill">⏱️ ${esc(lesson.duration)} dk</span>
        <span class="pill">${formatDate(lesson.created_at)}</span>
      </div>

      <div class="row">
        <span class="muted">Puan:</span>
        <span class="rating">
          ${[1, 2, 3, 4, 5]
            .map(
              (star) => `
            <button type="button" class="rating__star ${star <= (lesson.rating ?? 0) ? 'is-on' : ''}"
              data-rate="${star}" data-lesson="${esc(lesson.id)}"
              title="${star} yıldız" aria-label="${star} yıldız">⭐</button>`
            )
            .join('')}
        </span>
      </div>

      <div class="lesson-card__expand" hidden></div>

      <form class="stack" data-feedback-form="${esc(lesson.id)}">
        <div class="field">
          <label class="field__label">Ders Sonrası Öğretmen Notu / Feedback</label>
          <textarea class="textarea" placeholder="Örn: Listening metni 7-A sınıfına zor geldi, süre yetmedi.">${esc(
            lesson.teacher_feedback ?? ''
          )}</textarea>
          <span class="field__hint">Bu dönüt, aynı sınıf için yeni ders planı üretilirken agent'a otomatik hatırlatılır.</span>
        </div>
        <div class="lesson-card__actions">
          <button class="btn btn--sm btn--primary" type="submit">Geri Bildirimi Kaydet</button>
          <button class="btn btn--sm btn--danger" type="button" data-delete="${esc(lesson.id)}">Sil</button>
        </div>
      </form>
    </article>`;
}

function debounce(fn, wait) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

function template() {
  return `
    <section class="card">
      <div class="card__head">
        <div>
          <h2 class="card__title">🔎 Filtreler</h2>
          <p class="card__desc" id="archive-count">—</p>
        </div>
        <button class="btn btn--primary" type="button" id="archive-download-all" title="Aşağıdaki filtreye uyan tüm dersleri, planları + materyalleriyle birlikte tek bir .zip paketinde indir">
          📦 Tüm Dersleri İndir (ZIP)
        </button>
      </div>

      <div class="filters">
        <div class="field">
          <label class="field__label" for="archive-search">Ara</label>
          <input class="input" id="archive-search" type="search" placeholder="Başlık veya ünite…" />
        </div>
        <div class="field">
          <label class="field__label" for="archive-grade">Sınıf</label>
          <select class="select" id="archive-grade">
            <option value="">Tümü</option>
            ${[5, 6, 7, 8, 9, 10, 11, 12]
              .map((g) => `<option value="${g}">${g}. sınıf</option>`)
              .join('')}
          </select>
        </div>
        <div class="field">
          <label class="field__label" for="archive-rating">Min. puan</label>
          <select class="select" id="archive-rating">
            <option value="">Tümü</option>
            ${[1, 2, 3, 4, 5].map((r) => `<option value="${r}">${r}+ ⭐</option>`).join('')}
          </select>
        </div>
        <button class="btn" type="button" id="archive-reset">Temizle</button>
      </div>
    </section>

    <section id="archive-list"></section>
  `;
}
