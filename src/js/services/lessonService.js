/**
 * lessonService.js
 * ---------------------------------------------------------------------------
 * `lesson_plans` tablosu için veri erişim katmanı.
 * (AI üretim mantığı BURADA DEĞİL - ileride agent katmanı bu servisi çağıracak.)
 */

import { supabase, hasSupabase, TABLES } from '../supabaseClient.js';
import { config } from '../config.js';
import { localStore } from './localStore.js';

const TABLE = TABLES.LESSON_PLANS;

/**
 * @typedef {Object} LessonPlan
 * @property {string}  id
 * @property {string}  title
 * @property {number=} grade_level
 * @property {string=} unit_title
 * @property {number=} block_no
 * @property {number}  duration
 * @property {object}  presentation_flow
 * @property {string=} listening_script
 * @property {object}  game_data
 * @property {string=} teacher_feedback
 * @property {number=} rating
 * @property {string}  created_at
 */

/**
 * @param {{ gradeLevel?: number, search?: string, minRating?: number }} [filters]
 * @returns {Promise<LessonPlan[]>}
 */
export async function listLessons(filters = {}) {
  const search = filters.search?.trim().toLowerCase();

  if (!hasSupabase()) {
    return localStore.list(TABLE, (row) => {
      if (filters.gradeLevel != null && row.grade_level !== filters.gradeLevel) return false;
      if (filters.minRating != null && (row.rating ?? 0) < filters.minRating) return false;
      if (search) {
        const haystack = `${row.title ?? ''} ${row.unit_title ?? ''}`.toLowerCase();
        if (!haystack.includes(search)) return false;
      }
      return true;
    });
  }

  let query = supabase
    .from(TABLE)
    .select('*')
    .order('created_at', { ascending: false });

  if (filters.gradeLevel != null) query = query.eq('grade_level', filters.gradeLevel);
  if (filters.minRating != null) query = query.gte('rating', filters.minRating);
  if (search) query = query.or(`title.ilike.%${search}%,unit_title.ilike.%${search}%`);

  const { data, error } = await query;
  if (error) throw error;
  return data ?? [];
}

/**
 * Otonom Ünite Modu için önbellek okuması: (sınıf, ünite, blok no) üçlüsüne
 * tam uyan en son kaydı döner - varsa, agent hiç çağrılmadan (0 maliyetle)
 * kullanılır. Bkz. agentEngine.js#runUnitPipeline.
 *
 * @param {{ gradeLevel: number, unitTitle: string, blockNo: number }} query
 * @returns {Promise<LessonPlan|null>}
 */
export async function findCachedBlock({ gradeLevel, unitTitle, blockNo }) {
  if (!hasSupabase()) {
    const matches = localStore.list(
      TABLE,
      (row) =>
        row.grade_level === gradeLevel && row.unit_title === unitTitle && row.block_no === blockNo
    );
    return matches[0] ?? null;
  }

  const { data, error } = await supabase
    .from(TABLE)
    .select('*')
    .eq('grade_level', gradeLevel)
    .eq('unit_title', unitTitle)
    .eq('block_no', blockNo)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  return data ?? null;
}

/**
 * Bir ünitenin şu ana kadar üretilmiş (önbelleğe düşmüş) tüm bloklarını döner.
 * Otonom Ünite panelindeki blok listesinde "✅ üretildi" işaretlemesi için kullanılır.
 *
 * @param {{ gradeLevel: number, unitTitle: string }} query
 * @returns {Promise<LessonPlan[]>}
 */
export async function listBlocksForUnit({ gradeLevel, unitTitle }) {
  if (!hasSupabase()) {
    return localStore
      .list(TABLE, (row) => row.grade_level === gradeLevel && row.unit_title === unitTitle)
      .filter((row) => row.block_no != null);
  }

  const { data, error } = await supabase
    .from(TABLE)
    .select('*')
    .eq('grade_level', gradeLevel)
    .eq('unit_title', unitTitle)
    .not('block_no', 'is', null)
    .order('block_no', { ascending: true });

  if (error) throw error;
  return data ?? [];
}

/** @param {string} id @returns {Promise<LessonPlan|null>} */
export async function getLesson(id) {
  if (!hasSupabase()) return localStore.get(TABLE, id);

  const { data, error } = await supabase.from(TABLE).select('*').eq('id', id).single();
  if (error) throw error;
  return data;
}

/**
 * Yeni ders planı kaydı oluşturur (şimdilik boş iskelet; AI katmanı doldurulacak).
 * @param {Partial<LessonPlan>} lesson
 */
export async function createLesson(lesson) {
  const payload = {
    title: lesson.title?.trim() || 'Adsız Ders',
    grade_level: toInt(lesson.grade_level),
    unit_title: lesson.unit_title?.trim() || null,
    block_no: toInt(lesson.block_no),
    duration: toInt(lesson.duration) ?? config.app.defaultLessonDuration,
    presentation_flow: lesson.presentation_flow ?? {},
    listening_script: lesson.listening_script ?? null,
    game_data: lesson.game_data ?? {},
  };

  if (!hasSupabase()) return localStore.insert(TABLE, payload);

  const { data, error } = await supabase.from(TABLE).insert(payload).select().single();
  if (error) throw error;
  return data;
}

/**
 * @param {string} id
 * @param {Partial<LessonPlan>} patch
 */
export async function updateLesson(id, patch) {
  if (!hasSupabase()) return localStore.update(TABLE, id, patch);

  const { data, error } = await supabase
    .from(TABLE)
    .update(patch)
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data;
}

/**
 * Öğretmen geri bildirimi + puan kaydeder.
 * @param {string} id
 * @param {{ feedback?: string, rating?: number }} input
 */
export async function saveFeedback(id, { feedback, rating }) {
  const patch = {};
  if (feedback !== undefined) patch.teacher_feedback = feedback;
  if (rating !== undefined) patch.rating = rating == null ? null : Number(rating);
  return updateLesson(id, patch);
}

/** @param {string} id */
export async function deleteLesson(id) {
  if (!hasSupabase()) return localStore.remove(TABLE, id);

  const { error } = await supabase.from(TABLE).delete().eq('id', id);
  if (error) throw error;
}

function toInt(value) {
  if (value === '' || value == null) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? null : parsed;
}
