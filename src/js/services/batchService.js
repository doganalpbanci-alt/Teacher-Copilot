/**
 * batchService.js
 * ---------------------------------------------------------------------------
 * Toplu ders üretimi (Batch API) işlerinin durumunu izlemek için istemci
 * tarafı (localStorage) kalıcılık katmanı. Anthropic'in toplu işleri arka
 * planda (dakikalar - 24 saat) tamamlandığından, hangi işin hangi ünitelere
 * ait olduğunu ve sonuçların içe aktarılıp aktarılmadığını sayfa yenilense/
 * tarayıcı kapatılsa bile hatırlamamız gerekir.
 *
 * NOT: Bu, kullanıcının kendi tarayıcısına özel (BYOK mimarisiyle tutarlı) -
 * Supabase'e taşınmadı çünkü iş takibi tek kullanıcı/tek tarayıcı senaryosu
 * için yeterli ve şema değişikliği gerektirmiyor.
 */

const STORAGE_KEY = 'ai-lesson-studio:lesson-batches';

/**
 * @typedef {Object} BatchItemRecord
 * @property {string} customId
 * @property {string} unitTitle
 * @property {string=} lessonId Başarıyla içe aktarıldıysa kaydedilen dersin id'si
 * @property {string=} status 'pending'|'succeeded'|'errored'|'imported'
 * @property {string=} error
 */

/**
 * @typedef {Object} BatchRecord
 * @property {string} id Anthropic batch id'si
 * @property {string} createdAt
 * @property {number} gradeLevel
 * @property {number} duration
 * @property {BatchItemRecord[]} items
 * @property {string} processingStatus 'in_progress'|'canceling'|'ended'
 * @property {object=} requestCounts
 * @property {string=} importedAt
 */

function readAll() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeAll(batches) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(batches));
  } catch {
    // localStorage dolu/erişilemez - sessizce yut, iş takibi sadece bu oturumda kaybolur.
  }
}

/** @returns {BatchRecord[]} en yeniden eskiye */
export function listBatches() {
  return readAll().sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

/** @param {string} id @returns {BatchRecord|null} */
export function getBatch(id) {
  return readAll().find((b) => b.id === id) ?? null;
}

/** @param {BatchRecord} record Var olan bir id ise günceller, yoksa ekler. */
export function saveBatch(record) {
  const batches = readAll();
  const index = batches.findIndex((b) => b.id === record.id);
  if (index >= 0) batches[index] = record;
  else batches.unshift(record);
  writeAll(batches);
  return record;
}

/** @param {string} id */
export function deleteBatch(id) {
  writeAll(readAll().filter((b) => b.id !== id));
}
