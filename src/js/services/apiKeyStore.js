/**
 * apiKeyStore.js
 * ---------------------------------------------------------------------------
 * OpenAI API anahtarının (BYOK - Bring Your Own Key) istemci tarafı saklama
 * katmanı. Proje şu an sunucusuz (GitHub Pages) yayınlandığından anahtar
 * YALNIZCA kullanıcının kendi tarayıcısında (localStorage) tutulur; koda
 * gömülmez ve OpenAI dışında hiçbir sunucuya gönderilmez.
 */

const KEY_STORAGE = 'ai-lesson-studio:openai-api-key';
const MODEL_STORAGE = 'ai-lesson-studio:openai-model';

/** Anahtar veya model değiştiğinde tetiklenen olay adı. */
export const API_KEY_CHANGE_EVENT = 'ai-lesson-studio:api-key-changed';

/** Kullanıcı model belirtmezse kullanılacak varsayılan. */
export const DEFAULT_MODEL = 'gpt-4o-mini';

function emitChange() {
  window.dispatchEvent(new CustomEvent(API_KEY_CHANGE_EVENT));
}

/** @returns {string} */
export function getApiKey() {
  try {
    return localStorage.getItem(KEY_STORAGE) || '';
  } catch {
    return '';
  }
}

/** @param {string} key */
export function setApiKey(key) {
  try {
    if (key) localStorage.setItem(KEY_STORAGE, key.trim());
    else localStorage.removeItem(KEY_STORAGE);
  } finally {
    emitChange();
  }
}

export function clearApiKey() {
  setApiKey('');
}

/** @returns {boolean} */
export function hasApiKey() {
  return Boolean(getApiKey());
}

/** @returns {string} */
export function getModel() {
  try {
    return localStorage.getItem(MODEL_STORAGE) || DEFAULT_MODEL;
  } catch {
    return DEFAULT_MODEL;
  }
}

/** @param {string} model */
export function setModel(model) {
  try {
    if (model) localStorage.setItem(MODEL_STORAGE, model.trim());
    else localStorage.removeItem(MODEL_STORAGE);
  } finally {
    emitChange();
  }
}
