/**
 * autonomousUnitPanel.js - 🤖 Otonom Ünite Modu
 * ---------------------------------------------------------------------------
 * Ders Planla sekmesinin ikinci modu. Öğretmen ya sınıf+ünite seçer ya da tek
 * cümlelik serbest bir girdi yazar ("Yarın 8-A ile Friendship 3. derse
 * giriyoruz, geçen ders okumada zorlandılar"); agentEngine.runUnitPipeline()
 * 3 aşamalı Multi-Agent Pipeline'ı çalıştırır, ilerlemesi Canlı Ajan Akışı
 * panelinde gösterilir. Sonuç: ünitenin blok haritası + istenen bloğun tam
 * ders kartı (kaydet / dışa aktar / materyal üret - Studio ile aynı bileşen).
 */

import { qs, esc, toast } from './dom.js';
import { downloadJSON, slugify } from '../utils/download.js';
import { runUnitPipeline, modeForGrade, modeLabel } from '../agentEngine.js';
import { hasApiKey } from '../services/apiKeyStore.js';
import { openApiSettingsModal } from './apiSettingsModal.js';
import {
  openThoughtStream,
  appendThoughtStreamLog,
  finishThoughtStream,
} from './agentThoughtStreamModal.js';
import { renderLessonCardHTML } from './lessonCard.js';
import {
  openGameGeneratorModal,
  openListeningGeneratorModal,
  openSlidePresentationModal,
  openWorksheetGeneratorModal,
} from './materialGeneratorModal.js';
import * as curriculum from '../services/curriculumService.js';
import * as lessons from '../services/lessonService.js';
import { autoGenerateSlideForLesson } from '../services/autoMaterialService.js';

/**
 * 0, gerçek bir MEB sınıf seviyesi değil; "Yaz Okulu / 1-4. Sınıf Karma Grup"
 * için kullanılan bir sentinel değerdir (bkz. agentEngine.js#modeForGrade).
 * Bu seçildiğinde müfredat tablosu boş kalır - öğretmen "elle yazın" veya
 * 🤖 Otonom Asistan Girdisi ile serbest bir program teması girer.
 */
const GRADE_OPTIONS = [
  { value: 0, label: '🎈 Yaz Okulu (1-4. Sınıf Karma)' },
  { value: 5, label: '5. sınıf' },
  { value: 6, label: '6. sınıf' },
  { value: 7, label: '7. sınıf' },
  { value: 8, label: '8. sınıf' },
];

/**
 * Paneli verilen konteynerin içine render eder ve tüm davranışı bağlar.
 * @param {HTMLElement} root
 */
export function mountAutonomousUnitPanel(root) {
  root.innerHTML = template();

  const gradeSelect = qs('#auto-grade', root);
  const modeBadge = qs('#auto-mode-badge', root);
  const unitSelect = qs('#auto-unit', root);
  const manualUnitInput = qs('#auto-unit-manual', root);
  const freeformInput = qs('#auto-freeform', root);
  const submitBtn = qs('#auto-submit', root);
  const resultContainer = qs('#auto-result', root);

  let curriculumPlans = [];
  /** @type {{ blocks: object[], targetBlockNo: number, gradeLevel: number, unitTitle: string, mode: string, plan: object, fromCache: boolean, cachedLessonId?: string } | null} */
  let lastResult = null;
  /** blok no -> kaydedilmiş lesson id (materyal üretimini derse bağlamak için) */
  const savedLessonIdByBlock = new Map();
  /** Aynı anda iki pipeline çalışmasın (ana buton + blok stepper aynı sonuç panelini paylaşır). */
  let isRunning = false;
  /** Ana "Otonom Planla" butonuna tekrar basınca aynı ünitedeyse en son görüntülenen bloğa döner. */
  let lastViewed = null;

  gradeSelect.addEventListener('change', () => {
    updateModeBadge();
    loadUnits();
  });
  qs('#auto-form', root).addEventListener('submit', (event) => {
    event.preventDefault();
    const gradeLevel = Number(gradeSelect.value);
    const unitTitle = manualUnitInput.value.trim() || unitSelect.value;
    const sameContextAsLastView =
      lastViewed && lastViewed.gradeLevel === gradeLevel && lastViewed.unitTitle === unitTitle;
    runPipeline({ blockNo: sameContextAsLastView ? lastViewed.blockNo : undefined });
  });

  updateModeBadge();
  loadUnits();

  function updateModeBadge() {
    const mode = modeForGrade(Number(gradeSelect.value));
    modeBadge.textContent = modeLabel(mode);
    modeBadge.className = `pill ${mode === 'lgs_mastery' ? 'pill--primary' : 'pill--accent'}`;
    qs('#auto-summer-hint', root).hidden = mode !== 'summer_school';
  }

  async function loadUnits() {
    const gradeLevel = Number(gradeSelect.value);
    unitSelect.innerHTML = '<option value="">Yükleniyor…</option>';
    try {
      curriculumPlans = await curriculum.listPlans({ gradeLevel });
      const units = [...new Set(curriculumPlans.map((plan) => plan.unit_title).filter(Boolean))];
      unitSelect.innerHTML =
        `<option value="">— Ünite seçin —</option>` +
        units.map((unit) => `<option value="${esc(unit)}">${esc(unit)}</option>`).join('');
    } catch (error) {
      console.error(error);
      curriculumPlans = [];
      unitSelect.innerHTML = '<option value="">Yüklenemedi</option>';
    }
  }

  function outcomesForUnit(gradeLevel, unitTitle) {
    return [
      ...new Set(
        curriculumPlans
          .filter((plan) => plan.grade_level === gradeLevel && plan.unit_title === unitTitle)
          .flatMap((plan) => plan.learning_outcomes ?? [])
      ),
    ];
  }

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

  /** @param {{ blockNo?: number, forceRegenerate?: boolean }} override */
  async function runPipeline({ blockNo, forceRegenerate = false }) {
    if (isRunning) {
      toast('Bir pipeline zaten çalışıyor, lütfen tamamlanmasını bekleyin.', 'error');
      return;
    }

    const gradeLevel = Number(gradeSelect.value);
    const unitTitle = manualUnitInput.value.trim() || unitSelect.value;
    const freeform = freeformInput.value.trim();

    if (!unitTitle && !freeform) {
      toast('Lütfen bir ünite seçin/yazın veya otonom girdi cümlesi yazın.', 'error');
      return;
    }
    if (!hasApiKey()) {
      toast('Önce sağ üstteki "⚙️ API Ayarları" ile Anthropic anahtarınızı girin.', 'error');
      openApiSettingsModal();
      return;
    }

    isRunning = true;
    submitBtn.disabled = true;
    submitBtn.textContent = '⏳ Pipeline çalışıyor…';
    setStepperEnabled(false);
    openThoughtStream(`🧠 Canlı Ajan Akışı - ${unitTitle || freeform.slice(0, 40)}`);

    try {
      const learningOutcomes = unitTitle ? outcomesForUnit(gradeLevel, unitTitle) : [];
      const pastFeedback = await pastFeedbackFor(gradeLevel, unitTitle);

      const result = await runUnitPipeline({
        gradeLevel,
        unitTitle,
        freeformInput: freeform || undefined,
        blockNo,
        learningOutcomes,
        pastFeedback,
        findCachedBlock: lessons.findCachedBlock,
        onEvent: appendThoughtStreamLog,
        maxRevisions: 2,
        forceRegenerate,
      });

      finishThoughtStream(true);
      lastResult = result;
      renderResult();
      toast(
        result.fromCache
          ? 'Blok önbellekten yüklendi.'
          : `Blok üretildi${result.critique ? ` (Pedagoji Puanı: ${result.critique.score}/100)` : ''}.`,
        'success'
      );
    } catch (error) {
      console.error(error);
      finishThoughtStream(false);
      toast(`Pipeline hatası: ${error.message}`, 'error');
    } finally {
      isRunning = false;
      submitBtn.disabled = false;
      submitBtn.textContent = '🚀 Otonom Planla';
      setStepperEnabled(true);
    }
  }

  /**
   * Blok stepper + kart aksiyon butonlarını aktif/pasif yapar (bir pipeline
   * çalışırken tıklanmasın). Yeni bir blok arka planda üretilirken ekranda
   * hâlâ görünen ESKİ bloğun kopyala/dışa aktar/materyal üret butonları da
   * devre dışı bırakılır - aksi halde kullanıcı üretim bitmeden bu butonlara
   * basıp yanlış (eski) bloğun içeriğini kopyalayabilir/kaydedebilir/materyal
   * üretebilir (renderResult() bitince zaten yeni kartla değiştirilecekler).
   */
  function setStepperEnabled(enabled) {
    resultContainer.querySelectorAll('[data-block-no]').forEach((button) => {
      button.disabled = !enabled;
    });
    const regenerateBtn = qs('#auto-regenerate', resultContainer);
    if (regenerateBtn) regenerateBtn.disabled = !enabled;

    [
      '#btn-copy-plan',
      '#btn-export-plan',
      '#btn-gen-game',
      '#btn-gen-listening',
      '#btn-gen-visual',
      '#btn-gen-worksheet',
    ].forEach((selector) => {
      const button = qs(selector, resultContainer);
      if (button) button.disabled = !enabled;
    });

    // #btn-save-plan'ın "zaten kaydedildi" durumu kalıcı olmalı - is-saved
    // class'ı varsa üretim bitince tekrar aktif hale getirilmez.
    const saveBtn = qs('#btn-save-plan', resultContainer);
    if (saveBtn && !saveBtn.classList.contains('is-saved')) {
      saveBtn.disabled = !enabled;
    }
  }

  function renderResult() {
    const { blocks, targetBlockNo, gradeLevel, unitTitle, mode, plan, critique, fromCache, cachedLessonId } =
      lastResult;

    lastViewed = { gradeLevel, unitTitle, blockNo: targetBlockNo };
    const savedId = fromCache ? cachedLessonId : savedLessonIdByBlock.get(targetBlockNo) ?? null;

    resultContainer.innerHTML = `
      <article class="card">
        <div class="card__head">
          <div>
            <h2 class="card__title">🗺️ Ünite Blok Haritası</h2>
            <p class="card__desc">${esc(unitTitle)} · ${esc(gradeLevel)}. sınıf · ${esc(modeLabel(mode))}</p>
          </div>
          <button class="btn btn--sm" type="button" id="auto-regenerate">🔁 Bu Bloğu Yeniden Üret</button>
        </div>
        <div class="unit-stepper">
          ${blocks
            .map(
              (block) => `
            <button type="button" class="unit-stepper__item ${block.block_no === targetBlockNo ? 'is-active' : ''}" data-block-no="${block.block_no}">
              <span class="unit-stepper__no">${block.block_no}</span>
              <span class="unit-stepper__title">${esc(block.title)}</span>
            </button>`
            )
            .join('')}
        </div>
      </article>

      ${
        critique
          ? `<div class="alert ${critique.approved ? '' : 'alert--warn'}">
              <span class="alert__icon">${critique.approved ? '🟢' : '⚠️'}</span>
              <span>Pedagoji Puanı: <strong>${esc(critique.score)}/100</strong>${
                critique.issues.length ? ` · ${esc(critique.issues.join('; '))}` : ''
              }</span>
            </div>`
          : fromCache
            ? `<div class="alert"><span class="alert__icon">💾</span><span>Bu blok önbellekten yüklendi, agent çağrılmadı.</span></div>`
            : ''
      }

      <div id="auto-lesson-card"></div>
    `;

    qs('#auto-lesson-card', resultContainer).innerHTML = renderLessonCardHTML(plan, {
      gradeLevel,
      unitTitle: `${unitTitle} · ${targetBlockNo}. Ders`,
      duration: 40,
      mode,
    });

    resultContainer.querySelectorAll('[data-block-no]').forEach((button) =>
      button.addEventListener('click', () => {
        if (isRunning) return;
        const blockNo = Number(button.dataset.blockNo);
        if (blockNo === targetBlockNo) return;
        runPipeline({ blockNo });
      })
    );

    qs('#auto-regenerate', resultContainer).addEventListener('click', () => {
      if (isRunning) return;
      if (!confirm('Bu blok önbelleği yoksayılarak agent ile yeniden üretilecek. Devam edilsin mi?')) return;
      runPipeline({ blockNo: targetBlockNo, forceRegenerate: true });
    });

    const cardEl = qs('#auto-lesson-card', resultContainer);
    const saveBtn = qs('#btn-save-plan', cardEl);

    if (savedId) {
      saveBtn.textContent = '✅ Kaydedildi';
      saveBtn.disabled = true;
      saveBtn.classList.add('is-saved');
    } else {
      saveBtn.addEventListener('click', async () => {
        saveBtn.disabled = true;
        saveBtn.textContent = '⏳ Kaydediliyor…';
        try {
          const saved = await lessons.createLesson({
            title: plan.title,
            grade_level: gradeLevel,
            unit_title: unitTitle,
            block_no: targetBlockNo,
            duration: 40,
            presentation_flow: plan,
            listening_script: plan.practice.reading_listening_task || null,
            game_data: { recommended_hub_game: plan.wrap_up_hub.recommended_hub_game || null },
          });
          savedLessonIdByBlock.set(targetBlockNo, saved.id);

          // Yaz Okulu (Playful Summer School) modunda her dersin script'i zaten
          // bir slayt akışı vaat ediyor - öğretmen ayrıca hatırlayıp butona
          // basmasın diye sunum burada otomatik üretilip derse bağlanır.
          let slideNote = '';
          try {
            saveBtn.textContent = '⏳ Sunum hazırlanıyor…';
            const slide = await autoGenerateSlideForLesson({ lessonId: saved.id, plan, gradeLevel });
            if (slide) slideNote = ' + ders sunumu otomatik üretildi';
          } catch (slideError) {
            console.error(slideError);
            toast(`Ders kaydedildi ama sunum otomatik üretilemedi: ${slideError.message}. "🖼️ Ders Sunumu Üret" ile elle deneyebilirsiniz.`, 'error');
          }

          saveBtn.textContent = '✅ Kaydedildi';
          saveBtn.classList.add('is-saved');
          toast(`"${saved.title}" Supabase'e kaydedildi${slideNote}.`, 'success');
        } catch (error) {
          console.error(error);
          toast(`Kaydedilemedi: ${error.message}`, 'error');
          saveBtn.disabled = false;
          saveBtn.textContent = "💾 Supabase'e Kaydet";
        }
      });
    }

    qs('#btn-copy-plan', cardEl).addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(JSON.stringify(plan, null, 2));
        toast('JSON panoya kopyalandı.', 'success');
      } catch {
        toast('Kopyalama bu tarayıcıda desteklenmiyor.', 'error');
      }
    });
    qs('#btn-export-plan', cardEl).addEventListener('click', () =>
      downloadJSON(plan, `ders-plani-${slugify(plan.title)}-blok${targetBlockNo}.json`)
    );

    const getLessonId = () => savedLessonIdByBlock.get(targetBlockNo) ?? cachedLessonId ?? null;
    const meta = { gradeLevel, unitTitle, duration: 40 };
    qs('#btn-gen-game', cardEl).addEventListener('click', () => openGameGeneratorModal(plan, meta, getLessonId));
    qs('#btn-gen-listening', cardEl).addEventListener('click', () =>
      openListeningGeneratorModal(plan, meta, getLessonId)
    );
    qs('#btn-gen-visual', cardEl).addEventListener('click', () => openSlidePresentationModal(plan, meta, getLessonId));
    qs('#btn-gen-worksheet', cardEl).addEventListener('click', () =>
      openWorksheetGeneratorModal(plan, meta, getLessonId)
    );
  }
}

function template() {
  return `
    <div class="studio-layout">
      <article class="card">
        <div class="card__head">
          <div>
            <h2 class="card__title">🤖 Otonom Ünite Modu</h2>
            <p class="card__desc">3 ajan (Curriculum Planner → Content Generator → Pedagogical Critic) üniteyi bloklara bölüp, istediğiniz dersin planını denetleyerek üretir.</p>
          </div>
        </div>

        <form class="stack" id="auto-form">
          <div class="form-row">
            <div class="field">
              <label class="field__label" for="auto-grade">Sınıf seviyesi</label>
              <select class="select" id="auto-grade">
                ${GRADE_OPTIONS.map((o) => `<option value="${o.value}" ${o.value === 7 ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
              </select>
            </div>
            <div class="field">
              <label class="field__label">Pedagojik Mod</label>
              <span class="pill pill--accent" id="auto-mode-badge">—</span>
            </div>
          </div>

          <div class="alert" id="auto-summer-hint" hidden>
            <span class="alert__icon">🎈</span>
            <span>Yaz Okulu modunda MEB müfredatı YOKTUR - aşağıya konuyu elle yazın veya doğrudan
            🤖 Otonom Asistan Girdisi'ne programı anlatın (örn. <em>"4 farklı gün, her gün 2'şer ders,
            yaşları 1-4. sınıf arası karma bir grup, eğlenceli ve etkinlik tabanlı olsun, ilk derste
            tanışmaya yer verilsin"</em>) - agent gün/ders sayısını cümleden otomatik çıkarır.</span>
          </div>

          <div class="field">
            <label class="field__label" for="auto-unit">Ünite / Konu (müfredattan seç)</label>
            <select class="select" id="auto-unit"></select>
          </div>

          <div class="field">
            <label class="field__label" for="auto-unit-manual">…veya konuyu elle yazın</label>
            <input class="input" id="auto-unit-manual" placeholder="Örn: Friendship" />
          </div>

          <div class="field">
            <label class="field__label" for="auto-freeform">🤖 Otonom Asistan Girdisi</label>
            <textarea class="textarea" id="auto-freeform" rows="3" placeholder="Örn: Yarın 8-A ile Friendship 3. derse giriyoruz, geçen ders okumada zorlandılar"></textarea>
            <span class="field__hint">Doldurursanız sınıf/ünite/blok/bağlam otomatik çıkarılır ve yukarıdaki seçimlere göre önceliklidir.</span>
          </div>

          <div class="form-actions">
            <button class="btn btn--primary btn--block" type="submit" id="auto-submit">🚀 Otonom Planla</button>
          </div>
        </form>
      </article>

      <div class="stack" id="auto-result">
        <article class="card">
          <div class="empty">
            <span class="empty__icon">🤖</span>
            <span>Ünite blok haritası ve ders kartı burada görünecek</span>
            <span class="muted">Formu doldurup "Otonom Planla" ile başlayın; ilerlemeyi Canlı Ajan Akışı panelinden izleyin.</span>
          </div>
        </article>
      </div>
    </div>
  `;
}
