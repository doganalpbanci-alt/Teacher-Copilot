/**
 * bulkGeneratePanel.js - 📦 Toplu Ders Üret (Batch API)
 * ---------------------------------------------------------------------------
 * Ders Planla sekmesinin üçüncü modu. Dönem başında bir sınıfın tüm
 * müfredatını (veya elle yazılan bir ünite listesini) TEK bir toplu işte
 * (Anthropic Message Batches API) üretime sokar - normal fiyatın YARISINA
 * (%50 indirim) mal olur, karşılığında ANLIK değildir (iş arka planda
 * tamamlanır, dakikalar-24 saat sürebilir). Bu yüzden burada Otonom Ünite
 * Modu'ndaki AG-1/AG-2/AG-3 öz-düzeltme döngüsü YOKTUR - her ünite için
 * Tekli Ders'teki gibi tek atımda bir plan üretilir; kalite yetersizse daha
 * sonra Arşiv'den tek tek "Yeniden Üret" ile iyileştirilebilir.
 *
 * İş kaydı (batch id + hangi ünitelerin hangi custom_id'ye karşılık geldiği +
 * içe aktarım durumu) services/batchService.js ile localStorage'da tutulur ki
 * sayfa yenilense/tarayıcı kapatılsa bile iş takip edilebilsin.
 */

import { qs, esc, toast } from './dom.js';
import { submitLessonBatch, getLessonBatchStatus, fetchLessonBatchResults } from '../agentEngine.js';
import { hasApiKey } from '../services/apiKeyStore.js';
import { openApiSettingsModal } from './apiSettingsModal.js';
import * as batches from '../services/batchService.js';
import * as curriculum from '../services/curriculumService.js';
import * as lessons from '../services/lessonService.js';

const GRADES = [5, 6, 7, 8];

/**
 * Paneli verilen konteynerin içine render eder ve tüm davranışı bağlar.
 * @param {HTMLElement} root
 */
export function mountBulkGeneratePanel(root) {
  root.innerHTML = template();

  const gradeSelect = qs('#bulk-grade', root);
  const durationInput = qs('#bulk-duration', root);
  const unitsTextarea = qs('#bulk-units', root);
  const fillFromCurriculumBtn = qs('#bulk-fill-curriculum', root);
  const submitBtn = qs('#bulk-submit', root);
  const jobsContainer = qs('#bulk-jobs', root);

  fillFromCurriculumBtn.addEventListener('click', fillFromCurriculum);
  qs('#bulk-form', root).addEventListener('submit', handleSubmit);

  renderJobs();

  async function fillFromCurriculum() {
    const gradeLevel = Number(gradeSelect.value);
    fillFromCurriculumBtn.disabled = true;
    fillFromCurriculumBtn.textContent = '⏳ Yükleniyor…';
    try {
      const plans = await curriculum.listPlans({ gradeLevel });
      const units = [...new Set(plans.map((p) => p.unit_title).filter(Boolean))];
      if (!units.length) {
        toast('Bu sınıf için müfredat tablosunda ünite bulunamadı.', 'error');
        return;
      }
      unitsTextarea.value = units.join('\n');
      toast(`${units.length} ünite müfredattan dolduruldu.`, 'success');
    } catch (error) {
      console.error(error);
      toast(`Müfredat yüklenemedi: ${error.message}`, 'error');
    } finally {
      fillFromCurriculumBtn.disabled = false;
      fillFromCurriculumBtn.textContent = '📖 Müfredattan Doldur';
    }
  }

  async function outcomesForUnit(gradeLevel, unitTitle, curriculumPlans) {
    return [
      ...new Set(
        curriculumPlans
          .filter((p) => p.grade_level === gradeLevel && p.unit_title === unitTitle)
          .flatMap((p) => p.learning_outcomes ?? [])
      ),
    ];
  }

  async function handleSubmit(event) {
    event.preventDefault();

    const gradeLevel = Number(gradeSelect.value);
    const duration = Number(durationInput.value) || 40;
    const unitTitles = unitsTextarea.value
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

    if (!unitTitles.length) {
      toast('Lütfen en az bir ünite/konu girin (her satıra bir tane).', 'error');
      return;
    }
    if (!hasApiKey()) {
      toast('Önce sağ üstteki "⚙️ API Ayarları" ile Anthropic anahtarınızı girin.', 'error');
      openApiSettingsModal();
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = '⏳ Toplu iş gönderiliyor…';

    try {
      const curriculumPlans = await curriculum.listPlans({ gradeLevel }).catch(() => []);
      const items = await Promise.all(
        unitTitles.map(async (unitTitle, index) => ({
          customId: `unit-${index}-${Date.now()}`,
          unitTitle,
          input: {
            gradeLevel,
            unitTitle,
            duration,
            learningOutcomes: await outcomesForUnit(gradeLevel, unitTitle, curriculumPlans),
          },
        }))
      );

      const batch = await submitLessonBatch(items.map(({ customId, input }) => ({ customId, input })));

      batches.saveBatch({
        id: batch.id,
        createdAt: batch.createdAt || new Date().toISOString(),
        gradeLevel,
        duration,
        items: items.map(({ customId, unitTitle }) => ({ customId, unitTitle, status: 'pending' })),
        processingStatus: batch.processingStatus,
      });

      unitsTextarea.value = '';
      toast(
        `📦 Toplu iş gönderildi (${items.length} ders). Arka planda işlenecek - durumu aşağıdan takip edebilirsiniz, sayfayı kapatabilirsiniz.`,
        'success'
      );
      renderJobs();
    } catch (error) {
      console.error(error);
      toast(`Toplu iş gönderilemedi: ${error.message}`, 'error');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = '📦 Toplu Üret';
    }
  }

  function renderJobs() {
    const jobs = batches.listBatches();
    if (!jobs.length) {
      jobsContainer.innerHTML = `
        <div class="empty">
          <span class="empty__icon">📦</span>
          <span>Henüz toplu iş yok</span>
          <span class="muted">Yukarıdaki formla bir toplu üretim başlattığınızda burada görünecek.</span>
        </div>`;
      return;
    }
    jobsContainer.innerHTML = jobs.map(jobCardHTML).join('');
    jobs.forEach((job) => {
      qs(`[data-refresh="${job.id}"]`, jobsContainer)?.addEventListener('click', () => handleRefresh(job.id));
      qs(`[data-import="${job.id}"]`, jobsContainer)?.addEventListener('click', () => handleImport(job.id));
    });
  }

  async function handleRefresh(batchId) {
    const btn = qs(`[data-refresh="${batchId}"]`, jobsContainer);
    if (btn) {
      btn.disabled = true;
      btn.textContent = '⏳ Kontrol ediliyor…';
    }
    try {
      const status = await getLessonBatchStatus(batchId);
      const job = batches.getBatch(batchId);
      if (!job) return;
      job.processingStatus = status.processingStatus;
      job.requestCounts = status.requestCounts;
      batches.saveBatch(job);
      toast(
        status.processingStatus === 'ended'
          ? '✅ Toplu iş tamamlandı - sonuçları içe aktarabilirsiniz.'
          : `⏳ Hâlâ işleniyor (${status.requestCounts?.processing ?? '?'} bekliyor).`,
        status.processingStatus === 'ended' ? 'success' : undefined
      );
    } catch (error) {
      console.error(error);
      toast(`Durum kontrol edilemedi: ${error.message}`, 'error');
    } finally {
      renderJobs();
    }
  }

  async function handleImport(batchId) {
    const btn = qs(`[data-import="${batchId}"]`, jobsContainer);
    if (btn) {
      btn.disabled = true;
      btn.textContent = '⏳ İçe aktarılıyor…';
    }
    try {
      const job = batches.getBatch(batchId);
      if (!job) return;

      const results = await fetchLessonBatchResults(batchId);
      const resultByCustomId = new Map(results.map((r) => [r.customId, r]));

      let succeeded = 0;
      let failed = 0;

      for (const item of job.items) {
        if (item.status === 'imported') continue; // zaten içe aktarılmış, tekrar kaydetme
        const result = resultByCustomId.get(item.customId);
        if (!result) {
          item.status = 'errored';
          item.error = 'Sonuç bulunamadı.';
          failed += 1;
          continue;
        }
        if (result.status !== 'succeeded') {
          item.status = 'errored';
          item.error = result.error || `Durum: ${result.status}`;
          failed += 1;
          continue;
        }
        try {
          const plan = result.plan;
          const saved = await lessons.createLesson({
            title: plan.title,
            grade_level: job.gradeLevel,
            unit_title: item.unitTitle,
            duration: job.duration,
            presentation_flow: plan,
            listening_script: plan.practice.reading_listening_task || null,
            game_data: { recommended_hub_game: plan.wrap_up_hub.recommended_hub_game || null },
          });
          item.status = 'imported';
          item.lessonId = saved.id;
          succeeded += 1;
        } catch (error) {
          item.status = 'errored';
          item.error = error.message;
          failed += 1;
        }
      }

      job.importedAt = new Date().toISOString();
      batches.saveBatch(job);

      toast(
        failed
          ? `${succeeded} ders kaydedildi, ${failed} tanesi başarısız oldu (aşağıda görebilirsiniz).`
          : `✅ ${succeeded} ders başarıyla Arşiv'e kaydedildi.`,
        failed ? 'error' : 'success'
      );
    } catch (error) {
      console.error(error);
      toast(`Sonuçlar içe aktarılamadı: ${error.message}`, 'error');
    } finally {
      renderJobs();
    }
  }
}

function jobCardHTML(job) {
  const total = job.items.length;
  const imported = job.items.filter((i) => i.status === 'imported').length;
  const errored = job.items.filter((i) => i.status === 'errored').length;
  const isEnded = job.processingStatus === 'ended';
  const allImported = imported + errored === total && total > 0;

  const statusPill = isEnded
    ? `<span class="pill pill--accent">✅ Tamamlandı</span>`
    : `<span class="pill pill--warn">⏳ ${job.processingStatus === 'canceling' ? 'İptal ediliyor' : 'İşleniyor'}</span>`;

  const itemsList = job.items
    .map((item) => {
      const icon = item.status === 'imported' ? '✅' : item.status === 'errored' ? '⚠️' : '⏳';
      const note = item.status === 'errored' && item.error ? ` - ${esc(item.error)}` : '';
      return `<li>${icon} ${esc(item.unitTitle)}${note}</li>`;
    })
    .join('');

  return `
    <article class="card">
      <div class="card__head">
        <div>
          <h3 class="card__title">${job.gradeLevel}. sınıf - ${total} ders</h3>
          <p class="card__desc">${new Date(job.createdAt).toLocaleString('tr-TR')} · Batch ID: <code>${esc(job.id)}</code></p>
        </div>
        ${statusPill}
      </div>
      <ul class="stack" style="margin: 0; padding-left: 1.1rem;">${itemsList}</ul>
      <div class="form-actions">
        ${!isEnded ? `<button class="btn btn--sm" type="button" data-refresh="${job.id}">🔄 Durumu Kontrol Et</button>` : ''}
        ${isEnded && !allImported ? `<button class="btn btn--primary btn--sm" type="button" data-import="${job.id}">📥 Sonuçları İçe Aktar</button>` : ''}
        ${allImported ? `<span class="muted">${new Date(job.importedAt).toLocaleString('tr-TR')} tarihinde içe aktarıldı.</span>` : ''}
      </div>
    </article>`;
}

function template() {
  return `
    <div class="studio-layout">
      <article class="card">
        <div class="card__head">
          <div>
            <h2 class="card__title">📦 Toplu Ders Üret</h2>
            <p class="card__desc">
              Birden fazla dersi TEK bir toplu işte üretir - Anthropic'in Batch API'si sayesinde
              normal fiyatın <strong>yarısına</strong> mal olur. Karşılığında sonuç ANLIK gelmez:
              iş arka planda tamamlanır (genelde birkaç dakika, en fazla 24 saat) - sayfayı
              kapatabilirsiniz, iş kaydı bu tarayıcıda saklanır.
            </p>
          </div>
        </div>

        <div class="alert alert--warn">
          <span class="alert__icon">ℹ️</span>
          <span>
            Bu modda Otonom Ünite Modu'ndaki 3 ajanlı öz-düzeltme döngüsü YOKTUR - her ders
            Tekli Ders'teki gibi tek atımda üretilir. Beğenmediğiniz bir dersi daha sonra
            Arşiv'den tek tek "Yeniden Üret" ile iyileştirebilirsiniz.
          </span>
        </div>

        <form class="stack" id="bulk-form">
          <div class="form-row">
            <div class="field">
              <label class="field__label" for="bulk-grade">Sınıf seviyesi</label>
              <select class="select" id="bulk-grade">
                ${GRADES.map((g) => `<option value="${g}" ${g === 7 ? 'selected' : ''}>${g}. sınıf</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label class="field__label" for="bulk-duration">Ders bloğu süresi (dk)</label>
              <input class="input" id="bulk-duration" type="number" min="20" max="120" step="5" value="40" />
            </div>
          </div>

          <div class="field">
            <label class="field__label" for="bulk-units">Üniteler / konular (her satıra bir tane)</label>
            <textarea class="textarea" id="bulk-units" rows="8" placeholder="Family Members&#10;Daily Routines&#10;At the Restaurant&#10;..."></textarea>
            <div class="row">
              <button class="btn btn--sm" type="button" id="bulk-fill-curriculum">📖 Müfredattan Doldur</button>
            </div>
          </div>

          <div class="form-actions">
            <button class="btn btn--primary btn--block" type="submit" id="bulk-submit">📦 Toplu Üret</button>
          </div>
        </form>
      </article>
    </div>

    <div class="stack" id="bulk-jobs" style="margin-top: var(--space-4);"></div>
  `;
}
