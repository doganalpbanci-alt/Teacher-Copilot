/**
 * bookService.js
 * ---------------------------------------------------------------------------
 * `meb_books` tablosu + Supabase Storage (PDF yükleme) katmanı.
 *
 * NOT: PDF'ten metin çıkarma (parse/OCR) işi henüz uygulanmadı; bu katman
 * yalnızca dosyayı depolar ve çıkarılan metni kaydetmek için API sunar.
 */

import { supabase, hasSupabase, TABLES } from '../supabaseClient.js';
import { config } from '../config.js';
import { localStore } from './localStore.js';

const TABLE = TABLES.MEB_BOOKS;

/**
 * @typedef {Object} MebBook
 * @property {string}  id
 * @property {number}  grade_level
 * @property {string=} pdf_url
 * @property {string=} extracted_text
 * @property {string}  created_at
 */

/**
 * @param {{ gradeLevel?: number }} [filters]
 * @returns {Promise<MebBook[]>}
 */
export async function listBooks(filters = {}) {
  if (!hasSupabase()) {
    return localStore.list(
      TABLE,
      (row) => filters.gradeLevel == null || row.grade_level === filters.gradeLevel
    );
  }

  let query = supabase
    .from(TABLE)
    .select('*')
    .order('created_at', { ascending: false });

  if (filters.gradeLevel != null) query = query.eq('grade_level', filters.gradeLevel);

  const { data, error } = await query;
  if (error) throw error;
  return data ?? [];
}

/**
 * PDF dosyasını Supabase Storage'a yükler ve public URL döner.
 * Supabase yoksa dosya yüklenmez, sadece adı kaydedilir (demo mod).
 *
 * @param {File} file
 * @param {number} gradeLevel
 * @returns {Promise<string|null>} pdf_url
 */
export async function uploadBookPdf(file, gradeLevel) {
  if (!hasSupabase()) return null;

  const bucket = config.supabase.storageBucket;
  const safeName = file.name.replace(/[^\w.\-]+/g, '_');
  const path = `grade-${gradeLevel}/${Date.now()}-${safeName}`;

  const { error } = await supabase.storage.from(bucket).upload(path, file, {
    cacheControl: '3600',
    upsert: false,
    contentType: file.type || 'application/pdf',
  });
  if (error) throw error;

  const { data } = supabase.storage.from(bucket).getPublicUrl(path);
  return data?.publicUrl ?? null;
}

/**
 * Kitap kaydı oluşturur.
 * @param {{ grade_level: number, pdf_url?: string|null, extracted_text?: string|null }} book
 */
export async function createBook(book) {
  const payload = {
    grade_level: Number.parseInt(book.grade_level, 10) || null,
    pdf_url: book.pdf_url ?? null,
    extracted_text: book.extracted_text ?? null,
  };

  if (!hasSupabase()) return localStore.insert(TABLE, payload);

  const { data, error } = await supabase.from(TABLE).insert(payload).select().single();
  if (error) throw error;
  return data;
}

/**
 * Çıkarılan metni günceller (PDF parse adımı sonrası kullanılacak).
 * @param {string} id
 * @param {string} text
 */
export async function saveExtractedText(id, text) {
  if (!hasSupabase()) return localStore.update(TABLE, id, { extracted_text: text });

  const { data, error } = await supabase
    .from(TABLE)
    .update({ extracted_text: text })
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data;
}

/** @param {string} id */
export async function deleteBook(id) {
  if (!hasSupabase()) return localStore.remove(TABLE, id);

  const { error } = await supabase.from(TABLE).delete().eq('id', id);
  if (error) throw error;
}
