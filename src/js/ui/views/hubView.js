/**
 * hubView.js - 🎮 Hub Materyal Bağlantısı
 * ---------------------------------------------------------------------------
 * Materyalleri listeler ve Proje A (Classroom Hub) için aktarım paketi üretir.
 * Gerçek Hub API çağrısı henüz uygulanmadı; şimdilik JSON dışa aktarım vardır.
 */

import { setHTML, qs, esc, toast, formatDate } from '../dom.js';
import { config } from '../../config.js';
import * as materials from '../../services/materialService.js';
import * as lessons from '../../services/lessonService.js';
import { openMaterialViewerModal } from '../materialGeneratorModal.js';

export const meta = {
  title: 'Hub Materyal Bağlantısı',
  subtitle: 'Oyun ve materyalleri Classroom Hub sistemine aktarın.',
};

const TYPE_LABELS = {
  GAME: '🎮 Oyun',
  WORKSHEET: '📝 Çalışma Kağıdı',
  LISTENING: '🎧 Dinleme',
  SLIDE: '🖼️ Slayt',
};

export async function render(root) {
  setHTML(root, template());

  const lessonSelect = qs('#hub-lesson', root);
  const typeSelect = qs('#hub-type', root);

  lessonSelect.addEventListener('change', refresh);
  typeSelect.addEventListener('change', refresh);
  qs('#hub-export', root).addEventListener('click', exportPayload);
  qs('#hub-preview-btn', root).addEventListener('click', previewPayload);
  qs('#hub-push', root).addEventListener('click', () =>
    toast('Hub API bağlantısı henüz uygulanmadı. Şimdilik JSON dışa aktarın.', 'info')
  );

  await loadLessons();
  await refresh();

  async function loadLessons() {
    try {
      const list = await lessons.listLessons();
      lessonSelect.innerHTML =
        '<option value="">Tüm dersler</option>' +
        list
          .map((lesson) => `<option value="${esc(lesson.id)}">${esc(lesson.title)}</option>`)
          .join('');
    } catch (error) {
      console.error(error);
      lessonSelect.innerHTML = '<option value="">Yüklenemedi</option>';
    }
  }

  async function currentMaterials() {
    return materials.listMaterials({
      lessonId: lessonSelect.value || undefined,
      type: typeSelect.value || undefined,
    });
  }

  async function refresh() {
    const container = qs('#hub-list', root);
    container.innerHTML = `<div class="empty">Yükleniyor…</div>`;

    try {
      const list = await currentMaterials();
      qs('#hub-count', root).textContent = `${list.length} materyal`;

      if (!list.length) {
        container.innerHTML = `
          <div class="empty">
            <span class="empty__icon">📦</span>
            <span>Aktarılacak materyal yok.</span>
            <span class="muted">Materyaller AI Studio katmanı bağlandığında üretilecek.</span>
          </div>`;
        return;
      }

      container.innerHTML = list
        .map(
          (material) => `
        <div class="material-row">
          <span class="pill pill--accent material-row__type">${esc(
            TYPE_LABELS[material.type] ?? material.type
          )}</span>
          <div class="material-row__body">
            <div class="material-row__name">${esc(
              material.content?.title ?? material.content?.name ?? 'İsimsiz materyal'
            )}</div>
            <div class="material-row__desc mono">${esc(
              JSON.stringify(material.content ?? {}).slice(0, 90)
            )}</div>
          </div>
          <span class="muted">${formatDate(material.created_at)}</span>
          <button class="btn btn--sm" type="button" data-open-material="${esc(material.id)}">👁️ Aç</button>
          <button class="btn btn--sm btn--danger" type="button" data-delete-material="${esc(material.id)}">Sil</button>
        </div>`
        )
        .join('');

      container.querySelectorAll('[data-open-material]').forEach((button) =>
        button.addEventListener('click', () => {
          const material = list.find((m) => m.id === button.dataset.openMaterial);
          if (material) openMaterialViewerModal(material);
        })
      );

      container.querySelectorAll('[data-delete-material]').forEach((button) =>
        button.addEventListener('click', async () => {
          if (!confirm('Bu materyal silinsin mi? Bu işlem geri alınamaz.')) return;
          try {
            await materials.deleteMaterial(button.dataset.deleteMaterial);
            toast('Materyal silindi.');
            await refresh();
          } catch (error) {
            console.error(error);
            toast(`Silinemedi: ${error.message}`, 'error');
          }
        })
      );
    } catch (error) {
      console.error(error);
      container.innerHTML = `<div class="empty">Yüklenemedi: ${esc(error.message)}</div>`;
    }
  }

  async function buildPayload() {
    const list = await currentMaterials();
    const lesson = lessonSelect.value ? await lessons.getLesson(lessonSelect.value) : null;
    return { payload: materials.buildHubPayload(list, lesson), count: list.length };
  }

  async function previewPayload() {
    const { payload } = await buildPayload();
    qs('#hub-preview', root).textContent = JSON.stringify(payload, null, 2);
  }

  async function exportPayload() {
    const { payload, count } = await buildPayload();
    if (!count) {
      toast('Dışa aktarılacak materyal yok.', 'error');
      return;
    }
    materials.downloadPayload(payload, `hub-export-${Date.now()}.json`);
    toast(`${count} materyal JSON olarak indirildi.`, 'success');
  }
}

function template() {
  const hubUrl = config.app.hubBaseUrl;

  return `
    <section class="hub-status">
      <span class="pill ${hubUrl ? 'pill--accent' : 'pill--warn'}">
        ${hubUrl ? '🔗 Hub tanımlı' : '⚠️ Hub adresi tanımsız'}
      </span>
      <div class="spacer">
        <div class="material-row__name">Classroom Hub (Proje A)</div>
        <div class="material-row__desc mono">${esc(hubUrl || 'VITE_HUB_BASE_URL tanımlı değil (.env)')}</div>
      </div>
    </section>

    <section class="card">
      <div class="card__head">
        <div>
          <h2 class="card__title">📦 Aktarım Kuyruğu</h2>
          <p class="card__desc" id="hub-count">—</p>
        </div>
      </div>

      <div class="form-row">
        <div class="field">
          <label class="field__label" for="hub-lesson">Ders</label>
          <select class="select" id="hub-lesson"></select>
        </div>
        <div class="field">
          <label class="field__label" for="hub-type">Materyal tipi</label>
          <select class="select" id="hub-type">
            <option value="">Tümü</option>
            ${Object.entries(TYPE_LABELS)
              .map(([value, label]) => `<option value="${value}">${label}</option>`)
              .join('')}
          </select>
        </div>
      </div>

      <div class="stack" id="hub-list"></div>

      <div class="form-actions">
        <button class="btn btn--primary" type="button" id="hub-push">🚀 Hub'a Gönder</button>
        <button class="btn" type="button" id="hub-export">⬇️ JSON Olarak İndir</button>
        <button class="btn btn--ghost" type="button" id="hub-preview-btn">👁️ Payload Önizle</button>
      </div>
    </section>

    <section class="card">
      <div class="card__head">
        <h2 class="card__title">🧾 Aktarım Payload Önizlemesi</h2>
      </div>
      <pre class="code-preview mono" id="hub-preview">Önizleme için "Payload Önizle" butonuna basın.</pre>
    </section>
  `;
}
