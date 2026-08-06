/**
 * materialService.js
 * ---------------------------------------------------------------------------
 * `materials` tablosu için veri erişim katmanı + Hub (Proje A) aktarım yardımcıları.
 *
 * NOT: Hub'a gerçek aktarım (API çağrısı) henüz uygulanmadı; burada yalnızca
 * aktarıma hazır payload üretimi ve dışa aktarma (JSON indirme) vardır.
 */

import { supabase, hasSupabase, TABLES, MATERIAL_TYPES } from '../supabaseClient.js';
import { config } from '../config.js';
import { localStore } from './localStore.js';

const TABLE = TABLES.MATERIALS;

/**
 * @typedef {Object} Material
 * @property {string} id
 * @property {string} lesson_id
 * @property {'GAME'|'WORKSHEET'|'LISTENING'|'SLIDE'} type
 * @property {object} content
 * @property {string} created_at
 */

/**
 * @param {{ lessonId?: string, type?: string }} [filters]
 * @returns {Promise<Material[]>}
 */
export async function listMaterials(filters = {}) {
  if (!hasSupabase()) {
    return localStore.list(
      TABLE,
      (row) =>
        (filters.lessonId == null || row.lesson_id === filters.lessonId) &&
        (filters.type == null || row.type === filters.type)
    );
  }

  let query = supabase
    .from(TABLE)
    .select('*')
    .order('created_at', { ascending: false });

  if (filters.lessonId) query = query.eq('lesson_id', filters.lessonId);
  if (filters.type) query = query.eq('type', filters.type);

  const { data, error } = await query;
  if (error) throw error;
  return data ?? [];
}

/**
 * @param {{ lesson_id: string, type: keyof typeof MATERIAL_TYPES, content?: object }} material
 */
export async function createMaterial(material) {
  if (!MATERIAL_TYPES[material.type]) {
    throw new Error(`Geçersiz materyal tipi: ${material.type}`);
  }

  const payload = {
    lesson_id: material.lesson_id,
    type: material.type,
    content: material.content ?? {},
  };

  if (!hasSupabase()) return localStore.insert(TABLE, payload);

  const { data, error } = await supabase.from(TABLE).insert(payload).select().single();
  if (error) throw error;
  return data;
}

/** @param {string} id */
export async function deleteMaterial(id) {
  if (!hasSupabase()) return localStore.remove(TABLE, id);

  const { error } = await supabase.from(TABLE).delete().eq('id', id);
  if (error) throw error;
}

/**
 * Hub (Proje A) için aktarım paketini hazırlar.
 * Gerçek gönderim ileride eklenecek; şimdilik yalnızca payload üretir.
 *
 * @param {Material[]} materials
 * @param {import('./lessonService.js').LessonPlan} [lesson]
 */
export function buildHubPayload(materials, lesson) {
  return {
    source: 'ai-lesson-studio',
    exported_at: new Date().toISOString(),
    hub_base_url: config.app.hubBaseUrl || null,
    lesson: lesson
      ? {
          id: lesson.id,
          title: lesson.title,
          grade_level: lesson.grade_level,
          unit_title: lesson.unit_title,
          duration: lesson.duration,
        }
      : null,
    materials: materials.map((material) => ({
      id: material.id,
      type: material.type,
      content: material.content,
    })),
  };
}

/**
 * Payload'ı .json dosyası olarak indirir (Hub'a manuel yükleme için).
 * @param {object} payload
 * @param {string} [filename]
 */
export function downloadPayload(payload, filename = 'hub-export.json') {
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export { MATERIAL_TYPES };
