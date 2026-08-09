/**
 * apiSettingsModal.js - ⚙️ API Ayarları modalı
 * ---------------------------------------------------------------------------
 * Anthropic (Claude) API anahtarını (ve opsiyonel model adını) kullanıcıdan
 * alıp apiKeyStore üzerinden yalnızca bu tarayıcının localStorage'ına kaydeder.
 */

import { qs, toast } from './dom.js';
import { getApiKey, setApiKey, getModel, setModel, DEFAULT_MODEL } from '../services/apiKeyStore.js';

let modalEl = null;

/** Modalı açar (ilk çağrıda DOM'a ekler). */
export function openApiSettingsModal() {
  const modal = ensureModal();
  syncFields();
  modal.classList.add('is-open');
  qs('#api-key-input', modal).focus();
}

function ensureModal() {
  if (modalEl) return modalEl;

  document.body.insertAdjacentHTML('beforeend', template());
  modalEl = qs('#api-settings-modal');

  modalEl.addEventListener('click', (event) => {
    if (event.target === modalEl) closeModal();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && modalEl.classList.contains('is-open')) closeModal();
  });

  qs('#api-modal-close', modalEl).addEventListener('click', closeModal);
  qs('#api-key-form', modalEl).addEventListener('submit', handleSave);
  qs('#api-key-clear', modalEl).addEventListener('click', handleClear);
  qs('#api-key-toggle', modalEl).addEventListener('click', toggleVisibility);

  return modalEl;
}

function closeModal() {
  modalEl?.classList.remove('is-open');
}

function syncFields() {
  qs('#api-key-input', modalEl).value = getApiKey();
  qs('#api-model-input', modalEl).value = getModel();
  updateStatusPill(Boolean(getApiKey()));
}

function updateStatusPill(active) {
  const pill = qs('#api-key-status', modalEl);
  pill.textContent = active ? '✅ Anahtar kayıtlı' : '⚠️ Anahtar tanımlı değil';
  pill.className = `pill ${active ? 'pill--accent' : 'pill--warn'}`;
}

function handleSave(event) {
  event.preventDefault();
  const key = qs('#api-key-input', modalEl).value.trim();
  const model = qs('#api-model-input', modalEl).value.trim();

  if (!key) {
    toast('Lütfen bir API anahtarı girin.', 'error');
    return;
  }
  if (!key.startsWith('sk-ant-')) {
    toast('Bu bir Anthropic anahtarına benzemiyor (sk-ant- ile başlamalı).', 'error');
    return;
  }

  setApiKey(key);
  setModel(model || DEFAULT_MODEL);
  updateStatusPill(true);
  toast('API ayarları bu tarayıcıya kaydedildi.', 'success');
  closeModal();
}

function handleClear() {
  setApiKey('');
  qs('#api-key-input', modalEl).value = '';
  updateStatusPill(false);
  toast('API anahtarı silindi.');
}

function toggleVisibility() {
  const input = qs('#api-key-input', modalEl);
  input.type = input.type === 'password' ? 'text' : 'password';
}

function template() {
  return `
    <div class="modal-overlay" id="api-settings-modal">
      <div class="modal" role="dialog" aria-modal="true" aria-labelledby="api-modal-title">
        <div class="modal__head">
          <div>
            <h2 class="modal__title" id="api-modal-title">⚙️ API Ayarları</h2>
            <p class="modal__desc">Anthropic (Claude) anahtarınız yalnızca bu tarayıcıda saklanır.</p>
          </div>
          <button class="icon-btn" type="button" id="api-modal-close" aria-label="Kapat">✕</button>
        </div>

        <div class="alert alert--warn">
          <span class="alert__icon">⚠️</span>
          <span>
            Bu proje şu an sunucusuz (GitHub Pages) statik bir site olarak yayınlanıyor;
            anahtar doğrudan tarayıcınızdan Anthropic'e gönderilir. Ortak/paylaşılan
            cihazlarda kullanmayın, kimseyle paylaşmayın.
          </span>
        </div>

        <form class="stack" id="api-key-form">
          <div class="field">
            <label class="field__label" for="api-key-input">Anthropic API Anahtarı</label>
            <div class="input-with-action">
              <input
                class="input"
                id="api-key-input"
                type="password"
                placeholder="sk-ant-..."
                autocomplete="off"
                spellcheck="false"
              />
              <button class="btn btn--sm" type="button" id="api-key-toggle" aria-label="Anahtarı göster/gizle">👁️</button>
            </div>
            <span class="field__hint">
              Anahtarınız yoksa
              <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener noreferrer">console.anthropic.com</a>
              üzerinden alabilirsiniz.
            </span>
          </div>

          <div class="field">
            <label class="field__label" for="api-model-input">Model</label>
            <input class="input" id="api-model-input" type="text" placeholder="${DEFAULT_MODEL}" />
            <span class="field__hint">Boş bırakılırsa "${DEFAULT_MODEL}" kullanılır.</span>
          </div>

          <div class="row">
            <span class="pill pill--warn" id="api-key-status">⚠️ Anahtar tanımlı değil</span>
          </div>

          <div class="form-actions">
            <button class="btn btn--primary" type="submit">💾 Kaydet</button>
            <button class="btn btn--danger" type="button" id="api-key-clear">Anahtarı Sil</button>
          </div>
        </form>
      </div>
    </div>
  `;
}
