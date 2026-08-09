/**
 * download.js - tarayıcıdan dosya indirme yardımcıları.
 */

/**
 * Bir JS objesini .json dosyası olarak kullanıcının bilgisayarına indirir.
 * @param {object} data
 * @param {string} [filename]
 */
export function downloadJSON(data, filename = 'export.json') {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * Herhangi bir Blob'u (örn. JSZip çıktısı) kullanıcının bilgisayarına indirir.
 * @param {Blob} blob
 * @param {string} filename
 */
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * Serbest metni, güvenli bir dosya adı parçasına indirger.
 * @param {string} text
 * @param {string} [fallback]
 */
export function slugify(text, fallback = 'dosya') {
  const slug = (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug || fallback;
}
