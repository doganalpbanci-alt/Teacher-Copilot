/**
 * curriculumService.js
 * ---------------------------------------------------------------------------
 * `curriculum_plans` tablosu için veri erişim katmanı.
 * Supabase yoksa otomatik olarak localStore'a düşer.
 */

import { supabase, hasSupabase, TABLES } from '../supabaseClient.js';
import { localStore } from './localStore.js';

const TABLE = TABLES.CURRICULUM_PLANS;

/**
 * @typedef {Object} CurriculumPlan
 * @property {string}   id
 * @property {number}   grade_level
 * @property {number=}  unit_no
 * @property {string=}  unit_title
 * @property {string[]} learning_outcomes
 * @property {number=}  week_no
 * @property {string}   created_at
 */

/**
 * Planları listeler.
 * @param {{ gradeLevel?: number, unitNo?: number }} [filters]
 * @returns {Promise<CurriculumPlan[]>}
 */
export async function listPlans(filters = {}) {
  if (!hasSupabase()) {
    return localStore.list(
      TABLE,
      (row) =>
        (filters.gradeLevel == null || row.grade_level === filters.gradeLevel) &&
        (filters.unitNo == null || row.unit_no === filters.unitNo)
    );
  }

  let query = supabase
    .from(TABLE)
    .select('*')
    .order('week_no', { ascending: true, nullsFirst: false });

  if (filters.gradeLevel != null) query = query.eq('grade_level', filters.gradeLevel);
  if (filters.unitNo != null) query = query.eq('unit_no', filters.unitNo);

  const { data, error } = await query;
  if (error) throw error;
  return data ?? [];
}

/**
 * Tek bir plan kaydı ekler.
 * @param {Partial<CurriculumPlan>} plan
 */
export async function createPlan(plan) {
  const payload = normalize(plan);

  if (!hasSupabase()) return localStore.insert(TABLE, payload);

  const { data, error } = await supabase.from(TABLE).insert(payload).select().single();
  if (error) throw error;
  return data;
}

/**
 * Toplu içe aktarım (CSV / JSON yükleme sonrası).
 * @param {Partial<CurriculumPlan>[]} plans
 */
export async function importPlans(plans) {
  const payload = plans.map(normalize);
  if (payload.length === 0) return [];

  if (!hasSupabase()) return localStore.insertMany(TABLE, payload);

  const { data, error } = await supabase.from(TABLE).insert(payload).select();
  if (error) throw error;
  return data ?? [];
}

/** @param {string} id */
export async function deletePlan(id) {
  if (!hasSupabase()) return localStore.remove(TABLE, id);

  const { error } = await supabase.from(TABLE).delete().eq('id', id);
  if (error) throw error;
}

/** Ham kaydı tablo şemasına uygun hale getirir. */
function normalize(plan) {
  const outcomes = plan.learning_outcomes;
  return {
    grade_level: toInt(plan.grade_level),
    unit_no: toInt(plan.unit_no),
    unit_title: plan.unit_title?.trim() || null,
    learning_outcomes: Array.isArray(outcomes)
      ? outcomes
      : parseOutcomes(outcomes),
    week_no: toInt(plan.week_no),
  };
}

/** "kazanım1; kazanım2" veya JSON string -> dizi */
function parseOutcomes(value) {
  if (value == null || value === '') return [];
  if (typeof value === 'object') return value;

  const text = String(value).trim();
  if (text.startsWith('[')) {
    try {
      return JSON.parse(text);
    } catch {
      /* düz metin olarak devam et */
    }
  }
  return text
    .split(/[;|\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function toInt(value) {
  if (value === '' || value == null) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? null : parsed;
}
