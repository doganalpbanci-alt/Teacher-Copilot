/**
 * agentThoughtStreamModal.js - 🧠 Canlı Ajan Akışı (Live Agent Mission Control)
 * ---------------------------------------------------------------------------
 * Otonom Ünite Modu'nun 3 aşamalı Multi-Agent Pipeline'ından (bkz.
 * agentEngine.js#runUnitPipeline) gelen `onEvent` çağrılarını, terminal
 * görünümlü, otomatik kayan bir panelde CANLI olarak gösterir.
 *
 * ÖNEMLİ: Buradaki satırlar SİMÜLASYON DEĞİLDİR - her satır, pipeline'ın o an
 * gerçekten yaptığı bir işe (bir OpenAI çağrısının başlaması/bitmesi, denetim
 * sonucu vb.) birebir karşılık gelir.
 */

import { qs, esc } from './dom.js';

const LEVEL_ICON = { info: '🔵', warn: '🟡', error: '🔴', success: '🟢' };

let modalEl = null;
let logContainer = null;

function ensureModal() {
  if (modalEl) return modalEl;

  document.body.insertAdjacentHTML('beforeend', shellTemplate());
  modalEl = qs('#thought-stream-modal');
  logContainer = qs('#thought-stream-log', modalEl);

  modalEl.addEventListener('click', (event) => {
    if (event.target === modalEl) closeThoughtStream();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && modalEl.classList.contains('is-open')) closeThoughtStream();
  });
  qs('#thought-stream-close', modalEl).addEventListener('click', closeThoughtStream);

  return modalEl;
}

/** Paneli açar ve günlüğü sıfırlar. @param {string} [title] */
export function openThoughtStream(title) {
  const modal = ensureModal();
  qs('#thought-stream-title', modal).textContent = title || '🧠 Canlı Ajan Akışı';
  logContainer.innerHTML = '';
  setStatus('⏳ Pipeline çalışıyor…', 'pill--warn');
  modal.classList.add('is-open');
}

/**
 * Pipeline'dan gelen tek bir olayı panele ekler.
 * @param {{ agent: string, label: string, level: 'info'|'warn'|'error'|'success', message: string }} event
 */
export function appendThoughtStreamLog(event) {
  if (!logContainer) return;
  const icon = LEVEL_ICON[event.level] || '⚪';

  const line = document.createElement('div');
  line.className = `thought-line thought-line--${event.level}`;
  line.innerHTML = `<span class="thought-line__tag">[${esc(event.agent)}: ${esc(event.label)}]</span> ${icon} <span class="thought-line__msg">${esc(event.message)}</span>`;
  logContainer.append(line);
  logContainer.scrollTop = logContainer.scrollHeight;
}

/** Pipeline bitince durum rozetini günceller (panel açık kalır). @param {boolean} success */
export function finishThoughtStream(success) {
  if (!modalEl) return;
  setStatus(success ? '✅ Tamamlandı' : '⚠️ Hata oluştu', success ? 'pill--accent' : 'pill--warn');
}

export function closeThoughtStream() {
  modalEl?.classList.remove('is-open');
}

function setStatus(text, pillClass) {
  const status = qs('#thought-stream-status', modalEl);
  status.textContent = text;
  status.className = `pill ${pillClass}`;
}

function shellTemplate() {
  return `
    <div class="modal-overlay" id="thought-stream-modal">
      <div class="modal modal--wide" role="dialog" aria-modal="true" aria-labelledby="thought-stream-title">
        <div class="modal__head">
          <div>
            <h2 class="modal__title" id="thought-stream-title">🧠 Canlı Ajan Akışı</h2>
            <p class="modal__desc">AG-1 → AG-2 → AG-3 pipeline'ının gerçek zamanlı ilerlemesi</p>
          </div>
          <div class="row">
            <span class="pill pill--warn" id="thought-stream-status">⏳ Bekleniyor…</span>
            <button class="icon-btn" type="button" id="thought-stream-close" aria-label="Kapat">✕</button>
          </div>
        </div>
        <div class="thought-terminal" id="thought-stream-log"></div>
      </div>
    </div>`;
}
