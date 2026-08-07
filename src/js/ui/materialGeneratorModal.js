/**
 * materialGeneratorModal.js
 * ---------------------------------------------------------------------------
 * Ders planı kartındaki 3 materyal üretim butonu (🎮 oyun / 🎧 dinleme /
 * 📺 görsel öneri) için paylaşılan modal. Her üretici kendi içeriğini
 * render eder; ortak olan modal iskeleti, "materials" tablosuna kaydetme ve
 * JSON dışa aktarma burada toplanır.
 *
 * GÜVENLİK: Agent'ın ürettiği oyun kodu (HTML/JS), `allow-same-origin`
 * OLMADAN yalnızca `sandbox="allow-scripts"` ile bir iframe'de çalıştırılır.
 * Bu, üretilen kodu opak (unique) bir origin'e hapseder; ana sayfanın
 * localStorage'ına (OpenAI anahtarı dahil) veya DOM'una erişemez.
 */

import { qs, esc, toast } from './dom.js';
import { downloadJSON, slugify } from '../utils/download.js';
import {
  generateGameCode,
  generateListeningMaterial,
  generateVisualSuggestions,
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
// 📺 Görsel & Materyal Önerisi
// ===========================================================================

/**
 * @param {object} plan
 * @param {{ gradeLevel: number, unitTitle: string, duration: number }} meta
 * @param {() => string|null} getLessonId
 */
export function openVisualGeneratorModal(plan, meta, getLessonId) {
  const { body, isStale } = openModal('📺 Görsel & Materyal Önerisi');
  runGeneration();

  async function runGeneration() {
    body.innerHTML = loadingHTML('Görsel/materyal önerileri hazırlanıyor…');
    try {
      const suggestions = await generateVisualSuggestions({ plan, gradeLevel: meta.gradeLevel });
      if (isStale()) return;
      renderResult(suggestions);
    } catch (error) {
      if (isStale()) return;
      console.error(error);
      body.innerHTML = errorHTML(error.message);
      qs('#material-gen-retry', body).addEventListener('click', runGeneration);
    }
  }

  function renderResult(suggestions) {
    body.innerHTML = `
      <div class="stack">
        <div class="field">
          <span class="field__label">🔍 Görsel Arama Sorguları</span>
          <div class="row">
            ${suggestions.search_queries
              .map(
                (query) => `
              <a class="pill pill--primary" href="https://www.google.com/search?tbm=isch&q=${encodeURIComponent(query)}"
                 target="_blank" rel="noopener noreferrer">${esc(query)} ↗</a>`
              )
              .join('')}
          </div>
        </div>

        <div class="field">
          <span class="field__label">🖍️ Tahta Etkinliği Önerileri</span>
          <ul class="timeline-step__list">
            ${suggestions.board_activities.map((activity) => `<li>${esc(activity)}</li>`).join('')}
          </ul>
        </div>

        <div class="form-actions">
          <button class="btn" type="button" id="visual-gen-retry">🔁 Yeniden Üret</button>
          <button class="btn btn--primary" type="button" id="visual-gen-save">💾 Materyale Kaydet</button>
          <button class="btn" type="button" id="visual-gen-export">⬇️ JSON Dışa Aktar</button>
        </div>
      </div>`;

    qs('#visual-gen-retry', body).addEventListener('click', runGeneration);
    qs('#visual-gen-save', body).addEventListener('click', (event) =>
      handleSaveMaterial(event.target, 'SLIDE', suggestions, getLessonId)
    );
    qs('#visual-gen-export', body).addEventListener('click', () =>
      downloadJSON(suggestions, `gorsel-oneri-${slugify(plan.title)}.json`)
    );
  }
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
