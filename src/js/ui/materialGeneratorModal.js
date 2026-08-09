/**
 * materialGeneratorModal.js
 * ---------------------------------------------------------------------------
 * Ders planı kartındaki 4 materyal üretim butonu (🎮 oyun / 🎧 dinleme /
 * 🖼️ ders sunumu / 📝 worksheet) için paylaşılan modal. Her üretici kendi
 * içeriğini render eder; ortak olan modal iskeleti, "materials" tablosuna
 * kaydetme ve JSON dışa aktarma burada toplanır.
 *
 * GÜVENLİK: Agent'ın ürettiği oyun/sunum kodu (HTML/JS), `allow-same-origin`
 * OLMADAN yalnızca `sandbox="allow-scripts"` ile bir iframe'de çalıştırılır.
 * Bu, üretilen kodu opak (unique) bir origin'e hapseder; ana sayfanın
 * localStorage'ına (Anthropic anahtarı dahil) veya DOM'una erişemez.
 *
 * MATERYAL DENETÇİSİ: game/worksheet/slide üreticilerinin her biri, agentEngine.js
 * içinde deterministik (LLM'siz) bir doğrulama + en fazla 3 denemelik otomatik
 * yeniden üretim döngüsünden geçer (bkz. validateGameHtml/validateSlideHtml/
 * generateWorksheet). Sonuç, `qaBadgeHTML` ile küçük bir rozet olarak gösterilir.
 */

import { qs, esc, toast } from './dom.js';
import { downloadJSON, slugify } from '../utils/download.js';
import {
  generateGameCode,
  generateListeningMaterial,
  generateSlidePresentation,
  generateWorksheet,
  GAME_TYPE_LABELS,
} from '../agentEngine.js';
import { createMaterial } from '../services/materialService.js';

let modalEl = null;

/**
 * Üç üretici de aynı modal gövdesini (module-level `body`) paylaşır. Kullanıcı
 * bir üretim devam ederken modalı kapatıp BAŞKA bir üretici açarsa, eski
 * üretimin async sonucu geldiğinde artık ekranda olanı ezmemesi için her
 * `openModal()` çağrısı yeni bir token alır; yalnızca en güncel token'a sahip
 * oturum `body.innerHTML`'i güncelleyebilir.
 */
let activeToken = 0;

function ensureModal() {
  if (modalEl) return modalEl;

  document.body.insertAdjacentHTML('beforeend', shellTemplate());
  modalEl = qs('#material-gen-modal');

  modalEl.addEventListener('click', (event) => {
    if (event.target === modalEl) closeModal();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && modalEl.classList.contains('is-open')) closeModal();
  });
  qs('#material-gen-close', modalEl).addEventListener('click', closeModal);

  return modalEl;
}

function closeModal() {
  modalEl?.classList.remove('is-open');
}

function openModal(titleText) {
  const modal = ensureModal();
  qs('#material-gen-title', modal).textContent = titleText;
  const body = qs('#material-gen-body', modal);
  modal.classList.add('is-open');
  const token = ++activeToken;
  return { body, token, isStale: () => token !== activeToken };
}

// ===========================================================================
// 🎮 HTML5 Oyun Kodu Üret
// ===========================================================================

/**
 * @param {object} plan normalizePlan() çıktısı
 * @param {{ gradeLevel: number, unitTitle: string, duration: number }} meta
 * @param {() => string|null} getLessonId kaydedilmişse mevcut ders id'sini döner
 */
export function openGameGeneratorModal(plan, meta, getLessonId) {
  const { body, isStale } = openModal('🎮 HTML5 Oyun Kodu Üret');
  renderSelector();

  function renderSelector() {
    const hasVocab = plan.presentation.target_vocab.length > 0;
    body.innerHTML = `
      <p class="modal__desc">Hedef kelimeler: <strong>${esc(plan.presentation.target_vocab.join(', ') || '—')}</strong></p>
      ${
        hasVocab
          ? ''
          : `<div class="alert alert--warn">
              <span class="alert__icon">⚠️</span>
              <span>Bu ders planında hedef kelime listesi boş. Oyun yine de üretilebilir ama kalitesi
              düşük olabilir - dilerseniz önce ders planını düzenleyip birkaç kelime ekleyin.</span>
            </div>`
      }
      <div class="field">
        <label class="field__label" for="game-gen-type">Oyun türü</label>
        <select class="select" id="game-gen-type">
          ${Object.entries(GAME_TYPE_LABELS)
            .map(([value, label]) => `<option value="${esc(value)}">${esc(label)}</option>`)
            .join('')}
        </select>
      </div>
      <div class="form-actions">
        <button class="btn btn--primary" type="button" id="game-gen-start">🪄 Oyunu Üret</button>
      </div>`;

    qs('#game-gen-start', body).addEventListener('click', () => {
      const gameType = qs('#game-gen-type', body).value;
      runGeneration(gameType);
    });
  }

  async function runGeneration(gameType) {
    body.innerHTML = loadingHTML('Oyun kodu üretiliyor… (biraz uzun sürebilir)');
    let game;
    try {
      game = await generateGameCode({ plan, gradeLevel: meta.gradeLevel, gameType });
    } catch (error) {
      if (isStale()) return; // kullanıcı bu arada modalı kapatıp başka bir üretici açtı
      console.error(error);
      body.innerHTML = errorHTML(error.message);
      qs('#material-gen-retry', body).addEventListener('click', renderSelector);
      return;
    }
    if (isStale()) return;
    if (!game.html) {
      body.innerHTML = errorHTML('Agent oyun kodu üretmedi. Lütfen tekrar deneyin.');
      qs('#material-gen-retry', body).addEventListener('click', renderSelector);
      return;
    }
    renderResult(game);
  }

  function renderResult(game) {
    body.innerHTML = `
      <div class="stack">
        <div class="row">
          <span class="pill pill--accent">${esc(GAME_TYPE_LABELS[game.game_type] || game.game_type)}</span>
          <span class="muted">${esc(game.title)}</span>
        </div>
        ${qaBadgeHTML(game.qa)}
        <div class="game-preview">
          <iframe sandbox="allow-scripts" srcdoc="${esc(game.html)}" title="Oyun önizleme"></iframe>
        </div>
        <div class="form-actions">
          <button class="btn" type="button" id="game-gen-retry">🔁 Yeniden Üret</button>
          <button class="btn btn--primary" type="button" id="game-gen-save">💾 Materyale Kaydet</button>
          <button class="btn" type="button" id="game-gen-export">⬇️ JSON Dışa Aktar</button>
        </div>
      </div>`;

    qs('#game-gen-retry', body).addEventListener('click', renderSelector);
    qs('#game-gen-save', body).addEventListener('click', (event) =>
      handleSaveMaterial(event.target, 'GAME', game, getLessonId)
    );
    qs('#game-gen-export', body).addEventListener('click', () =>
      downloadJSON(game, `oyun-${slugify(plan.title)}.json`)
    );
  }
}

// ===========================================================================
// 🎧 Listening Metni Üret
// ===========================================================================

/**
 * @param {object} plan
 * @param {{ gradeLevel: number, unitTitle: string, duration: number }} meta
 * @param {() => string|null} getLessonId
 */
export function openListeningGeneratorModal(plan, meta, getLessonId) {
  const { body, isStale } = openModal('🎧 Listening Metni Üret');
  runGeneration();

  async function runGeneration() {
    body.innerHTML = loadingHTML('Dinleme materyali üretiliyor…');
    try {
      const material = await generateListeningMaterial({ plan, gradeLevel: meta.gradeLevel });
      if (isStale()) return;
      renderResult(material);
    } catch (error) {
      if (isStale()) return;
      console.error(error);
      body.innerHTML = errorHTML(error.message);
      qs('#material-gen-retry', body).addEventListener('click', runGeneration);
    }
  }

  function renderResult(material) {
    body.innerHTML = `
      <div class="stack">
        <p class="muted">${esc(material.scenario)}</p>

        <div class="field">
          <span class="field__label">📖 Öğretmen Okuma Pasajı</span>
          <blockquote class="passage-box">${esc(material.teacher_passage)}</blockquote>
        </div>

        <div class="field">
          <span class="field__label">❓ Okuduğunu Anlama Soruları</span>
          <ol class="timeline-step__list">
            ${material.comprehension_questions.map((q) => `<li>${esc(q)}</li>`).join('')}
          </ol>
        </div>

        <div class="form-actions">
          <button class="btn" type="button" id="listening-gen-retry">🔁 Yeniden Üret</button>
          <button class="btn btn--primary" type="button" id="listening-gen-save">💾 Materyale Kaydet</button>
          <button class="btn" type="button" id="listening-gen-export">⬇️ JSON Dışa Aktar</button>
        </div>
      </div>`;

    qs('#listening-gen-retry', body).addEventListener('click', runGeneration);
    qs('#listening-gen-save', body).addEventListener('click', (event) =>
      handleSaveMaterial(event.target, 'LISTENING', material, getLessonId)
    );
    qs('#listening-gen-export', body).addEventListener('click', () =>
      downloadJSON(material, `listening-${slugify(plan.title)}.json`)
    );
  }
}

// ===========================================================================
// 🖼️ Ders Sunumu (Slayt Gösterisi) Üret
// ===========================================================================

/**
 * @param {object} plan
 * @param {{ gradeLevel: number, unitTitle: string, duration: number }} meta
 * @param {() => string|null} getLessonId
 */
export function openSlidePresentationModal(plan, meta, getLessonId) {
  const { body, isStale } = openModal('🖼️ Ders Sunumu Üret');
  runGeneration();

  async function runGeneration() {
    body.innerHTML = loadingHTML('Görsel slayt sunumu üretiliyor… (biraz uzun sürebilir)');
    try {
      const slides = await generateSlidePresentation({ plan, gradeLevel: meta.gradeLevel });
      if (isStale()) return;
      if (!slides.html) {
        body.innerHTML = errorHTML('Agent sunum kodu üretmedi. Lütfen tekrar deneyin.');
        qs('#material-gen-retry', body).addEventListener('click', runGeneration);
        return;
      }
      renderResult(slides);
    } catch (error) {
      if (isStale()) return;
      console.error(error);
      body.innerHTML = errorHTML(error.message);
      qs('#material-gen-retry', body).addEventListener('click', runGeneration);
    }
  }

  function renderResult(slides) {
    body.innerHTML = `
      <div class="stack">
        <div class="row">
          <span class="pill pill--accent">${esc(slides.slide_count)} slayt</span>
          <span class="muted">${esc(slides.title)}</span>
        </div>
        ${qaBadgeHTML(slides.qa)}
        <div class="game-preview">
          <iframe sandbox="allow-scripts" srcdoc="${esc(slides.html)}" title="Sunum önizleme"></iframe>
        </div>
        <div class="form-actions">
          <button class="btn" type="button" id="slide-gen-retry">🔁 Yeniden Üret</button>
          <button class="btn" type="button" id="slide-gen-present">🖥️ Tam Ekran Sun</button>
          <button class="btn btn--primary" type="button" id="slide-gen-save">💾 Materyale Kaydet</button>
          <button class="btn" type="button" id="slide-gen-export">⬇️ JSON Dışa Aktar</button>
        </div>
      </div>`;

    qs('#slide-gen-retry', body).addEventListener('click', runGeneration);
    qs('#slide-gen-present', body).addEventListener('click', () => openHtmlFullscreen(slides.html));
    qs('#slide-gen-save', body).addEventListener('click', (event) =>
      handleSaveMaterial(event.target, 'SLIDE', slides, getLessonId)
    );
    qs('#slide-gen-export', body).addEventListener('click', () =>
      downloadJSON(slides, `sunum-${slugify(plan.title)}.json`)
    );
  }
}

// ===========================================================================
// 📝 Worksheet Üret
// ===========================================================================

/**
 * @param {object} plan
 * @param {{ gradeLevel: number, unitTitle: string, duration: number }} meta
 * @param {() => string|null} getLessonId
 */
export function openWorksheetGeneratorModal(plan, meta, getLessonId) {
  const { body, isStale } = openModal('📝 Worksheet Üret');
  runGeneration();

  async function runGeneration() {
    body.innerHTML = loadingHTML('Çalışma kağıdı üretiliyor…');
    try {
      const worksheet = await generateWorksheet({ plan, gradeLevel: meta.gradeLevel });
      if (isStale()) return;
      renderResult(worksheet);
    } catch (error) {
      if (isStale()) return;
      console.error(error);
      body.innerHTML = errorHTML(error.message);
      qs('#material-gen-retry', body).addEventListener('click', runGeneration);
    }
  }

  function renderResult(worksheet) {
    body.innerHTML = `
      <div class="stack">
        ${qaBadgeHTML(worksheet.qa)}
        <div class="worksheet-preview">
          <h3 class="worksheet-preview__title">${esc(worksheet.title)}</h3>
          ${
            worksheet.student_instructions
              ? `<p class="worksheet-preview__hint">${esc(worksheet.student_instructions)}</p>`
              : ''
          }
          ${worksheet.sections
            .map(
              (section) => `
            <div class="worksheet-preview__section">
              <h4>${esc(section.heading)}</h4>
              ${section.instructions ? `<p class="muted">${esc(section.instructions)}</p>` : ''}
              <ol>${section.items.map((item) => `<li>${esc(item)}</li>`).join('')}</ol>
            </div>`
            )
            .join('')}
        </div>

        ${
          worksheet.answer_key.length
            ? `<div class="field">
                <span class="field__label">🔑 Cevap Anahtarı (öğretmen için)</span>
                <ul class="timeline-step__list">
                  ${worksheet.answer_key.map((answer) => `<li>${esc(answer)}</li>`).join('')}
                </ul>
              </div>`
            : ''
        }

        <div class="form-actions">
          <button class="btn" type="button" id="worksheet-gen-retry">🔁 Yeniden Üret</button>
          <button class="btn" type="button" id="worksheet-gen-print">🖨️ Yazdır</button>
          <button class="btn btn--primary" type="button" id="worksheet-gen-save">💾 Materyale Kaydet</button>
          <button class="btn" type="button" id="worksheet-gen-export">⬇️ JSON Dışa Aktar</button>
        </div>
      </div>`;

    qs('#worksheet-gen-retry', body).addEventListener('click', runGeneration);
    qs('#worksheet-gen-print', body).addEventListener('click', () => printWorksheet(worksheet, meta));
    qs('#worksheet-gen-save', body).addEventListener('click', (event) =>
      handleSaveMaterial(event.target, 'WORKSHEET', worksheet, getLessonId)
    );
    qs('#worksheet-gen-export', body).addEventListener('click', () =>
      downloadJSON(worksheet, `worksheet-${slugify(plan.title)}.json`)
    );
  }
}

/** Worksheet'i, ana sayfanın print stilini bozmadan, gizli bir iframe üzerinden yazdırır. */
function printWorksheet(worksheet, meta) {
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);

  iframe.srcdoc = worksheetPrintHTML(worksheet, meta);
  iframe.addEventListener('load', () => {
    iframe.contentWindow.focus();
    iframe.contentWindow.print();
    setTimeout(() => iframe.remove(), 1000);
  });
}

function worksheetPrintHTML(worksheet, meta) {
  const metaLine = [meta.gradeLevel ? `${esc(meta.gradeLevel)}. sınıf` : '', meta.unitTitle ? esc(meta.unitTitle) : '']
    .filter(Boolean)
    .join(' · ');

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${esc(worksheet.title)}</title>
<style>
  body { font-family: 'Trebuchet MS', 'Segoe UI', sans-serif; color: #1f2933; padding: 28px; }
  h1 { font-size: 21px; margin: 0 0 4px; }
  .meta { color: #6b7280; font-size: 12px; margin-bottom: 18px; }
  .name-line { font-size: 13px; margin-bottom: 20px; }
  .name-line span { display: inline-block; min-width: 160px; border-bottom: 1px solid #9ca3af; margin: 0 18px 0 6px; }
  .hint { font-size: 13px; margin-bottom: 16px; }
  .section { margin-bottom: 22px; page-break-inside: avoid; }
  .section h2 { font-size: 15px; border-bottom: 2px solid #1f2933; padding-bottom: 4px; margin-bottom: 8px; }
  .section p { font-size: 12px; color: #4b5563; margin: 0 0 6px; }
  .section ol { margin: 0; padding-left: 20px; font-size: 13px; line-height: 1.9; }
</style></head>
<body>
  <h1>${esc(worksheet.title)}</h1>
  ${metaLine ? `<div class="meta">${metaLine}</div>` : ''}
  <div class="name-line">İsim: <span></span> Tarih: <span></span></div>
  ${worksheet.student_instructions ? `<p class="hint">${esc(worksheet.student_instructions)}</p>` : ''}
  ${worksheet.sections
    .map(
      (section) => `
    <div class="section">
      <h2>${esc(section.heading)}</h2>
      ${section.instructions ? `<p>${esc(section.instructions)}</p>` : ''}
      <ol>${section.items.map((item) => `<li>${esc(item)}</li>`).join('')}</ol>
    </div>`
    )
    .join('')}
</body></html>`;
}

// ===========================================================================
// 👁️ Kayıtlı Materyali Görüntüle/Oynat (Hub'dan çağrılır)
// ===========================================================================

const VIEWER_TITLES = {
  GAME: '🎮 Oyunu Aç',
  WORKSHEET: '📝 Çalışma Kağıdı',
  LISTENING: '🎧 Dinleme Materyali',
  SLIDE: '🖼️ Ders Sunumu',
};

/**
 * Hub'da (veya başka bir yerde) daha önce kaydedilmiş bir materyali açıp
 * oynatır/görüntüler/yazdırır - `open*GeneratorModal` fonksiyonlarının aksine
 * yeniden üretmez, yalnızca `material.content`'i tipine göre render eder.
 * Bu, kaydedilen materyallerin Hub listesinden başka hiçbir yerde tekrar
 * AÇILAMADIĞI (yalnızca JSON önizleme/indirme vardı) bir eksikliği kapatır.
 * @param {{ id: string, type: 'GAME'|'WORKSHEET'|'LISTENING'|'SLIDE', content: object }} material
 */
export function openMaterialViewerModal(material) {
  const { body } = openModal(VIEWER_TITLES[material.type] || 'Materyal');
  const content = material.content || {};

  if (material.type === 'GAME') {
    if (!content.html) return renderMissingContent();
    body.innerHTML = `
      <div class="stack">
        <div class="row">
          <span class="pill pill--accent">${esc(GAME_TYPE_LABELS[content.game_type] || content.game_type || 'Oyun')}</span>
          <span class="muted">${esc(content.title || '')}</span>
        </div>
        <div class="game-preview">
          <iframe sandbox="allow-scripts" srcdoc="${esc(content.html)}" title="Oyun"></iframe>
        </div>
        <div class="form-actions">
          <button class="btn btn--primary" type="button" id="viewer-fullscreen">🖥️ Tam Ekran Aç</button>
          <button class="btn" type="button" id="viewer-export">⬇️ JSON Dışa Aktar</button>
        </div>
      </div>`;
    qs('#viewer-fullscreen', body).addEventListener('click', () => openHtmlFullscreen(content.html));
    qs('#viewer-export', body).addEventListener('click', () =>
      downloadJSON(content, `oyun-${slugify(content.title || 'materyal')}.json`)
    );
    return;
  }

  if (material.type === 'SLIDE') {
    if (!content.html) return renderMissingContent();
    body.innerHTML = `
      <div class="stack">
        <div class="row">
          <span class="pill pill--accent">${esc(content.slide_count ?? '')} slayt</span>
          <span class="muted">${esc(content.title || '')}</span>
        </div>
        <div class="game-preview">
          <iframe sandbox="allow-scripts" srcdoc="${esc(content.html)}" title="Sunum"></iframe>
        </div>
        <div class="form-actions">
          <button class="btn btn--primary" type="button" id="viewer-fullscreen">🖥️ Tam Ekran Sun</button>
          <button class="btn" type="button" id="viewer-export">⬇️ JSON Dışa Aktar</button>
        </div>
      </div>`;
    qs('#viewer-fullscreen', body).addEventListener('click', () => openHtmlFullscreen(content.html));
    qs('#viewer-export', body).addEventListener('click', () =>
      downloadJSON(content, `sunum-${slugify(content.title || 'materyal')}.json`)
    );
    return;
  }

  if (material.type === 'WORKSHEET') {
    if (!Array.isArray(content.sections)) return renderMissingContent();
    body.innerHTML = `
      <div class="stack">
        <div class="worksheet-preview">
          <h3 class="worksheet-preview__title">${esc(content.title || '')}</h3>
          ${
            content.student_instructions
              ? `<p class="worksheet-preview__hint">${esc(content.student_instructions)}</p>`
              : ''
          }
          ${content.sections
            .map(
              (section) => `
            <div class="worksheet-preview__section">
              <h4>${esc(section.heading)}</h4>
              ${section.instructions ? `<p class="muted">${esc(section.instructions)}</p>` : ''}
              <ol>${(section.items || []).map((item) => `<li>${esc(item)}</li>`).join('')}</ol>
            </div>`
            )
            .join('')}
        </div>
        ${
          content.answer_key?.length
            ? `<div class="field">
                <span class="field__label">🔑 Cevap Anahtarı (öğretmen için)</span>
                <ul class="timeline-step__list">
                  ${content.answer_key.map((answer) => `<li>${esc(answer)}</li>`).join('')}
                </ul>
              </div>`
            : ''
        }
        <div class="form-actions">
          <button class="btn btn--primary" type="button" id="viewer-print">🖨️ Yazdır</button>
          <button class="btn" type="button" id="viewer-export">⬇️ JSON Dışa Aktar</button>
        </div>
      </div>`;
    qs('#viewer-print', body).addEventListener('click', () => printWorksheet(content, {}));
    qs('#viewer-export', body).addEventListener('click', () =>
      downloadJSON(content, `worksheet-${slugify(content.title || 'materyal')}.json`)
    );
    return;
  }

  if (material.type === 'LISTENING') {
    if (!content.teacher_passage) return renderMissingContent();
    body.innerHTML = `
      <div class="stack">
        <p class="muted">${esc(content.scenario || '')}</p>
        <div class="field">
          <span class="field__label">📖 Öğretmen Okuma Pasajı</span>
          <blockquote class="passage-box">${esc(content.teacher_passage)}</blockquote>
        </div>
        <div class="field">
          <span class="field__label">❓ Okuduğunu Anlama Soruları</span>
          <ol class="timeline-step__list">
            ${(content.comprehension_questions || []).map((q) => `<li>${esc(q)}</li>`).join('')}
          </ol>
        </div>
        <div class="form-actions">
          <button class="btn btn--primary" type="button" id="viewer-export">⬇️ JSON Dışa Aktar</button>
        </div>
      </div>`;
    qs('#viewer-export', body).addEventListener('click', () =>
      downloadJSON(content, `listening-${slugify(content.title || 'materyal')}.json`)
    );
    return;
  }

  renderMissingContent();

  function renderMissingContent() {
    body.innerHTML = `
      <div class="stack">
        <div class="alert alert--warn"><span class="alert__icon">⚠️</span><span>Bu materyalin beklenen içeriği bulunamadı (eski/farklı bir formatta kaydedilmiş olabilir). Ham JSON'u aşağıdan indirebilirsiniz.</span></div>
        <div class="form-actions">
          <button class="btn" type="button" id="viewer-export">⬇️ JSON Dışa Aktar</button>
        </div>
      </div>`;
    qs('#viewer-export', body).addEventListener('click', () => downloadJSON(content, `materyal-${material.id}.json`));
  }
}

/** Verilen HTML'i (oyun/sunum), sınıfta akıllı tahtada kullanılmak üzere yeni bir sekmede açar. */
function openHtmlFullscreen(html) {
  const win = window.open('', '_blank');
  if (!win) return;
  win.document.open();
  win.document.write(html);
  win.document.close();
}

// ===========================================================================
// Paylaşılan yardımcılar
// ===========================================================================

async function handleSaveMaterial(button, type, content, getLessonId) {
  const lessonId = getLessonId?.() ?? null;
  const originalText = button.textContent;
  button.disabled = true;
  button.textContent = '⏳ Kaydediliyor…';

  try {
    await createMaterial({ lesson_id: lessonId, type, content });
    toast(
      lessonId
        ? 'Materyal kaydedildi ve derse bağlandı.'
        : 'Materyal kaydedildi (ders henüz Supabase\'e kaydedilmediği için bağlantısız).',
      'success'
    );
  } catch (error) {
    console.error(error);
    toast(`Materyal kaydedilemedi: ${error.message}`, 'error');
  } finally {
    button.disabled = false;
    button.textContent = originalText;
  }
}

/**
 * Deterministik Materyal Denetçisi (bkz. agentEngine.js validateGameHtml/
 * validateSlideHtml/generateWorksheet) sonucunu küçük bir rozet olarak gösterir.
 * `qa` olmayan (eski) materyaller için hiçbir şey render etmez.
 * @param {{ passed: boolean, attempts: number, problems: string[] }|undefined} qa
 */
function qaBadgeHTML(qa) {
  if (!qa) return '';
  if (qa.passed) {
    return `<div class="alert alert--ok"><span class="alert__icon">✅</span><span>Materyal Denetçisi kontrolünden geçti${
      qa.attempts > 1 ? ` (${qa.attempts}. denemede)` : ''
    }.</span></div>`;
  }
  return `<div class="alert alert--warn"><span class="alert__icon">⚠️</span><span>Materyal Denetçisi ${qa.attempts} denemeden sonra hâlâ şu sorun(lar)ı işaretledi, lütfen önizlemeyi elle kontrol edin: ${esc(
    qa.problems.join(' ')
  )}</span></div>`;
}

function loadingHTML(message) {
  return `
    <div class="empty">
      <span class="empty__icon">🪄</span>
      <span>${esc(message)}</span>
    </div>`;
}

function errorHTML(message) {
  return `
    <div class="stack">
      <div class="alert alert--warn"><span class="alert__icon">⚠️</span><span>${esc(message)}</span></div>
      <button class="btn" type="button" id="material-gen-retry">↩️ Geri Dön</button>
    </div>`;
}

function shellTemplate() {
  return `
    <div class="modal-overlay" id="material-gen-modal">
      <div class="modal modal--wide" role="dialog" aria-modal="true" aria-labelledby="material-gen-title">
        <div class="modal__head">
          <h2 class="modal__title" id="material-gen-title">Materyal Üretici</h2>
          <button class="icon-btn" type="button" id="material-gen-close" aria-label="Kapat">✕</button>
        </div>
        <div id="material-gen-body"></div>
      </div>
    </div>`;
}
