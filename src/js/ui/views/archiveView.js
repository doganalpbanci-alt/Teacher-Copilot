/**
 * archiveView.js - 📚 Geçmiş Ders Arşivi
 * ---------------------------------------------------------------------------
 * Kaydedilmiş ders planlarını listeler, filtreler, düzenler ve
 * öğretmen geri bildirimi (feedback + rating) alır.
 */

import { setHTML, qs, esc, toast, formatDate } from '../dom.js';
import * as lessons from '../../services/lessonService.js';

export const meta = {
  title: 'Geçmiş Ders Arşivi',
  subtitle: 'Oluşturulan dersleri filtreleyin, düzenleyin ve puanlayın.',
};

export async function render(root) {
  setHTML(root, template());

  const search = qs('#archive-search', root);
  const grade = qs('#archive-grade', root);
  const rating = qs('#archive-rating', root);

  search.addEventListener('input', debounce(refresh, 250));
  grade.addEventListener('change', refresh);
  rating.addEventListener('change', refresh);
  qs('#archive-reset', root).addEventListener('click', () => {
    search.value = '';
    grade.value = '';
    rating.value = '';
    refresh();
  });

  await refresh();

  async function refresh() {
    const list = qs('#archive-list', root);
    list.innerHTML = `<div class="empty">Yükleniyor…</div>`;

    try {
      const data = await lessons.listLessons({
        search: search.value,
        gradeLevel: grade.value ? Number(grade.value) : undefined,
        minRating: rating.value ? Number(rating.value) : undefined,
      });

      qs('#archive-count', root).textContent = `${data.length} ders`;

      if (!data.length) {
        list.innerHTML = `
          <div class="empty">
            <span class="empty__icon">🗂️</span>
            <span>Kayıtlı ders bulunamadı.</span>
            <span class="muted">"Ders Planla" sekmesinden yeni bir taslak oluşturun.</span>
          </div>`;
        return;
      }

      list.innerHTML = `<div class="grid grid--2">${data.map(lessonCard).join('')}</div>`;
      bindCardEvents(list);
    } catch (error) {
      console.error(error);
      list.innerHTML = `<div class="empty">Yüklenemedi: ${esc(error.message)}</div>`;
    }
  }

  function bindCardEvents(scope) {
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
          toast('Geri bildirim kaydedildi.', 'success');
        } catch (error) {
          toast(`Kaydedilemedi: ${error.message}`, 'error');
        }
      })
    );

    // Başlık / süre düzenleme
    scope.querySelectorAll('[data-edit]').forEach((button) =>
      button.addEventListener('click', async () => {
        const id = button.dataset.edit;
        const current = button.dataset.title;
        const title = prompt('Ders başlığı:', current);
        if (title == null || title.trim() === '' || title === current) return;
        try {
          await lessons.updateLesson(id, { title: title.trim() });
          toast('Ders güncellendi.', 'success');
          await refresh();
        } catch (error) {
          toast(`Güncellenemedi: ${error.message}`, 'error');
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
}

function lessonCard(lesson) {
  return `
    <article class="lesson-card">
      <div class="lesson-card__title">${esc(lesson.title)}</div>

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

      <form class="stack" data-feedback-form="${esc(lesson.id)}">
        <div class="field">
          <label class="field__label">Öğretmen geri bildirimi</label>
          <textarea class="textarea" placeholder="Derste ne iyi gitti, ne değişmeli?">${esc(
            lesson.teacher_feedback ?? ''
          )}</textarea>
        </div>
        <div class="lesson-card__actions">
          <button class="btn btn--sm btn--primary" type="submit">Geri Bildirimi Kaydet</button>
          <button class="btn btn--sm" type="button" data-edit="${esc(lesson.id)}" data-title="${esc(lesson.title)}">Düzenle</button>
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
