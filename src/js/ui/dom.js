/**
 * dom.js - küçük DOM yardımcıları (framework yok, sade JS).
 */

/** @param {string} selector @param {ParentNode} [scope] */
export const qs = (selector, scope = document) => scope.querySelector(selector);

/** @param {string} selector @param {ParentNode} [scope] */
export const qsa = (selector, scope = document) => [...scope.querySelectorAll(selector)];

/**
 * HTML string'inden DocumentFragment üretir.
 * @param {string} html
 * @returns {DocumentFragment}
 */
export function fragment(html) {
  const template = document.createElement('template');
  template.innerHTML = html.trim();
  return template.content;
}

/**
 * Bir kabın içeriğini HTML ile değiştirir.
 * @param {HTMLElement} container
 * @param {string} html
 */
export function setHTML(container, html) {
  container.replaceChildren(fragment(html));
}

/** XSS'e karşı metin kaçışı - kullanıcı verisi HTML'e gömülürken zorunlu. */
export function esc(value) {
  if (value == null) return '';
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** @param {string} iso */
export function formatDate(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleDateString('tr-TR', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return iso;
  }
}

/**
 * Kısa bildirim gösterir.
 * @param {string} message
 * @param {'info'|'success'|'error'} [type]
 */
export function toast(message, type = 'info') {
  const stack = qs('#toast-stack');
  if (!stack) return;

  const icons = { info: 'ℹ️', success: '✅', error: '⚠️' };
  const node = document.createElement('div');
  node.className = `toast toast--${type}`;
  node.innerHTML = `<span>${icons[type] ?? 'ℹ️'}</span><span>${esc(message)}</span>`;
  stack.append(node);

  setTimeout(() => node.remove(), 4200);
}

/**
 * Dosya seçme + sürükle-bırak davranışını bağlar.
 * @param {HTMLElement} dropzone `.dropzone` elemanı (içinde input[type=file])
 * @param {(files: File[]) => void} onFiles
 */
export function bindDropzone(dropzone, onFiles) {
  const input = qs('input[type="file"]', dropzone);

  dropzone.addEventListener('click', () => input?.click());
  input?.addEventListener('change', () => {
    if (input.files?.length) onFiles([...input.files]);
    input.value = '';
  });

  ['dragenter', 'dragover'].forEach((event) =>
    dropzone.addEventListener(event, (e) => {
      e.preventDefault();
      dropzone.classList.add('is-drag');
    })
  );

  ['dragleave', 'drop'].forEach((event) =>
    dropzone.addEventListener(event, (e) => {
      e.preventDefault();
      dropzone.classList.remove('is-drag');
    })
  );

  dropzone.addEventListener('drop', (e) => {
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length) onFiles(files);
  });
}
