/**
 * curriculumView.js - 📁 Müfredat & MEB Kitapları
 * ---------------------------------------------------------------------------
 * - MEB yıllık planını CSV/JSON olarak (client-side, ücretsiz) veya PDF'ten
 *   Yıllık Plan Ayrıştırıcı agent'ıyla (bkz. agentEngine.js) yükleme
 * - MEB kitap PDF'inden tarayıcı içinde (pdf.js) metin ayıklama ve kaydetme
 *   (dosyanın kendisi hiçbir yere yüklenmez - veritabanı şişmesini önler)
 */

import { setHTML, qs, esc, toast, formatDate, bindDropzone } from '../dom.js';
import { parseCsv, readFileAsText, mapCurriculumRow, extractPdfText } from '../../utils/fileParser.js';
import { parseCurriculumPlanText } from '../../agentEngine.js';
import { hasApiKey } from '../../services/apiKeyStore.js';
import { openApiSettingsModal } from '../apiSettingsModal.js';
import * as curriculum from '../../services/curriculumService.js';
import * as books from '../../services/bookService.js';

export const meta = {
  title: 'Müfredat & MEB Kitapları',
  subtitle: 'MEB yıllık planını ve ders kitaplarını sisteme yükleyin.',
};

export async function render(root) {
  setHTML(root, template());

  bindDropzone(qs('#plan-dropzone', root), handlePlanFiles);
  bindDropzone(qs('#pdf-dropzone', root), handlePdfFiles);

  qs('#plan-grade-filter', root).addEventListener('change', refreshPlans);
  qs('#book-form', root).addEventListener('submit', handleBookText);

  await Promise.all([refreshPlans(), refreshBooks()]);

  /* ----------------------------- Yıllık plan ----------------------------- */

  async function handlePlanFiles(files) {
    const file = files[0];

    if (file.name.toLowerCase().endsWith('.pdf')) {
      await handlePlanPdf(file);
      return;
    }

    try {
      const text = await readFileAsText(file);
      const rows = file.name.toLowerCase().endsWith('.json')
        ? JSON.parse(text)
        : parseCsv(text);

      const list = Array.isArray(rows) ? rows : rows?.plans ?? [];
      if (!list.length) {
        toast('Dosyada kayıt bulunamadı.', 'error');
        return;
      }

      const mapped = list.map(mapCurriculumRow).filter((row) => row.grade_level != null);
      if (!mapped.length) {
        toast('Zorunlu "sinif / grade_level" sütunu bulunamadı.', 'error');
        return;
      }

      await curriculum.importPlans(mapped);
      toast(`${mapped.length} plan kaydı içe aktarıldı.`, 'success');
      await refreshPlans();
    } catch (error) {
      console.error(error);
      toast(`Yükleme başarısız: ${error.message}`, 'error');
    }
  }

  /**
   * MEB yıllık planı PDF olarak yüklendiğinde: pdf.js ile metni ayıklar (dosya
   * hiçbir yere kaydedilmez), ardından "Yıllık Plan Ayrıştırıcı" agent'ıyla
   * ünite/hafta/kazanım satırlarına dönüştürüp doğrudan içe aktarır.
   */
  async function handlePlanPdf(file) {
    const status = qs('#plan-pdf-status', root);
    const gradeLevel = Number(qs('#plan-pdf-grade', root).value);

    if (!hasApiKey()) {
      toast('PDF\'ten yıllık plan ayrıştırmak için önce "⚙️ API Ayarları" ile Anthropic anahtarınızı girin.', 'error');
      openApiSettingsModal();
      return;
    }

    status.textContent = '⏳ PDF metni ayıklanıyor…';
    try {
      const rawText = await extractPdfText(file, ({ page, totalPages }) => {
        status.textContent = `⏳ Sayfa ${page}/${totalPages} işleniyor…`;
      });

      if (!rawText) {
        status.textContent = '';
        toast('PDF içinden metin ayıklanamadı (taranmış görsel olabilir).', 'error');
        return;
      }

      status.textContent = '🤖 Yıllık Plan Ayrıştırıcı çalışıyor (ünite/hafta/kazanımlara bölünüyor)…';
      const rows = await parseCurriculumPlanText({ gradeLevel, rawText });

      if (!rows.length) {
        status.textContent = '';
        toast('Agent metinden hiçbir ünite/hafta satırı çıkaramadı. Metin PDF içinde biçim bozukluğu olabilir.', 'error');
        return;
      }

      await curriculum.importPlans(rows);
      const unitCount = new Set(rows.map((row) => row.unit_title)).size;
      status.textContent = `✅ "${file.name}" içinden ${rows.length} hafta / ${unitCount} ünite ayrıştırılıp içe aktarıldı.`;
      toast(`${rows.length} plan kaydı PDF'ten ayrıştırılıp içe aktarıldı.`, 'success');
      await refreshPlans();
    } catch (error) {
      console.error(error);
      status.textContent = '';
      toast(`Yıllık plan ayrıştırılamadı: ${error.message}`, 'error');
    }
  }

  async function refreshPlans() {
    const target = qs('#plan-table-body', root);
    const gradeValue = qs('#plan-grade-filter', root).value;
    const gradeLevel = gradeValue ? Number(gradeValue) : undefined;

    try {
      const plans = await curriculum.listPlans({ gradeLevel });
      qs('#plan-count', root).textContent = `${plans.length} kayıt`;

      if (!plans.length) {
        target.innerHTML = `<tr><td colspan="6" class="muted">Henüz plan yüklenmedi.</td></tr>`;
        return;
      }

      target.innerHTML = plans
        .map(
          (plan) => `
        <tr>
          <td>${esc(plan.grade_level)}</td>
          <td>${esc(plan.week_no ?? '—')}</td>
          <td>${esc(plan.unit_no ?? '—')}</td>
          <td>${esc(plan.unit_title ?? '—')}</td>
          <td>
            <ul class="outcome-list">
              ${(plan.learning_outcomes ?? [])
                .map((outcome) => `<li>${esc(outcome)}</li>`)
                .join('') || '<li class="muted">—</li>'}
            </ul>
          </td>
          <td>
            <button class="btn btn--sm btn--danger" data-delete-plan="${esc(plan.id)}">Sil</button>
          </td>
        </tr>`
        )
        .join('');

      target.querySelectorAll('[data-delete-plan]').forEach((button) =>
        button.addEventListener('click', async () => {
          await curriculum.deletePlan(button.dataset.deletePlan);
          toast('Plan kaydı silindi.');
          await refreshPlans();
        })
      );
    } catch (error) {
      console.error(error);
      target.innerHTML = `<tr><td colspan="6" class="muted">Yüklenemedi: ${esc(error.message)}</td></tr>`;
    }
  }

  /* ------------------------------ MEB kitap ------------------------------ */

  async function handlePdfFiles(files) {
    const file = files[0];
    const gradeLevel = Number(qs('#book-grade', root).value);
    const textarea = qs('#book-text', root);
    const status = qs('#pdf-extract-status', root);

    if (!gradeLevel) {
      toast('Önce sınıf seviyesi seçin.', 'error');
      return;
    }

    status.textContent = '⏳ PDF metni ayıklanıyor…';
    try {
      const text = await extractPdfText(file, ({ page, totalPages }) => {
        status.textContent = `⏳ Sayfa ${page}/${totalPages} işleniyor…`;
      });

      if (!text) {
        status.textContent = '';
        toast('PDF içinden metin ayıklanamadı (taranmış görsel olabilir).', 'error');
        return;
      }

      textarea.value = text;
      status.textContent = `✅ "${file.name}" içinden ${text.length.toLocaleString('tr-TR')} karakter ayıklandı. Gözden geçirip "Metni Kaydet" ile kaydedin.`;
      toast('PDF metni ayıklandı. PDF dosyasının kendisi kaydedilmedi.', 'success');
    } catch (error) {
      console.error(error);
      status.textContent = '';
      toast(`PDF ayıklanamadı: ${error.message}`, 'error');
    }
  }

  async function handleBookText(event) {
    event.preventDefault();
    const gradeLevel = Number(qs('#book-grade', root).value);
    const text = qs('#book-text', root).value.trim();

    if (!gradeLevel || !text) {
      toast('Sınıf seviyesi ve metin alanı zorunlu.', 'error');
      return;
    }

    try {
      await books.createBook({ grade_level: gradeLevel, extracted_text: text });
      qs('#book-text', root).value = '';
      qs('#pdf-extract-status', root).textContent = '';
      toast('Kitap metni kaydedildi.', 'success');
      await refreshBooks();
    } catch (error) {
      console.error(error);
      toast(`Kaydedilemedi: ${error.message}`, 'error');
    }
  }

  async function refreshBooks() {
    const target = qs('#book-list', root);
    try {
      const list = await books.listBooks();
      if (!list.length) {
        target.innerHTML = `<div class="empty"><span class="empty__icon">📕</span><span>Henüz kitap kaydı yok.</span></div>`;
        return;
      }

      target.innerHTML = list
        .map(
          (book) => `
        <div class="material-row">
          <span class="pill pill--primary material-row__type">${esc(book.grade_level)}. sınıf</span>
          <div class="material-row__body">
            <div class="material-row__name">${
              book.pdf_url
                ? `<a href="${esc(book.pdf_url)}" target="_blank" rel="noopener">PDF dosyası</a>`
                : 'Metin kaydı'
            }</div>
            <div class="material-row__desc">${
              book.extracted_text
                ? `${esc(book.extracted_text.slice(0, 120))}…`
                : 'Metin henüz çıkarılmadı'
            }</div>
          </div>
          <span class="muted">${formatDate(book.created_at)}</span>
          <button class="btn btn--sm btn--danger" data-delete-book="${esc(book.id)}">Sil</button>
        </div>`
        )
        .join('');

      target.querySelectorAll('[data-delete-book]').forEach((button) =>
        button.addEventListener('click', async () => {
          await books.deleteBook(button.dataset.deleteBook);
          toast('Kitap kaydı silindi.');
          await refreshBooks();
        })
      );
    } catch (error) {
      console.error(error);
      target.innerHTML = `<div class="empty">Yüklenemedi: ${esc(error.message)}</div>`;
    }
  }
}

function gradeOptions(selected = '') {
  return [5, 6, 7, 8, 9, 10, 11, 12]
    .map(
      (grade) =>
        `<option value="${grade}" ${String(grade) === String(selected) ? 'selected' : ''}>${grade}. sınıf</option>`
    )
    .join('');
}

function template() {
  return `
    <section class="grid grid--2">
      <!-- ------------------------- Yıllık plan ------------------------- -->
      <article class="card">
        <div class="card__head">
          <div>
            <h2 class="card__title">📄 MEB Yıllık Planı</h2>
            <p class="card__desc">Temiz bir CSV/JSON'unuz varsa direkt yükleyin; elinizde yalnızca
              MEB'in dağıttığı PDF varsa aşağıdan sınıfı seçip aynı alana PDF olarak bırakın -
              Yıllık Plan Ayrıştırıcı agent'ı ünite/hafta/kazanımlara bölüp otomatik içe aktarır.</p>
          </div>
        </div>

        <div class="field">
          <label class="field__label" for="plan-pdf-grade">PDF yüklerken sınıf seviyesi</label>
          <select class="select" id="plan-pdf-grade">${gradeOptions(7)}</select>
          <span class="field__hint">Yalnızca PDF yüklerken kullanılır; CSV/JSON'da sınıf her satırda kendisi belirtilir.</span>
        </div>

        <div class="dropzone" id="plan-dropzone">
          <span class="dropzone__icon">⬆️</span>
          <span class="dropzone__title">Dosyayı sürükleyin veya seçin</span>
          <span class="dropzone__hint">.csv / .json (ücretsiz, anında) · .pdf (agent ile ayrıştırılır, Anthropic anahtarı gerekir)</span>
          <input type="file" accept=".csv,.json,text/csv,application/json,.pdf,application/pdf" />
        </div>
        <p class="field__hint" id="plan-pdf-status"></p>
      </article>

      <!-- -------------------------- MEB kitap -------------------------- -->
      <article class="card">
        <div class="card__head">
          <div>
            <h2 class="card__title">📕 MEB Ders Kitabı</h2>
            <p class="card__desc">PDF yükleyin - metni tarayıcınızda ayıklanır, dosyanın kendisi hiçbir yere kaydedilmez.</p>
          </div>
        </div>

        <form class="stack" id="book-form">
          <div class="field">
            <label class="field__label" for="book-grade">Sınıf seviyesi</label>
            <select class="select" id="book-grade">${gradeOptions(7)}</select>
          </div>

          <div class="dropzone" id="pdf-dropzone">
            <span class="dropzone__icon">📎</span>
            <span class="dropzone__title">PDF yükle (metin ayıklanır, dosya saklanmaz)</span>
            <span class="dropzone__hint">pdf.js ile tarayıcı içinde işlenir · veritabanına yalnızca metin yazılır</span>
            <input type="file" accept="application/pdf,.pdf" />
          </div>
          <p class="field__hint" id="pdf-extract-status"></p>

          <div class="field">
            <label class="field__label" for="book-text">Ayıklanan / girilecek metin</label>
            <textarea class="textarea" id="book-text" placeholder="PDF yükleyince metin otomatik burada belirir; isterseniz elle de yapıştırabilir/düzenleyebilirsiniz…"></textarea>
            <span class="field__hint">Kaydetmeden önce metni gözden geçirin, gerekirse düzeltin.</span>
          </div>

          <div class="form-actions">
            <button class="btn btn--primary" type="submit">Metni Kaydet</button>
          </div>
        </form>
      </article>
    </section>

    <!-- ------------------------ Yüklü kitaplar ------------------------- -->
    <section class="card">
      <div class="card__head">
        <h2 class="card__title">📚 Yüklü Kitap Kayıtları</h2>
      </div>
      <div class="stack" id="book-list"></div>
    </section>

    <!-- ------------------------- Plan tablosu -------------------------- -->
    <section class="card">
      <div class="card__head">
        <div>
          <h2 class="card__title">🗓️ Müfredat Kayıtları</h2>
          <p class="card__desc" id="plan-count">—</p>
        </div>
        <div class="field">
          <label class="field__label" for="plan-grade-filter">Sınıf</label>
          <select class="select" id="plan-grade-filter">
            <option value="">Tümü</option>
            ${gradeOptions()}
          </select>
        </div>
      </div>

      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr>
              <th>Sınıf</th>
              <th>Hafta</th>
              <th>Ünite</th>
              <th>Ünite Adı</th>
              <th>Kazanımlar</th>
              <th></th>
            </tr>
          </thead>
          <tbody id="plan-table-body">
            <tr><td colspan="6" class="muted">Yükleniyor…</td></tr>
          </tbody>
        </table>
      </div>
    </section>
  `;
}
